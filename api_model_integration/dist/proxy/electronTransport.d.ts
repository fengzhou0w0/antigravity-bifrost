/**
 * Unified upstream HTTP transport backed by Electron's native Chromium `net.fetch`
 * (HTTP/2, BoringSSL, WinInet/system proxy stack) with clean fallback to `globalThis.fetch`
 * in non-Electron environments (e.g. Vitest).
 */
import type * as http from 'node:http';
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
export declare const DEFAULT_CONTROL_TIMEOUT_MS = 15000;
export declare const DEFAULT_CONTROL_RETRY_TIMEOUT_MS = 20000;
export declare const DEFAULT_CONTROL_MAX_RETRIES = 2;
export declare const DEFAULT_RETRY_DELAYS_MS: number[];
/** Override the upstream fetch implementation for deterministic unit tests. */
export declare function setUpstreamFetcherForTesting(fetcher: UpstreamFetcher | null): void;
export declare function resolveUpstreamFetcher(): {
    backend: TransportBackend;
    fetchImpl: UpstreamFetcher;
};
export declare function getTransportDiagnostics(): TransportDiagnostics;
/**
 * Determine whether an error from `electron.net.fetch` or Node `fetch` represents
 * a transient transport failure worth retrying on a fresh attempt.
 */
export declare function isRetryableFetchError(error: unknown): boolean;
/** Copy safe request headers for `fetch` / `electron.net.fetch`, stripping hop-by-hop headers. */
export declare function sanitizeRequestHeaders(raw: http.IncomingHttpHeaders | Record<string, string | string[] | undefined>, options?: {
    dropAcceptEncoding?: boolean;
}): Record<string, string>;
/**
 * Execute an HTTP request using Electron `net.fetch` (or `globalThis.fetch` fallback)
 * with per-attempt timeout, caller cancellation, and bounded retries for transient errors.
 */
export declare function fetchUpstreamWithRetry(url: string, init?: RequestInit, options?: UpstreamFetchOptions): Promise<Response>;
/**
 * Copy Web `Response` headers to a Node header map.
 * CRITICAL: Both Chromium `net.fetch` and Node `fetch` transparently decompress
 * gzip/br/deflate response bodies when reading `webRes.body`. If `content-encoding`
 * was present on the upstream response, both `content-encoding` and `content-length`
 * MUST be stripped so downstream clients don't double-decompress or hang on length mismatch.
 */
export declare function buildNodeResponseHeaders(headers: Headers): Record<string, string | string[]>;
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
export declare function pipeWebResponseToNode(webRes: Response, res: http.ServerResponse, options?: PipeResponseOptions): Promise<void>;
/**
 * Adapt a Web `Response` into a Node `http.IncomingMessage`-compatible readable stream
 * so existing streaming transformers (`forwardNativeGeneration`) can consume
 * `electron.net.fetch` responses without double-decompressing encoded bodies.
 */
export declare function webResponseToNodeIncomingMessage(webRes: Response, options?: Pick<PipeResponseOptions, 'idleTimeoutMs' | 'signal' | 'onTimeout'>): http.IncomingMessage;
//# sourceMappingURL=electronTransport.d.ts.map