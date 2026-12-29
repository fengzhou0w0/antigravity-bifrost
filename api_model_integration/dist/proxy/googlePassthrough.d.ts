/**
 * Google Cloud Code passthrough and startup-endpoint interception backed by
 * `electronTransport` (`electron.net.fetch` in runtime, `globalThis.fetch` fallback).
 *
 * Key improvements over the upstream Node `https.request` implementation:
 * 1. Non-intercepted official endpoints (`loadCodeAssist`, `cascadeNuxes`,
 *    `fetchUserInfo`, `retrieveUserQuotaSummary`, `writeTrajectoryAcls`, etc.)
 *    stream directly with zero buffering and preserve `accept-encoding`.
 * 2. `/v1internal:listExperiments` retries transient transport failures AND falls
 *    back to the last successful payload in memory so plugin/sidecar init never
 *    fails with a 502 during brief proxy hiccups.
 * 3. Startup/control endpoints use bounded 15s/20s timeouts instead of stalling 120s.
 */
import type * as http from 'node:http';
import type { NativeSubagentRouting } from './nativeSubagentResponse';
import { type OrchestratorRoleIds } from './modelCatalog';
/** Abort all in-flight passthrough/control upstream requests on proxy shutdown. */
export declare function stopPassthroughRequests(): void;
export interface OfficialPassthroughOptions {
    /** Base origin to forward to (default `https://daily-cloudcode-pa.googleapis.com`). */
    targetBaseUrl?: string;
    /** Optional abort signal linked to client disconnect or proxy shutdown. */
    signal?: AbortSignal;
    /** Check whether the proxy is shutting down. */
    isShuttingDown?: () => boolean;
}
export interface CatalogForwardDeps {
    saveNativeCatalogCache: (catalog: unknown) => void;
    getCachedNativeCatalog: () => Record<string, unknown> | undefined;
    hasNativeCatalogModels: (catalog: unknown) => boolean;
    customCloudCodeCatalog: (nativeCatalog: unknown) => Record<string, unknown>;
    isShuttingDown?: () => boolean;
}
export interface ExperimentsForwardDeps {
    ensureOrchestratorSelectionFlag: (payload: unknown) => {
        payload: unknown;
        changed: boolean;
    };
    isShuttingDown?: () => boolean;
}
export interface OfficialGenerationDeps {
    redactUrlForLog: (url: string | undefined) => string;
    resolveGoogleProxyTimeoutMs: (isGeneration: boolean) => number;
    largeRequestWarnBytes: number;
    ensureCloudCodeFunctionCallSignatures: (body: Buffer) => Buffer;
    proactivelyCleanAnthropicHistory: (body: Buffer) => Buffer;
    classifyCloudCodeSignatureError: (status: number, errorText: string) => 'gemini' | 'anthropic' | null;
    rewriteCloudCodeThoughtSignatures: (body: Buffer) => Buffer | null | undefined;
    tryRewriteAnthropicSignatureError: (body: Buffer) => Buffer | null;
    forwardNativeGeneration: (upstream: http.IncomingMessage, downstream: http.ServerResponse, routing: NativeSubagentRouting, streamHint: boolean) => Promise<void>;
    isShuttingDown?: () => boolean;
}
export interface OfficialGenerationOptions {
    nativeSubagent?: NativeSubagentRouting;
    cloudCodeOrigin?: string;
    retriedSignatureSentinel?: boolean;
}
/** Clear cached experiments payload (called on proxy stop and between tests). */
export declare function clearExperimentsCache(): void;
/**
 * Determine whether a non-generation Cloud Code path is a pure control/metadata
 * endpoint that can be streamed straight through without buffering or URL rewriting.
 */
export declare function isDirectPassthroughPath(pathname: string): boolean;
/**
 * Zero-buffer streaming passthrough for non-intercepted official Google endpoints.
 * Preserves `accept-encoding` upstream and delegates compression negotiation to
 * Chromium `net.fetch` (with `content-encoding`/`content-length` stripped on output).
 */
export declare function passthroughOfficialRequest(req: http.IncomingMessage, res: http.ServerResponse, reqBody: Buffer, options?: OfficialPassthroughOptions): Promise<void>;
/**
 * Fetch `/v1internal:fetchAvailableModels` via `electronTransport` with retries
 * and merge saved custom models onto the native catalog (or cached fallback).
 */
export declare function forwardCloudCodeCatalogWithTransport(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer, targetUrl: string, deps: CatalogForwardDeps): Promise<void>;
/**
 * Forward `/v1internal:listExperiments` via `electronTransport` with bounded retries
 * AND in-memory cache fallback so transient startup disconnects never return 502
 * and stall plugin/sidecar initialization.
 */
export declare function forwardCloudCodeExperimentsWithTransport(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer, targetUrl: string, roleIds: OrchestratorRoleIds, deps: ExperimentsForwardDeps): Promise<void>;
/**
 * Forward official Google generation requests (`generateContent` / `streamGenerateContent`)
 * through Electron `net.fetch` while preserving thoughtSignature 400 sentinel recovery,
 * Anthropic thinking-signature stripping, `nativeSubagent` interception, 300s idle timeout,
 * and graceful shutdown cancellation.
 */
export declare function forwardOfficialGenerationWithTransport(req: http.IncomingMessage, res: http.ServerResponse, reqBody: Buffer, deps: OfficialGenerationDeps, options?: OfficialGenerationOptions): Promise<void>;
//# sourceMappingURL=googlePassthrough.d.ts.map