"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.NATIVE_SUBAGENT_MODEL_PREFIX = void 0;
exports.formatSubagentRouteLabel = formatSubagentRouteLabel;
exports.recordPersistedSubagentRoute = recordPersistedSubagentRoute;
exports.readSubagentRouteLabels = readSubagentRouteLabels;
exports.extractNativeSubagentModelIds = extractNativeSubagentModelIds;
exports.parseNativeSubagentModelId = parseNativeSubagentModelId;
exports.resolveSubagentModelTarget = resolveSubagentModelTarget;
exports.extractNativeSubagentModelGroups = extractNativeSubagentModelGroups;
exports.readNativeSubagentModelGroups = readNativeSubagentModelGroups;
exports.resolveConfiguredSubagentModel = resolveConfiguredSubagentModel;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const modelCatalog_1 = require("./modelCatalog");
exports.NATIVE_SUBAGENT_MODEL_PREFIX = 'native:';
const COMPACT_LEVEL_SUFFIX = {
    low: 'L',
    medium: 'M',
    high: 'H',
    xhigh: 'XH',
    max: 'Max',
};
const ROUTE_LABELS_FILENAME = 'subagent_route_labels.json';
const MAX_PERSISTED_ROUTE_LABELS = 200;
function humanizeNativeModelId(id) {
    const parts = id
        .split(/[-_]+/)
        .filter(Boolean)
        .map((part) => {
        const lower = part.toLowerCase();
        if (lower === 'xhigh')
            return 'XHigh';
        return lower.charAt(0).toUpperCase() + lower.slice(1);
    });
    if (!parts.length)
        return id;
    const last = parts[parts.length - 1];
    if (parts.length > 1 && COMPACT_LEVEL_SUFFIX[last.toLowerCase()]) {
        return `${parts.slice(0, -1).join(' ')} (${last})`;
    }
    return parts.join(' ');
}
function compactRouteShortLabel(displayName) {
    let label = displayName.trim();
    const midDotIdx = label.indexOf(' · ');
    if (midDotIdx >= 0) {
        label = label.slice(midDotIdx + 3).trim();
    }
    label = label.replace(/^Gemini\s+/i, '').trim();
    let levelSuffix = '';
    const levelMatch = label.match(LEVEL_SUFFIX_RE);
    if (levelMatch) {
        const base = levelMatch[1].trim();
        const compact = COMPACT_LEVEL_SUFFIX[levelMatch[2].toLowerCase()];
        if (base && compact) {
            label = base;
            levelSuffix = `·${compact}`;
        }
    }
    if (label.length > 16) {
        label = `${label.slice(0, 15).trimEnd()}…`;
    }
    return `${label}${levelSuffix}` || displayName.trim();
}
function formatSubagentRouteLabel(modelName, customModels, nativeCatalog) {
    const custom = customModels.find((m) => m.name === modelName);
    let displayName;
    if (custom) {
        displayName = (typeof custom.displayName === 'string' && custom.displayName.trim()) || lastSegment(modelName);
    }
    else if (modelName.startsWith(exports.NATIVE_SUBAGENT_MODEL_PREFIX)) {
        const nativeId = modelName.slice(exports.NATIVE_SUBAGENT_MODEL_PREFIX.length);
        const rawModels = getRawCatalogModels(nativeCatalog);
        const entry = rawModels?.[nativeId];
        displayName =
            (typeof entry?.displayName === 'string' && entry.displayName.trim()) || humanizeNativeModelId(nativeId);
    }
    else {
        displayName = lastSegment(modelName);
    }
    return { displayName, shortLabel: compactRouteShortLabel(displayName) };
}
function readPersistedRouteMap(dataDirectory) {
    const filePath = path.join(dataDirectory, ROUTE_LABELS_FILENAME);
    if (!fs.existsSync(filePath))
        return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return {};
        const out = {};
        for (const [conversationId, raw] of Object.entries(parsed)) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw))
                continue;
            const rec = raw;
            if (typeof rec.modelName !== 'string' || !rec.modelName.trim())
                continue;
            out[conversationId] = {
                modelName: rec.modelName,
                ...(typeof rec.selector === 'string' ? { selector: rec.selector } : {}),
                updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
            };
        }
        return out;
    }
    catch {
        return {};
    }
}
function recordPersistedSubagentRoute(dataDirectory, entry, maxEntries = MAX_PERSISTED_ROUTE_LABELS) {
    if (!entry.conversationId || !entry.modelName)
        return;
    try {
        fs.mkdirSync(dataDirectory, { recursive: true });
        const records = readPersistedRouteMap(dataDirectory);
        records[entry.conversationId] = {
            modelName: entry.modelName,
            ...(typeof entry.selector === 'string' ? { selector: entry.selector } : {}),
            updatedAt: entry.updatedAt,
        };
        const trimmed = Object.entries(records)
            .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
            .slice(0, Math.max(1, maxEntries));
        const filePath = path.join(dataDirectory, ROUTE_LABELS_FILENAME);
        const tmpPath = `${filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(Object.fromEntries(trimmed)), 'utf8');
        fs.renameSync(tmpPath, filePath);
    }
    catch {
        // Non-fatal metadata persistence failure.
    }
}
function readSubagentRouteLabels(dataDirectory, liveEntries, customModels) {
    const merged = readPersistedRouteMap(dataDirectory);
    for (const entry of liveEntries) {
        if (!entry.conversationId || !entry.modelName)
            continue;
        merged[entry.conversationId] = {
            modelName: entry.modelName,
            ...(typeof entry.selector === 'string' ? { selector: entry.selector } : {}),
            updatedAt: entry.updatedAt,
        };
    }
    let nativeCatalog;
    const catalogPath = path.join(dataDirectory, 'last_native_catalog.json');
    if (fs.existsSync(catalogPath)) {
        try {
            nativeCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
        }
        catch {
            nativeCatalog = undefined;
        }
    }
    const result = {};
    for (const [conversationId, rec] of Object.entries(merged)) {
        const formatted = formatSubagentRouteLabel(rec.modelName, customModels, nativeCatalog);
        result[conversationId] = {
            modelName: rec.modelName,
            displayName: formatted.displayName,
            shortLabel: formatted.shortLabel,
            ...(rec.selector !== undefined ? { selector: rec.selector } : {}),
            updatedAt: rec.updatedAt,
        };
    }
    return result;
}
// Keep LEVEL_ORDER, LEVEL_LABELS, and LEVEL_SUFFIX_RE in sync with src/customPreload.ts.
const LEVEL_ORDER = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
const LEVEL_LABELS = {
    default: '默认',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'XHigh',
    max: 'Max',
};
const LEVEL_SUFFIX_RE = /^(.*?)\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i;
const NATIVE_MODEL_ID_RE = /^[a-zA-Z0-9._-]+$/;
const lastSegment = (value) => value.slice(value.lastIndexOf('/') + 1);
function getRawCatalogModels(catalog) {
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
        return undefined;
    const root = catalog;
    const nestedCatalog = root.catalog && typeof root.catalog === 'object' && !Array.isArray(root.catalog)
        ? root.catalog
        : undefined;
    const rawModels = root.models ??
        root.availableModels ??
        root.available_models ??
        nestedCatalog?.models ??
        nestedCatalog?.availableModels ??
        nestedCatalog?.available_models;
    if (!rawModels || typeof rawModels !== 'object' || Array.isArray(rawModels))
        return undefined;
    return rawModels;
}
/** Extract all valid official model IDs present in a cached native catalog snapshot. */
function extractNativeSubagentModelIds(catalog) {
    const ids = new Set();
    const rawModels = getRawCatalogModels(catalog);
    if (!rawModels)
        return ids;
    for (const id of Object.keys(rawModels)) {
        if (NATIVE_MODEL_ID_RE.test(id))
            ids.add(id);
    }
    return ids;
}
/** Parse a `native:<catalogModelId>` subagent selector, returning the bare official model ID if valid. */
function parseNativeSubagentModelId(selector) {
    if (typeof selector !== 'string')
        return undefined;
    const trimmed = selector.trim();
    if (!trimmed.startsWith(exports.NATIVE_SUBAGENT_MODEL_PREFIX))
        return undefined;
    const id = trimmed.slice(exports.NATIVE_SUBAGENT_MODEL_PREFIX.length).trim();
    if (!id || !NATIVE_MODEL_ID_RE.test(id))
        return undefined;
    return id;
}
/**
 * Resolve either an exact enabled custom model or a `native:<id>` official model target.
 * Checking exact custom matches first prevents shadowing user models whose name starts with `native:`.
 * When `allowedNativeIds` is provided and non-empty, unknown official IDs return `undefined` to fall back safely.
 */
function resolveSubagentModelTarget(models, selector, allowedNativeIds) {
    const exactCustom = models.find((model) => model.name === selector);
    if (exactCustom)
        return exactCustom.enabled !== false ? exactCustom.name : undefined;
    const nativeId = parseNativeSubagentModelId(selector);
    if (nativeId) {
        if (allowedNativeIds && allowedNativeIds.size > 0 && !allowedNativeIds.has(nativeId)) {
            return undefined;
        }
        return `${exports.NATIVE_SUBAGENT_MODEL_PREFIX}${nativeId}`;
    }
    return resolveConfiguredSubagentModel(models, selector)?.name;
}
/** Parse official catalog entries into deduplicated model families with sorted thinking levels. */
function extractNativeSubagentModelGroups(catalog) {
    const rawModels = getRawCatalogModels(catalog);
    if (!rawModels)
        return [];
    const families = new Map();
    for (const [id, entry] of Object.entries(rawModels)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            continue;
        if (!NATIVE_MODEL_ID_RE.test(id))
            continue;
        const record = entry;
        const displayName = typeof record.displayName === 'string' ? record.displayName.trim() : '';
        if (!displayName)
            continue;
        if (id.startsWith('tab_'))
            continue;
        if (/image|nano-banana/i.test(id))
            continue;
        if (id.startsWith('gemini-pro-orchestrator') || id === 'gemini-flash-worker-agy')
            continue;
        if (id.startsWith('gemini-2.5-'))
            continue;
        if (displayName.includes('(Orchestrator)') || displayName.startsWith('Orchestrator ('))
            continue;
        const match = LEVEL_SUFFIX_RE.exec(displayName);
        const familyLabel = match ? match[1].trim() : displayName;
        if (!familyLabel)
            continue;
        const levelKey = match ? match[2].toLowerCase() : 'default';
        const levelLabel = LEVEL_LABELS[levelKey] ?? '默认';
        const isTiered = id.includes('-tiered');
        const recommended = Boolean(record.recommended);
        let bucket = families.get(familyLabel);
        if (!bucket) {
            bucket = {
                familyKey: `native:${familyLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
                familyLabel,
                recommended,
                levels: new Map(),
            };
            families.set(familyLabel, bucket);
        }
        else if (recommended) {
            bucket.recommended = true;
        }
        const option = {
            value: `${exports.NATIVE_SUBAGENT_MODEL_PREFIX}${id}`,
            levelKey,
            levelLabel,
            displayName,
        };
        const existing = bucket.levels.get(levelKey);
        if (!existing || (existing.isTiered && !isTiered)) {
            bucket.levels.set(levelKey, { option, isTiered });
        }
    }
    return [...families.values()]
        .sort((a, b) => {
        if (a.recommended !== b.recommended)
            return a.recommended ? -1 : 1;
        return a.familyLabel.localeCompare(b.familyLabel);
    })
        .map((bucket) => ({
        familyKey: bucket.familyKey,
        familyLabel: bucket.familyLabel,
        levels: [...bucket.levels.values()]
            .map((item) => item.option)
            .sort((a, b) => LEVEL_ORDER.indexOf(a.levelKey) - LEVEL_ORDER.indexOf(b.levelKey)),
    }));
}
/** Load and parse deduplicated official model families from `last_native_catalog.json`. */
function readNativeSubagentModelGroups(dataDirectory) {
    try {
        const cachePath = path.join(dataDirectory, 'last_native_catalog.json');
        if (!fs.existsSync(cachePath))
            return [];
        const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        return extractNativeSubagentModelGroups(parsed);
    }
    catch {
        return [];
    }
}
/** Resolve saved names first; ambiguous aliases and disabled entries never select another model. */
function resolveConfiguredSubagentModel(models, selector) {
    const exact = models.find((model) => model.name === selector);
    if (exact)
        return exact.enabled !== false ? exact : undefined;
    const alias = selector.replace(/^models\//, '');
    // A looser tier is only consulted when every stricter tier found nothing, so a
    // fuzzy match can never make an alias that used to be unique ambiguous.
    const tiers = [
        (model) => (0, modelCatalog_1.catalogModelSlug)(model, models) === alias ||
            (0, modelCatalog_1.localModelSlug)(model) === alias ||
            (0, modelCatalog_1.legacyLocalModelSlug)(model) === alias,
        (model) => model.name === `models/${alias}` ||
            [model.displayName, model.externalModelName].some((name) => name === selector || name === alias),
        (model) => [model.name, model.externalModelName].some((name) => typeof name === 'string' && lastSegment(name) === lastSegment(alias)),
    ];
    for (const tier of tiers) {
        const matches = models.filter(tier);
        if (matches.length)
            return matches.length === 1 && matches[0].enabled !== false ? matches[0] : undefined;
    }
    return undefined;
}
//# sourceMappingURL=subagentModels.js.map