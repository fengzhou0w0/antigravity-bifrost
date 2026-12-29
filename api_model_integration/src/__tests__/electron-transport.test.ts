import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildNodeResponseHeaders,
  fetchUpstreamWithRetry,
  isRetryableFetchError,
  pipeWebResponseToNode,
  sanitizeRequestHeaders,
  setUpstreamFetcherForTesting,
} from '../proxy/electronTransport';
import {
  clearExperimentsCache,
  forwardCloudCodeExperimentsWithTransport,
  forwardOfficialGenerationWithTransport,
  isDirectPassthroughPath,
  passthroughOfficialRequest,
} from '../proxy/googlePassthrough';
import { listenProxy } from '../proxy/listen';

const servers: http.Server[] = [];

afterEach(async () => {
  setUpstreamFetcherForTesting(null);
  clearExperimentsCache();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

async function startLocalServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  const port = await listenProxy(server, 0);
  return `http://127.0.0.1:${port}`;
}

function httpRequest(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'POST', headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('electronTransport', () => {
  it('classifies transient transport errors as retryable', () => {
    expect(isRetryableFetchError(new Error('socket hang up'))).toBe(true);
    expect(isRetryableFetchError(new Error('Client network socket disconnected before secure TLS'))).toBe(true);
    expect(isRetryableFetchError(Object.assign(new Error('fail'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isRetryableFetchError(Object.assign(new Error('fail'), { cause: { code: 'UND_ERR_SOCKET' } }))).toBe(true);
    expect(isRetryableFetchError(Object.assign(new Error('abort'), { name: 'TimeoutError' }))).toBe(true);
    expect(isRetryableFetchError(new Error('Invalid JSON syntax'))).toBe(false);
  });

  it('strips content-encoding and content-length when upstream response had content-encoding', () => {
    const headers = new Headers({
      'content-type': 'application/json',
      'content-encoding': 'gzip',
      'content-length': '123',
      'x-custom': 'keep-me',
      connection: 'keep-alive',
    });
    const out = buildNodeResponseHeaders(headers);
    expect(out['content-type']).toBe('application/json');
    expect(out['x-custom']).toBe('keep-me');
    expect(out['content-encoding']).toBeUndefined();
    expect(out['content-length']).toBeUndefined();
    expect(out['connection']).toBeUndefined();
  });

  it('preserves accept-encoding by default and strips hop-by-hop headers', () => {
    const out = sanitizeRequestHeaders({
      host: 'daily-cloudcode-pa.googleapis.com',
      'accept-encoding': 'gzip, br',
      authorization: 'Bearer tok',
      connection: 'keep-alive',
      'content-length': '42',
    });
    expect(out['accept-encoding']).toBe('gzip, br');
    expect(out['authorization']).toBe('Bearer tok');
    expect(out['host']).toBeUndefined();
    expect(out['connection']).toBeUndefined();
    expect(out['content-length']).toBeUndefined();
  });

  it('does not retry when caller AbortSignal is aborted', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      controller.abort(new Error('caller cancelled'));
      throw init?.signal?.reason ?? new Error('aborted');
    });
    setUpstreamFetcherForTesting(fetcher);

    await expect(
      fetchUpstreamWithRetry('https://example.test/api', { method: 'GET' }, {
        signal: controller.signal,
        maxRetries: 2,
        retryDelaysMs: [1, 1],
      }),
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retries transient socket hang up and succeeds on subsequent attempt', async () => {
    let calls = 0;
    const fetcher = vi.fn().mockImplementation(async () => {
      calls++;
      if (calls === 1) throw new Error('socket hang up');
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    setUpstreamFetcherForTesting(fetcher);

    const res = await fetchUpstreamWithRetry('https://example.test/api', { method: 'POST' }, {
      maxRetries: 2,
      retryDelaysMs: [1, 1],
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('googlePassthrough', () => {
  it('recognizes direct passthrough control/metadata paths', () => {
    expect(isDirectPassthroughPath('/v1internal:loadCodeAssist')).toBe(true);
    expect(isDirectPassthroughPath('/v1internal/cascadeNuxes')).toBe(true);
    expect(isDirectPassthroughPath('/v1internal:fetchUserInfo')).toBe(true);
    expect(isDirectPassthroughPath('/v1internal:retrieveUserQuotaSummary')).toBe(true);
    expect(isDirectPassthroughPath('/v1internal:writeTrajectoryAcls')).toBe(true);
    expect(isDirectPassthroughPath('/v1internal:fetchAvailableModels')).toBe(false);
    expect(isDirectPassthroughPath('/v1internal:listExperiments')).toBe(false);
    expect(isDirectPassthroughPath('/v1internal:streamGenerateContent')).toBe(false);
  });

  it('streams official passthrough responses preserving accept-encoding and retrying disconnects', async () => {
    let seenAcceptEncoding: string | undefined;
    let calls = 0;
    setUpstreamFetcherForTesting(async (_url, init) => {
      calls++;
      const headers = (init?.headers || {}) as Record<string, string>;
      seenAcceptEncoding = headers['accept-encoding'];
      if (calls === 1) {
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      }
      return new Response('{"tier":"pro"}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': '999',
        },
      });
    });

    const url = await startLocalServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void passthroughOfficialRequest(req, res, Buffer.concat(chunks), {
          targetBaseUrl: 'https://daily-cloudcode-pa.googleapis.com',
        });
      });
    });

    const result = await httpRequest(`${url}/v1internal:loadCodeAssist`, {
      headers: { 'accept-encoding': 'gzip, br' },
      body: '{}',
    });
    expect(result.status).toBe(200);
    expect(result.body).toBe('{"tier":"pro"}');
    expect(calls).toBe(2);
    expect(seenAcceptEncoding).toBe('gzip, br');
    expect(result.headers['content-encoding']).toBeUndefined();
  });

  it('retries listExperiments and serves cached fallback when all retries fail', async () => {
    let mode: 'ok' | 'transient' | 'down' = 'ok';
    let calls = 0;
    setUpstreamFetcherForTesting(async () => {
      calls++;
      if (mode === 'down') {
        throw new Error('Client network socket disconnected before secure TLS connection was established');
      }
      if (mode === 'transient' && calls === 1) {
        throw new Error('socket hang up');
      }
      return new Response(
        JSON.stringify({
          experimentIds: ['101'],
          flags: [
            {
              name: 'orchestrator-model-roles',
              stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: [] }),
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const url = await startLocalServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void forwardCloudCodeExperimentsWithTransport(
          req,
          res,
          Buffer.concat(chunks),
          'https://daily-cloudcode-pa.googleapis.com',
          { orchestrators: ['custom-a'], executors: ['custom-b'] },
          {
            ensureOrchestratorSelectionFlag: (payload) => ({ payload, changed: false }),
          },
        );
      });
    });

    // 1. Prime cache
    const first = await httpRequest(`${url}/v1internal:listExperiments`, { body: '{}' });
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body).experimentIds).toEqual(['101']);

    // 2. Transient disconnect retries and succeeds
    mode = 'transient';
    calls = 0;
    const second = await httpRequest(`${url}/v1internal:listExperiments`, { body: '{}' });
    expect(second.status).toBe(200);
    expect(calls).toBe(2);

    // 3. Complete outage falls back to cached experiments (HTTP 200, not 502)
    mode = 'down';
    calls = 0;
    const third = await httpRequest(`${url}/v1internal:listExperiments`, { body: '{}' });
    expect(third.status).toBe(200);
    expect(calls).toBe(3);
    const parsedThird = JSON.parse(third.body);
    expect(parsedThird.experimentIds).toEqual(['101']);
    const rolesFlag = parsedThird.flags.find((f: { name: string }) => f.name === 'orchestrator-model-roles');
    expect(JSON.parse(rolesFlag.stringValue).orchestrators).toContain('custom-a');
    expect(JSON.parse(rolesFlag.stringValue).executors).toContain('custom-b');
  });

  it('retries official generation stream once on pre-headers ERR_CONNECTION_CLOSED and streams SSE', async () => {
    let calls = 0;
    setUpstreamFetcherForTesting(async () => {
      calls++;
      if (calls === 1) {
        throw new Error('net::ERR_CONNECTION_CLOSED');
      }
      return new Response('data: {"ok":true}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    const url = await startLocalServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void forwardOfficialGenerationWithTransport(req, res, Buffer.concat(chunks), {
          redactUrlForLog: (u) => u || '',
          resolveGoogleProxyTimeoutMs: () => 5_000,
          largeRequestWarnBytes: 1024 * 1024,
          ensureCloudCodeFunctionCallSignatures: (b) => b,
          proactivelyCleanAnthropicHistory: (b) => b,
          classifyCloudCodeSignatureError: () => null,
          rewriteCloudCodeThoughtSignatures: () => null,
          tryRewriteAnthropicSignatureError: () => null,
          forwardNativeGeneration: async () => undefined,
        });
      });
    });

    const result = await httpRequest(`${url}/v1internal:streamGenerateContent?alt=sse`, {
      body: '{"model":"gemini-4-neon"}',
    });
    expect(result.status).toBe(200);
    expect(result.body).toBe('data: {"ok":true}\n\n');
    expect(calls).toBe(2);
  });

  it('recovers from Cloud Code HTTP 400 thought signature error via sentinel retry', async () => {
    const seenBodies: string[] = [];
    setUpstreamFetcherForTesting(async (_url, init) => {
      const bodyStr = init?.body ? Buffer.from(init.body as Uint8Array).toString('utf8') : '';
      seenBodies.push(bodyStr);
      if (seenBodies.length === 1) {
        return new Response('{"error":{"message":"Corrupted thought signature"}}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('data: {"recovered":true}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    const url = await startLocalServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void forwardOfficialGenerationWithTransport(req, res, Buffer.concat(chunks), {
          redactUrlForLog: (u) => u || '',
          resolveGoogleProxyTimeoutMs: () => 5_000,
          largeRequestWarnBytes: 1024 * 1024,
          ensureCloudCodeFunctionCallSignatures: (b) => b,
          proactivelyCleanAnthropicHistory: (b) => b,
          classifyCloudCodeSignatureError: (s, t) => (s === 400 && t.includes('thought signature') ? 'gemini' : null),
          rewriteCloudCodeThoughtSignatures: () => Buffer.from('{"model":"gemini-4-neon","sentinel":true}'),
          tryRewriteAnthropicSignatureError: () => null,
          forwardNativeGeneration: async () => undefined,
        });
      });
    });

    const result = await httpRequest(`${url}/v1internal:streamGenerateContent?alt=sse`, {
      body: '{"model":"gemini-4-neon"}',
    });
    expect(result.status).toBe(200);
    expect(result.body).toContain('recovered');
    expect(seenBodies).toEqual(['{"model":"gemini-4-neon"}', '{"model":"gemini-4-neon","sentinel":true}']);
  });

  it('cancels stalled streaming response when idleTimeoutMs fires', async () => {
    let timedOut = false;
    let cancelled = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const webRes = new Response(stalledStream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });

    const url = await startLocalServer((_req, res) => {
      void pipeWebResponseToNode(webRes, res, {
        idleTimeoutMs: 60,
        onTimeout: () => {
          timedOut = true;
        },
      });
    });

    await expect(httpRequest(`${url}/stream`, { method: 'GET' })).rejects.toThrow();
    expect(timedOut).toBe(true);
    expect(cancelled).toBe(true);
  });
});
