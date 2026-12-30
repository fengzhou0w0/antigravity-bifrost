import type { CustomModel } from '../proxy';
export declare const NATIVE_SUBAGENT_MODEL_PREFIX = "native:";
export interface SubagentModelLevelOption {
    value: string;
    levelKey: string;
    levelLabel: string;
    displayName: string;
}
export interface NativeSubagentModelGroup {
    familyKey: string;
    familyLabel: string;
    levels: SubagentModelLevelOption[];
}
export interface SubagentRouteLabel {
    modelName: string;
    displayName: string;
    shortLabel: string;
    selector?: string;
    updatedAt: number;
}
export declare function formatSubagentRouteLabel(modelName: string, customModels: ReadonlyArray<{
    name: string;
    displayName?: string;
}>, nativeCatalog?: unknown): {
    displayName: string;
    shortLabel: string;
};
export declare function recordPersistedSubagentRoute(dataDirectory: string, entry: {
    conversationId: string;
    modelName: string;
    selector?: string;
    updatedAt: number;
}, maxEntries?: number): void;
export declare function readSubagentRouteLabels(dataDirectory: string, liveEntries: ReadonlyArray<{
    conversationId: string;
    modelName: string;
    selector?: string;
    updatedAt: number;
}>, customModels: ReadonlyArray<{
    name: string;
    displayName?: string;
}>): Record<string, SubagentRouteLabel>;
/** Extract all valid official model IDs present in a cached native catalog snapshot. */
export declare function extractNativeSubagentModelIds(catalog: unknown): Set<string>;
/** Parse a `native:<catalogModelId>` subagent selector, returning the bare official model ID if valid. */
export declare function parseNativeSubagentModelId(selector: string): string | undefined;
/**
 * Resolve either an exact enabled custom model or a `native:<id>` official model target.
 * Checking exact custom matches first prevents shadowing user models whose name starts with `native:`.
 * When `allowedNativeIds` is provided and non-empty, unknown official IDs return `undefined` to fall back safely.
 */
export declare function resolveSubagentModelTarget(models: CustomModel[], selector: string, allowedNativeIds?: ReadonlySet<string>): string | undefined;
/** Parse official catalog entries into deduplicated model families with sorted thinking levels. */
export declare function extractNativeSubagentModelGroups(catalog: unknown): NativeSubagentModelGroup[];
/** Load and parse deduplicated official model families from `last_native_catalog.json`. */
export declare function readNativeSubagentModelGroups(dataDirectory: string): NativeSubagentModelGroup[];
/** Resolve saved names first; ambiguous aliases and disabled entries never select another model. */
export declare function resolveConfiguredSubagentModel(models: CustomModel[], selector: string): CustomModel | undefined;
//# sourceMappingURL=subagentModels.d.ts.map