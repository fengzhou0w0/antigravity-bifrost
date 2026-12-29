import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CustomModel } from '../proxy';
import { catalogModelSlug, legacyLocalModelSlug, localModelSlug } from './modelCatalog';

export const NATIVE_SUBAGENT_MODEL_PREFIX = 'native:';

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

// Keep LEVEL_ORDER, LEVEL_LABELS, and LEVEL_SUFFIX_RE in sync with src/customPreload.ts.
const LEVEL_ORDER = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
const LEVEL_LABELS: Record<string, string> = {
  default: '默认',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};
const LEVEL_SUFFIX_RE = /^(.*?)\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i;
const NATIVE_MODEL_ID_RE = /^[a-zA-Z0-9._-]+$/;

const lastSegment = (value: string) => value.slice(value.lastIndexOf('/') + 1);

function getRawCatalogModels(catalog: unknown): Record<string, unknown> | undefined {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return undefined;
  const root = catalog as Record<string, unknown>;
  const nestedCatalog =
    root.catalog && typeof root.catalog === 'object' && !Array.isArray(root.catalog)
      ? (root.catalog as Record<string, unknown>)
      : undefined;
  const rawModels =
    root.models ??
    root.availableModels ??
    root.available_models ??
    nestedCatalog?.models ??
    nestedCatalog?.availableModels ??
    nestedCatalog?.available_models;
  if (!rawModels || typeof rawModels !== 'object' || Array.isArray(rawModels)) return undefined;
  return rawModels as Record<string, unknown>;
}

/** Extract all valid official model IDs present in a cached native catalog snapshot. */
export function extractNativeSubagentModelIds(catalog: unknown): Set<string> {
  const ids = new Set<string>();
  const rawModels = getRawCatalogModels(catalog);
  if (!rawModels) return ids;
  for (const id of Object.keys(rawModels)) {
    if (NATIVE_MODEL_ID_RE.test(id)) ids.add(id);
  }
  return ids;
}

/** Parse a `native:<catalogModelId>` subagent selector, returning the bare official model ID if valid. */
export function parseNativeSubagentModelId(selector: string): string | undefined {
  if (typeof selector !== 'string') return undefined;
  const trimmed = selector.trim();
  if (!trimmed.startsWith(NATIVE_SUBAGENT_MODEL_PREFIX)) return undefined;
  const id = trimmed.slice(NATIVE_SUBAGENT_MODEL_PREFIX.length).trim();
  if (!id || !NATIVE_MODEL_ID_RE.test(id)) return undefined;
  return id;
}

/**
 * Resolve either an exact enabled custom model or a `native:<id>` official model target.
 * Checking exact custom matches first prevents shadowing user models whose name starts with `native:`.
 * When `allowedNativeIds` is provided and non-empty, unknown official IDs return `undefined` to fall back safely.
 */
export function resolveSubagentModelTarget(
  models: CustomModel[],
  selector: string,
  allowedNativeIds?: ReadonlySet<string>,
): string | undefined {
  const exactCustom = models.find((model) => model.name === selector);
  if (exactCustom) return exactCustom.enabled !== false ? exactCustom.name : undefined;
  const nativeId = parseNativeSubagentModelId(selector);
  if (nativeId) {
    if (allowedNativeIds && allowedNativeIds.size > 0 && !allowedNativeIds.has(nativeId)) {
      return undefined;
    }
    return `${NATIVE_SUBAGENT_MODEL_PREFIX}${nativeId}`;
  }
  return resolveConfiguredSubagentModel(models, selector)?.name;
}

/** Parse official catalog entries into deduplicated model families with sorted thinking levels. */
export function extractNativeSubagentModelGroups(catalog: unknown): NativeSubagentModelGroup[] {
  const rawModels = getRawCatalogModels(catalog);
  if (!rawModels) return [];

  interface FamilyBucket {
    familyKey: string;
    familyLabel: string;
    recommended: boolean;
    levels: Map<string, { option: SubagentModelLevelOption; isTiered: boolean }>;
  }

  const families = new Map<string, FamilyBucket>();
  for (const [id, entry] of Object.entries(rawModels as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!NATIVE_MODEL_ID_RE.test(id)) continue;
    const record = entry as Record<string, unknown>;
    const displayName = typeof record.displayName === 'string' ? record.displayName.trim() : '';
    if (!displayName) continue;
    if (id.startsWith('tab_')) continue;
    if (/image|nano-banana/i.test(id)) continue;
    if (id.startsWith('gemini-pro-orchestrator') || id === 'gemini-flash-worker-agy') continue;
    if (id.startsWith('gemini-2.5-')) continue;
    if (displayName.includes('(Orchestrator)') || displayName.startsWith('Orchestrator (')) continue;

    const match = LEVEL_SUFFIX_RE.exec(displayName);
    const familyLabel = match ? match[1].trim() : displayName;
    if (!familyLabel) continue;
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
    } else if (recommended) {
      bucket.recommended = true;
    }

    const option: SubagentModelLevelOption = {
      value: `${NATIVE_SUBAGENT_MODEL_PREFIX}${id}`,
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
      if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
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
export function readNativeSubagentModelGroups(dataDirectory: string): NativeSubagentModelGroup[] {
  try {
    const cachePath = path.join(dataDirectory, 'last_native_catalog.json');
    if (!fs.existsSync(cachePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    return extractNativeSubagentModelGroups(parsed);
  } catch {
    return [];
  }
}

/** Resolve saved names first; ambiguous aliases and disabled entries never select another model. */
export function resolveConfiguredSubagentModel(models: CustomModel[], selector: string): CustomModel | undefined {
  const exact = models.find((model) => model.name === selector);
  if (exact) return exact.enabled !== false ? exact : undefined;
  const alias = selector.replace(/^models\//, '');
  // A looser tier is only consulted when every stricter tier found nothing, so a
  // fuzzy match can never make an alias that used to be unique ambiguous.
  const tiers: ((model: CustomModel) => boolean)[] = [
    (model) =>
      catalogModelSlug(model, models) === alias ||
      localModelSlug(model) === alias ||
      legacyLocalModelSlug(model) === alias,
    (model) =>
      model.name === `models/${alias}` ||
      [model.displayName, model.externalModelName].some((name) => name === selector || name === alias),
    (model) =>
      [model.name, model.externalModelName].some(
        (name) => typeof name === 'string' && lastSegment(name) === lastSegment(alias),
      ),
  ];
  for (const tier of tiers) {
    const matches = models.filter(tier);
    if (matches.length) return matches.length === 1 && matches[0].enabled !== false ? matches[0] : undefined;
  }
  return undefined;
}
