/**
 * Unified upstream HTTP transport backed by Electron's native Chromium `net.fetch`
 * (HTTP/2, BoringSSL, WinInet/system proxy stack) with clean fallback to `globalThis.fetch`
 * in non-Electron environments (e.g. Vitest).
 */
import type * as http from 'node:http';
import { PassThrough } from 'node:stream';

export type UpstreamFetcher = (url: string, init?: RequestInit) => Promise<Response>;

export type TransportBackend = 'electron-net' | 'global-fetch' | 'custom-test';

export interface UpstreamFetchOptions {
  /** Per-attempt timeout in milliseconds for the initial request. Defaults to 15_000. */
  timeoutMs?: number;
  /** Per-attempt timeout in milliseconds for retry attempts. Defaults to 20_000. */
  retryTimeoutMs?: number;
  /** Maximum number of retry attempts after a retryable error. Defaults to 2. */
  maxRetries?: number;
  /** Backoff delays in ms indexed by retry attempt (0-based). Defaults to [150, 400]. */
  retryDelaysMs?: number[];
  /** Caller cancellation signal; aborting this cancels immediately and suppresses retries. */
  signal?: AbortSignal;
  /** Whether per-attempt timeouts should trigger a retry (default true; set false for non-idempotent generation). */
  retryOnTimeout?: boolean;
  /** Optional custom retry predicate. */
  isRetryable?: (error: unknown) => boolean;
  /** Optional callback fired before each retry attempt. */
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
}

export interface TransportDiagnostics {
  backend: TransportBackend;
  envProxy: boolean;
  nodeUseEnvProxy: boolean;
}

export const DEFAULT_CONTROL_TIMEOUT_MS = 15_000;
export const DEFAULT_CONTROL_RETRY_TIMEOUT_MS = 20_000;
export const DEFAULT_CONTROL_MAX_RETRIES = 2;
export const DEFAULT_RETRY_DELAYS_MS = [150, 400];

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
  'host',
  'content-length',
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
]);

let customTestFetcher: UpstreamFetcher | null = null;

/** Override the upstream fetch implementation for deterministic unit tests. */
export function setUpstreamFetcherForTesting(fetcher: UpstreamFetcher | null): void {
  customTestFetcher = fetcher;
}

function tryResolveElectronNetFetch(): UpstreamFetcher | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    const electron = require('electron') as { net?: { fetch?: UpstreamFetcher } } | undefined;
    if (electron?.net && typeof electron.net.fetch === 'function') {
      return electron.net.fetch.bind(electron.net) as UpstreamFetcher;
    }
  } catch {
    /* Not running inside Electron main process (e.g. Node unit tests). */
  }
  return null;
}

export function resolveUpstreamFetcher(): { backend: TransportBackend; fetchImpl: UpstreamFetcher } {
  if (customTestFetcher) {
    return { backend: 'custom-test', fetchImpl: customTestFetcher };
  }
  const electronFetch = tryResolveElectronNetFetch();
  if (electronFetch) {
    return { backend: 'electron-net', fetchImpl: electronFetch };
  }
  return { backend: 'global-fetch', fetchImpl: globalThis.fetch.bind(globalThis) };
}

export function getTransportDiagnostics(): TransportDiagnostics {
  const { backend } = resolveUpstreamFetcher();
  return {
    backend,
    envProxy: Boolean(
      process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.https_proxy,
    ),
    nodeUseEnvProxy: process.env.NODE_USE_ENV_PROXY === '1',
  };
}

/**
 * Determine whether an error from `electron.net.fetch` or Node `fetch` represents
 * a transient transport failure worth retrying on a fresh attempt.
 */
export function isRetryableFetchError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    cause?: { code?: unknown; message?: unknown };
  };
  const name = typeof err.name === 'string' ? err.name : '';
  const code = typeof err.code === 'string' ? err.code : '';
  const causeCode = typeof err.cause?.code === 'string' ? err.cause.code : '';
  const message = typeof err.message === 'string' ? err.message : '';
  const causeMessage = typeof err.cause?.message === 'string' ? err.cause.message : '';
  const combinedCode = `${code} ${causeCode}`;
  const combinedMessage = `${message} ${causeMessage}`;

  if (
    /\b(?:ECONNRESET|EPIPE|ECONNABORTED|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_SOCKET_NOT_CONNECTED|ERR_HTTP2_PROTOCOL_ERROR)\b/i.test(
      `${combinedCode} ${combinedMessage}`,
    )
  ) {
    return true;
  }
  if (/socket hang up|socket disconnected before secure TLS|fetch failed|network error/i.test(combinedMessage)) {
    return true;
  }
  // Internal per-attempt timeouts use AbortError / TimeoutError (caller aborts are filtered before calling this).
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  return false;
}

function collectConnectionTokens(value: string | string[] | undefined | null): Set<string> {
  const tokens = new Set<string>();
  if (!value) return tokens;
  const list = Array.isArray(value) ? value : [value];
  for (const item of list) {
    for (const token of String(item).split(',')) {
      const normalized = token.trim().toLowerCase();
      if (normalized) tokens.add(normalized);
    }
  }
  return tokens;
}

/** Copy safe request headers for `fetch` / `electron.net.fetch`, stripping hop-by-hop headers. */
export function sanitizeRequestHeaders(
  raw: http.IncomingHttpHeaders | Record<string, string | string[] | undefined>,
  options: { dropAcceptEncoding?: boolean } = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  const dynamicHop = new Set<string>();
  for (const [key, value] of Object.entries(raw)) {
    if (key.toLowerCase() === 'connection') {
      for (const token of collectConnectionTokens(value)) dynamicHop.add(token);
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_REQUEST_HEADERS.has(lower) || dynamicHop.has(lower)) continue;
    if (options.dropAcceptEncoding && lower === 'accept-encoding') continue;
    out[lower] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortSignalError(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

/**
 * Execute an HTTP request using Electron `net.fetch` (or `globalThis.fetch` fallback)
 * with per-attempt timeout, caller cancellation, and bounded retries for transient errors.
 */
export async function fetchUpstreamWithRetry(
  url: string,
  init: RequestInit = {},
  options: UpstreamFetchOptions = {},
): Promise<Response> {
  const { fetchImpl } = resolveUpstreamFetcher();
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS;
  const retryTimeoutMs = options.retryTimeoutMs ?? DEFAULT_CONTROL_RETRY_TIMEOUT_MS;
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_CONTROL_MAX_RETRIES);
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const isRetryable = options.isRetryable ?? isRetryableFetchError;
  const callerSignal = options.signal;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (isAbortSignalError(callerSignal)) {
      throw callerSignal?.reason ?? Object.assign(new Error('Request aborted by caller'), { name: 'AbortError' });
    }

    const attemptTimeoutMs = attempt === 0 ? timeoutMs : retryTimeoutMs;
    const attemptController = new AbortController();
    let timedOut = false;

    const onCallerAbort = () => {
      attemptController.abort(callerSignal?.reason ?? new Error('Request aborted by caller'));
    };
    if (callerSignal) {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const timer =
      attemptTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            attemptController.abort(
              Object.assign(new Error(`Upstream request timed out after ${attemptTimeoutMs}ms`), {
                name: 'TimeoutError',
                code: 'ETIMEDOUT',
              }),
            );
          }, attemptTimeoutMs)
        : undefined;

    try {
      return await fetchImpl(url, {
        ...init,
        signal: attemptController.signal,
      });
    } catch (error) {
      // Never retry when the caller explicitly aborted (e.g. client disconnect / shutdown).
      if (isAbortSignalError(callerSignal)) {
        throw error;
      }
      const allowTimeoutRetry = options.retryOnTimeout !== false;
      const retryable = timedOut ? allowTimeoutRetry : isRetryable(error);
      if (!retryable || attempt >= maxRetries) {
        if (timedOut && attemptController.signal.reason) {
          throw attemptController.signal.reason;
        }
        throw error;
      }
      const waitMs = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 150;
      options.onRetry?.(attempt + 1, error, waitMs);
      await delay(waitMs, callerSignal);
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  throw new Error('Upstream request exhausted retry loop unexpectedly');
}

/**
 * Copy Web `Response` headers to a Node header map.
 * CRITICAL: Both Chromium `net.fetch` and Node `fetch` transparently decompress
 * gzip/br/deflate response bodies when reading `webRes.body`. If `content-encoding`
 * was present on the upstream response, both `content-encoding` and `content-length`
 * MUST be stripped so downstream clients don't double-decompress or hang on length mismatch.
 */
export function buildNodeResponseHeaders(headers: Headers): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const hadContentEncoding = headers.has('content-encoding');
  const dynamicHop = collectConnectionTokens(headers.get('connection'));
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower) || dynamicHop.has(lower)) return;
    if (lower === 'trailer') return;
    if (hadContentEncoding && (lower === 'content-encoding' || lower === 'content-length')) return;
    if (lower === 'set-cookie') {
      const existing = out[lower];
      if (Array.isArray(existing)) existing.push(value);
      else if (typeof existing === 'string') out[lower] = [existing, value];
      else out[lower] = value;
      return;
    }
    out[lower] = value;
  });
  return out;
}

export interface PipeResponseOptions {
  overrideStatus?: number;
  /** Per-chunk idle timeout in milliseconds. Resets whenever a chunk arrives. */
  idleTimeoutMs?: number;
  /** Optional abort signal to cancel reading the upstream stream. */
  signal?: AbortSignal;
  /** Called if `idleTimeoutMs` fires while waiting for the next chunk. */
  onTimeout?: () => void;
}

/**
 * Stream a Web `Response` body directly to a Node `http.ServerResponse` without
 * buffering the whole payload in memory, handling backpressure, idle timeouts,
 * and client disconnects.
 */
export async function pipeWebResponseToNode(
  webRes: Response,
  res: http.ServerResponse,
  options: PipeResponseOptions = {},
): Promise<void> {
  if (res.destroyed || res.writableEnded || options.signal?.aborted) {
    void webRes.body?.cancel().catch(() => undefined);
    return;
  }

  const headers = buildNodeResponseHeaders(webRes.headers);
  if (!res.headersSent) {
    res.writeHead(options.overrideStatus ?? webRes.status, headers);
  }

  if (!webRes.body) {
    res.end();
    return;
  }

  const reader = webRes.body.getReader();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;
  const resetTimer = () => {
    if (timer) clearTimeout(timer);
    if (idleTimeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        options.onTimeout?.();
        void reader.cancel().catch(() => undefined);
        if (!res.destroyed && !res.writableEnded) res.destroy(new Error('Upstream response timed out'));
      }, idleTimeoutMs);
    }
  };
  const onClose = () => {
    if (!res.writableFinished) {
      void reader.cancel().catch(() => undefined);
    }
  };
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
    if (!res.destroyed && !res.writableEnded) res.destroy();
  };
  if (options.signal?.aborted) {
    await reader.cancel().catch(() => undefined);
    if (!res.destroyed && !res.writableEnded) res.destroy();
    return;
  }
  options.signal?.addEventListener('abort', onAbort, { once: true });
  res.once?.('close', onClose);
  resetTimer();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) return;
      if (done) break;
      resetTimer();
      if (res.destroyed || res.writableEnded) {
        await reader.cancel().catch(() => undefined);
        return;
      }
      if (value && value.byteLength > 0) {
        const canContinue = res.write(value);
        if (!canContinue) {
          await new Promise<void>((resolve) => {
            const onDrain = () => {
              res.off?.('close', onDone);
              resolve();
            };
            const onDone = () => {
              res.off?.('drain', onDrain);
              resolve();
            };
            res.once?.('drain', onDrain);
            res.once?.('close', onDone);
          });
        }
      }
    }
    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  } catch {
    if (!res.destroyed && !res.writableEnded) {
      res.destroy();
    }
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    res.off?.('close', onClose);
  }
}

/**
 * Adapt a Web `Response` into a Node `http.IncomingMessage`-compatible readable stream
 * so existing streaming transformers (`forwardNativeGeneration`) can consume
 * `electron.net.fetch` responses without double-decompressing encoded bodies.
 */
export function webResponseToNodeIncomingMessage(
  webRes: Response,
  options: Pick<PipeResponseOptions, 'idleTimeoutMs' | 'signal' | 'onTimeout'> = {},
): http.IncomingMessage {
  const pass = new PassThrough();
  const adapted = pass as unknown as http.IncomingMessage;
  adapted.statusCode = webRes.status;
  adapted.headers = buildNodeResponseHeaders(webRes.headers) as http.IncomingHttpHeaders;

  if (!webRes.body) {
    pass.end();
    return adapted;
  }

  const reader = webRes.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    options.signal?.removeEventListener('abort', onAbort);
    pass.off('close', onClose);
  };
  const resetTimer = () => {
    if (timer) clearTimeout(timer);
    if (idleTimeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        options.onTimeout?.();
        void reader.cancel().catch(() => undefined);
        pass.destroy(
          Object.assign(new Error(`Google API request timed out after ${idleTimeoutMs}ms`), {
            name: 'TimeoutError',
            code: 'ETIMEDOUT',
          }),
        );
      }, idleTimeoutMs);
    }
  };
  const onClose = () => {
    void reader.cancel().catch(() => undefined);
  };
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
    if (!pass.destroyed) pass.destroy(options.signal?.reason instanceof Error ? options.signal.reason : new Error('Aborted'));
  };

  if (options.signal?.aborted) {
    void reader.cancel().catch(() => undefined);
    pass.end();
    return adapted;
  }

  options.signal?.addEventListener('abort', onAbort, { once: true });
  pass.once('close', onClose);
  resetTimer();

  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (timedOut || pass.destroyed) break;
        if (done) {
          pass.end();
          break;
        }
        resetTimer();
        if (value && value.byteLength > 0) {
          const canContinue = pass.write(value);
          if (!canContinue) {
            await new Promise<void>((resolve) => {
              const onDrain = () => {
                pass.off('close', onDone);
                resolve();
              };
              const onDone = () => {
                pass.off('drain', onDrain);
                resolve();
              };
              pass.once('drain', onDrain);
              pass.once('close', onDone);
            });
          }
        }
      }
    } catch (error) {
      if (!pass.destroyed) {
        pass.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      cleanup();
    }
  })();

  return adapted;
}
