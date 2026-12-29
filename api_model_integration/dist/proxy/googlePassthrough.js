"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.stopPassthroughRequests = stopPassthroughRequests;
exports.clearExperimentsCache = clearExperimentsCache;
exports.isDirectPassthroughPath = isDirectPassthroughPath;
exports.passthroughOfficialRequest = passthroughOfficialRequest;
exports.forwardCloudCodeCatalogWithTransport = forwardCloudCodeCatalogWithTransport;
exports.forwardCloudCodeExperimentsWithTransport = forwardCloudCodeExperimentsWithTransport;
const electron_log_1 = __importDefault(require("electron-log"));
const electronTransport_1 = require("./electronTransport");
const modelCatalog_1 = require("./modelCatalog");
const DEFAULT_CLOUD_CODE_ORIGIN = 'https://daily-cloudcode-pa.googleapis.com';
const MAX_JSON_RESPONSE_BYTES = 8 * 1024 * 1024;
let lastExperimentsCache;
let lastOrchestratorRoleLog = '';
let warnedMissingOrchestratorRoleFlag = false;
const activeControllers = new Set();
/** Abort all in-flight passthrough/control upstream requests on proxy shutdown. */
function stopPassthroughRequests() {
    for (const controller of activeControllers) {
        controller.abort(new Error('Proxy is shutting down'));
    }
    activeControllers.clear();
}
/** Clear cached experiments payload (called on proxy stop and between tests). */
function clearExperimentsCache() {
    lastExperimentsCache = undefined;
    lastOrchestratorRoleLog = '';
    warnedMissingOrchestratorRoleFlag = false;
}
function hasRequestBody(method, body) {
    if (!body || body.length === 0)
        return false;
    const upper = (method || 'GET').toUpperCase();
    return upper !== 'GET' && upper !== 'HEAD';
}
function buildTargetUrl(reqUrl, targetBaseUrl) {
    return new URL(reqUrl || '/', targetBaseUrl).toString();
}
function safeJsonError(res, status, message) {
    if (res.destroyed || res.writableEnded || res.socket?.destroyed)
        return;
    if (res.headersSent) {
        res.destroy();
        return;
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message } }));
}
async function readBoundedText(webRes, signal, maxBytes = MAX_JSON_RESPONSE_BYTES, bodyTimeoutMs = electronTransport_1.DEFAULT_CONTROL_TIMEOUT_MS) {
    if (!webRes.body)
        return '';
    const reader = webRes.body.getReader();
    let timedOut = false;
    let timer;
    const resetTimer = () => {
        if (timer)
            clearTimeout(timer);
        if (bodyTimeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                void reader.cancel().catch(() => undefined);
            }, bodyTimeoutMs);
        }
    };
    const onAbort = () => {
        void reader.cancel().catch(() => undefined);
    };
    if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw signal.reason ?? new Error('Aborted');
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    resetTimer();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (timedOut) {
                throw Object.assign(new Error(`Upstream response body timed out after ${bodyTimeoutMs}ms`), {
                    name: 'TimeoutError',
                    code: 'ETIMEDOUT',
                });
            }
            if (done)
                break;
            resetTimer();
            if (!value)
                continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined);
                throw new Error(`response larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
            }
            chunks.push(value);
        }
        return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
    }
    finally {
        if (timer)
            clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}
function applyExperimentMerges(parsed, roleIds, deps) {
    const roleMerge = (0, modelCatalog_1.mergeOrchestratorModelRoles)(parsed, roleIds);
    const selectionMerge = deps.ensureOrchestratorSelectionFlag(roleMerge.payload);
    const i18nMerge = (0, modelCatalog_1.ensureNativeI18nFlag)(selectionMerge.payload);
    const changed = roleMerge.changed || selectionMerge.changed || i18nMerge.changed;
    if (changed) {
        const signature = `${roleIds.orchestrators.join(',')}|${roleIds.executors.join(',')}`;
        if (signature !== lastOrchestratorRoleLog) {
            lastOrchestratorRoleLog = signature;
            electron_log_1.default.info(`[Proxy] Added native role IDs: orchestrators=${roleIds.orchestrators.join(',') || '-'} executors=${roleIds.executors.join(',') || '-'}`);
        }
    }
    else if (!warnedMissingOrchestratorRoleFlag) {
        warnedMissingOrchestratorRoleFlag = true;
        electron_log_1.default.warn('[Proxy] listExperiments did not expose the orchestrator-model-roles flag; custom models stay out of the role pickers.');
    }
    return {
        body: Buffer.from(JSON.stringify(i18nMerge.payload), 'utf8'),
        changed,
    };
}
/**
 * Determine whether a non-generation Cloud Code path is a pure control/metadata
 * endpoint that can be streamed straight through without buffering or URL rewriting.
 */
function isDirectPassthroughPath(pathname) {
    return (pathname === '/v1internal:loadCodeAssist' ||
        pathname === '/v1internal:fetchUserInfo' ||
        pathname === '/v1internal:retrieveUserQuotaSummary' ||
        pathname === '/v1internal:writeTrajectoryAcls' ||
        pathname === '/v1internal/cascadeNuxes' ||
        pathname.startsWith('/v1internal/cascadeNuxes') ||
        pathname === '/v1internal:countTokens');
}
/**
 * Zero-buffer streaming passthrough for non-intercepted official Google endpoints.
 * Preserves `accept-encoding` upstream and delegates compression negotiation to
 * Chromium `net.fetch` (with `content-encoding`/`content-length` stripped on output).
 */
async function passthroughOfficialRequest(req, res, reqBody, options = {}) {
    const targetUrl = buildTargetUrl(req.url, options.targetBaseUrl || DEFAULT_CLOUD_CODE_ORIGIN);
    const headers = (0, electronTransport_1.sanitizeRequestHeaders)(req.headers);
    const controller = new AbortController();
    activeControllers.add(controller);
    const onCallerAbort = () => controller.abort(options.signal?.reason);
    const onClientClose = () => {
        if (!res.writableFinished)
            controller.abort();
    };
    if (options.signal?.aborted) {
        controller.abort(options.signal.reason);
    }
    else if (options.signal) {
        options.signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    res.once?.('close', onClientClose);
    try {
        const webRes = await (0, electronTransport_1.fetchUpstreamWithRetry)(targetUrl, {
            method: req.method || 'GET',
            headers,
            body: hasRequestBody(req.method, reqBody) ? new Uint8Array(reqBody) : undefined,
            redirect: 'manual',
        }, {
            timeoutMs: electronTransport_1.DEFAULT_CONTROL_TIMEOUT_MS,
            retryTimeoutMs: electronTransport_1.DEFAULT_CONTROL_RETRY_TIMEOUT_MS,
            maxRetries: electronTransport_1.DEFAULT_CONTROL_MAX_RETRIES,
            signal: controller.signal,
            onRetry: (attempt, error, delayMs) => {
                const msg = error instanceof Error ? error.message : String(error);
                electron_log_1.default.warn(`[Proxy] Retrying official passthrough ${req.url} (attempt ${attempt}, wait ${delayMs}ms): ${msg}`);
            },
        });
        await (0, electronTransport_1.pipeWebResponseToNode)(webRes, res);
    }
    catch (error) {
        if (controller.signal.aborted || options.isShuttingDown?.())
            return;
        const msg = error instanceof Error ? error.message : String(error);
        electron_log_1.default.error(`[Proxy] Official passthrough error for ${req.url}: ${msg}`);
        safeJsonError(res, 502, `Upstream official request failed: ${msg}`);
    }
    finally {
        activeControllers.delete(controller);
        if (options.signal)
            options.signal.removeEventListener('abort', onCallerAbort);
        res.off?.('close', onClientClose);
    }
}
/**
 * Fetch `/v1internal:fetchAvailableModels` via `electronTransport` with retries
 * and merge saved custom models onto the native catalog (or cached fallback).
 */
async function forwardCloudCodeCatalogWithTransport(req, res, body, targetUrl, deps) {
    const fullUrl = buildTargetUrl(req.url, targetUrl);
    const headers = (0, electronTransport_1.sanitizeRequestHeaders)(req.headers, { dropAcceptEncoding: true });
    const controller = new AbortController();
    activeControllers.add(controller);
    const onClientClose = () => {
        if (!res.writableFinished)
            controller.abort();
    };
    res.once?.('close', onClientClose);
    const reply = (catalog = {}, failure) => {
        if (res.headersSent || res.writableEnded || res.destroyed || res.socket?.destroyed)
            return;
        let effectiveCatalog = catalog;
        if (!failure && deps.hasNativeCatalogModels(catalog)) {
            deps.saveNativeCatalogCache(catalog);
        }
        else if (!deps.hasNativeCatalogModels(catalog)) {
            const reason = failure || 'empty catalog';
            const cached = deps.getCachedNativeCatalog();
            if (cached) {
                effectiveCatalog = cached;
                electron_log_1.default.warn(`[Proxy] Native model catalog unavailable (${reason}); reusing cached native catalog with saved models.`);
            }
            else {
                electron_log_1.default.warn(`[Proxy] Native model catalog unavailable (${reason}); listing saved models only.`);
            }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(deps.customCloudCodeCatalog(effectiveCatalog)));
    };
    try {
        const webRes = await (0, electronTransport_1.fetchUpstreamWithRetry)(fullUrl, {
            method: req.method || 'POST',
            headers,
            body: hasRequestBody(req.method, body) ? new Uint8Array(body) : undefined,
        }, {
            timeoutMs: electronTransport_1.DEFAULT_CONTROL_TIMEOUT_MS,
            retryTimeoutMs: electronTransport_1.DEFAULT_CONTROL_RETRY_TIMEOUT_MS,
            maxRetries: electronTransport_1.DEFAULT_CONTROL_MAX_RETRIES,
            signal: controller.signal,
            onRetry: (attempt, error, delayMs) => {
                const msg = error instanceof Error ? error.message : String(error);
                electron_log_1.default.warn(`[Proxy] Retrying native model catalog fetch (attempt ${attempt}, wait ${delayMs}ms) after ${msg}`);
            },
        });
        if (!webRes.ok) {
            await webRes.body?.cancel().catch(() => undefined);
            reply({}, `HTTP ${webRes.status || 'unknown'}`);
            return;
        }
        const text = await readBoundedText(webRes, controller.signal);
        try {
            reply(JSON.parse(text));
        }
        catch {
            reply({}, 'unreadable response');
        }
    }
    catch (error) {
        if (controller.signal.aborted || deps.isShuttingDown?.())
            return;
        const msg = error instanceof Error ? error.message : String(error);
        reply({}, msg);
    }
    finally {
        activeControllers.delete(controller);
        res.off?.('close', onClientClose);
    }
}
/**
 * Forward `/v1internal:listExperiments` via `electronTransport` with bounded retries
 * AND in-memory cache fallback so transient startup disconnects never return 502
 * and stall plugin/sidecar initialization.
 */
async function forwardCloudCodeExperimentsWithTransport(req, res, body, targetUrl, roleIds, deps) {
    const fullUrl = buildTargetUrl(req.url, targetUrl);
    const headers = (0, electronTransport_1.sanitizeRequestHeaders)(req.headers, { dropAcceptEncoding: true });
    const controller = new AbortController();
    activeControllers.add(controller);
    const onClientClose = () => {
        if (!res.writableFinished)
            controller.abort();
    };
    res.once?.('close', onClientClose);
    const sendCachedFallback = (reason) => {
        if (!lastExperimentsCache || res.headersSent || res.writableEnded || res.destroyed)
            return false;
        electron_log_1.default.warn(`[Proxy] listExperiments unavailable (${reason}); serving cached experiments to protect startup.`);
        const merged = applyExperimentMerges(structuredClone(lastExperimentsCache), roleIds, deps);
        res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Length': String(merged.body.length),
        });
        res.end(merged.body);
        return true;
    };
    try {
        const webRes = await (0, electronTransport_1.fetchUpstreamWithRetry)(fullUrl, {
            method: req.method || 'POST',
            headers,
            body: hasRequestBody(req.method, body) ? new Uint8Array(body) : undefined,
        }, {
            timeoutMs: electronTransport_1.DEFAULT_CONTROL_TIMEOUT_MS,
            retryTimeoutMs: electronTransport_1.DEFAULT_CONTROL_RETRY_TIMEOUT_MS,
            maxRetries: electronTransport_1.DEFAULT_CONTROL_MAX_RETRIES,
            signal: controller.signal,
            onRetry: (attempt, error, delayMs) => {
                const msg = error instanceof Error ? error.message : String(error);
                electron_log_1.default.warn(`[Proxy] Retrying listExperiments (attempt ${attempt}, wait ${delayMs}ms) after ${msg}`);
            },
        });
        const text = await readBoundedText(webRes, controller.signal);
        if (webRes.ok) {
            try {
                const parsed = JSON.parse(text);
                lastExperimentsCache = structuredClone(parsed);
                const merged = applyExperimentMerges(parsed, roleIds, deps);
                res.writeHead(webRes.status, {
                    'Content-Type': webRes.headers.get('content-type') || 'application/json',
                    'Content-Length': String(merged.body.length),
                });
                res.end(merged.body);
                return;
            }
            catch {
                // Malformed or non-JSON upstream response passes through unchanged below.
            }
        }
        const rawBuf = Buffer.from(text, 'utf8');
        res.writeHead(webRes.status || 502, {
            'Content-Type': webRes.headers.get('content-type') || 'application/json',
            'Content-Length': String(rawBuf.length),
        });
        res.end(rawBuf);
    }
    catch (error) {
        if (controller.signal.aborted || deps.isShuttingDown?.())
            return;
        const msg = error instanceof Error ? error.message : String(error);
        if (!sendCachedFallback(msg)) {
            safeJsonError(res, 502, msg);
        }
    }
    finally {
        activeControllers.delete(controller);
        res.off?.('close', onClientClose);
    }
}
//# sourceMappingURL=googlePassthrough.js.map