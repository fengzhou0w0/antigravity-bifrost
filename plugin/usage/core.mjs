/**
 * Usage & balance snapshot core: provider registry, TTL caching, inflight
 * deduplication, stale-on-transient-failure fallback, secret redaction,
 * and safe whitelisted `.env` persistence.
 * Adapted from `@local/subscriptions-core/core`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHttpFacade, redact, shortMessage } from './http.mjs';
import { evaluateBillingList, validateBilling } from './billing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DOTENV_DIST = path.resolve(__dirname, '..', '..', 'api_model_integration', 'dist', 'hermes', 'dotenv.js');

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_REFRESH_INTERVAL_MS = 300_000;
const DEFAULT_STALE_WINDOW_MS = 10 * 60_000;

export const USAGE_CREDENTIAL_WHITELIST = Object.freeze([
  'XIAOMI_MIMO_CONSOLE_COOKIE',
  'OPENCODE_GO_API_KEY',
]);

const require = createRequire(import.meta.url);

function loadDotEnvModule() {
  try {
    if (fs.existsSync(DEFAULT_DOTENV_DIST)) {
      return require(DEFAULT_DOTENV_DIST);
    }
  } catch {
    // Fallback below.
  }
  return null;
}

export function loadDotEnvMap(dataDir) {
  const mod = loadDotEnvModule();
  if (mod?.loadHermesDotEnv) {
    return mod.loadHermesDotEnv(dataDir);
  }
  const envPath = path.join(dataDir, '.env');
  const map = {};
  try {
    const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const body = trimmed.startsWith('export ') ? trimmed.slice(7).trimStart() : trimmed;
      const eq = body.indexOf('=');
      if (eq <= 0) continue;
      const key = body.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = body.slice(eq + 1).trim();
      if (val.startsWith('"')) {
        let end = -1;
        for (let i = 1; i < val.length; i += 1) {
          if (val[i] === '\\') {
            i += 1;
            continue;
          }
          if (val[i] === '"') {
            end = i;
            break;
          }
        }
        const inner = end >= 0 ? val.slice(1, end) : val.slice(1);
        val = inner.replace(/\\([nrt"\\])/g, (_m, ch) =>
          ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch,
        );
      } else if (val.startsWith("'")) {
        const end = val.indexOf("'", 1);
        val = end >= 0 ? val.slice(1, end) : val.slice(1);
      } else {
        const commentIdx = val.search(/\s+#/);
        if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
      }
      map[key] = val;
    }
  } catch {
    // Missing or unreadable .env yields empty map.
  }
  return map;
}

export function getEnvValue(key, dotEnv, processEnv = process.env) {
  const mod = loadDotEnvModule();
  if (mod?.getEnvPreferDotEnv) {
    return mod.getEnvPreferDotEnv(key, dotEnv, processEnv);
  }
  if (Object.prototype.hasOwnProperty.call(dotEnv, key)) {
    const val = String(dotEnv[key] ?? '').trim();
    if (val) return val;
  }
  return String(processEnv[key] ?? '').trim();
}

function escapeDotEnvValue(value) {
  const str = String(value ?? '');
  if (str === '') return '';
  if (/[\s#"']/.test(str) || str.includes('\\')) {
    return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
  }
  return str;
}

/**
 * Safely update or clear a whitelisted credential key in `<dataDir>/.env`.
 * Preserves unrelated lines, comments, and line ordering.
 */
export function saveUsageCredential(dataDir, key, { value = '', clear = false } = {}) {
  if (!USAGE_CREDENTIAL_WHITELIST.includes(key)) {
    throw new Error(`不允许通过此接口修改环境变量：${key}`);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const envPath = path.join(dataDir, '.env');
  const exists = fs.existsSync(envPath);
  const raw = exists ? fs.readFileSync(envPath, 'utf8') : '';
  const hasCrlf = raw.includes('\r\n');
  const eol = hasCrlf ? '\r\n' : '\n';
  const lines = raw === '' ? [] : raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const lineRe = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
  const nextLines = [];
  let updated = false;
  const cleaned = String(value ?? '').trim();

  for (const line of lines) {
    if (lineRe.test(line)) {
      if (!clear && cleaned !== '') {
        if (!updated) {
          nextLines.push(`${key}=${escapeDotEnvValue(cleaned)}`);
          updated = true;
        }
      }
      continue;
    }
    nextLines.push(line);
  }

  if (!clear && cleaned !== '' && !updated) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== '') {
      nextLines.push('');
    }
    nextLines.push(`${key}=${escapeDotEnvValue(cleaned)}`);
  }

  let output = nextLines.join(eol);
  if (output !== '' && !output.endsWith(eol)) output += eol;

  const tmpPath = `${envPath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, output, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, envPath);
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
  }
  return { ok: true, key, configured: !clear && cleaned !== '' };
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function defined(object) {
  const copy = {};
  for (const [key, value] of Object.entries(object)) {
    if (value !== undefined) copy[key] = value;
  }
  return copy;
}

function assertProvider(entry) {
  if (entry === null || typeof entry !== 'object') {
    throw new Error('usage: provider must be an object');
  }
  if (typeof entry.id !== 'string' || entry.id === '') {
    throw new Error('usage: provider "id" must be a non-empty string');
  }
  if (typeof entry.title !== 'string' || entry.title === '') {
    throw new Error(`usage: provider "${entry.id}" needs a title`);
  }
  if (typeof entry.read !== 'function') {
    throw new Error(`usage: provider "${entry.id}" needs a read() function`);
  }
  if (entry.kind !== undefined && !['balance', 'limits', 'both'].includes(entry.kind)) {
    throw new Error(`usage: provider "${entry.id}" has an unknown kind`);
  }
}

function normalizeSubscriptions(entries, now) {
  if (!Array.isArray(entries)) return [];
  const result = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    if (typeof entry.type !== 'string' || entry.type === '') continue;
    const expiresAt = finite(entry.expiresAt);
    const explicit = entry.status === 'expired' || entry.status === 'active' ? entry.status : undefined;
    const status = explicit ?? (expiresAt === undefined ? undefined : expiresAt <= now ? 'expired' : 'active');
    result.push(
      defined({
        key: typeof entry.key === 'string' && entry.key !== '' ? entry.key : `subscription:${entry.type}`,
        type: entry.type,
        label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : undefined,
        expiresAt,
        status,
      }),
    );
  }
  return result;
}

function normalizeBalances(entries) {
  if (!Array.isArray(entries)) return [];
  const result = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const amount = finite(entry.amount);
    if (amount === undefined) continue;
    const unit = typeof entry.unit === 'string' && entry.unit !== '' ? entry.unit : 'credit';
    result.push(
      defined({
        key: typeof entry.key === 'string' && entry.key !== '' ? entry.key : `balance:${unit}`,
        label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : unit,
        amount,
        unit,
        kind: typeof entry.kind === 'string' && entry.kind !== '' ? entry.kind : undefined,
      }),
    );
  }
  return result;
}

function normalizeLimits(entries) {
  if (!Array.isArray(entries)) return [];
  const result = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const used = finite(entry.used);
    const limit = finite(entry.limit);
    let usedPercent = finite(entry.usedPercent);
    if (usedPercent === undefined && used !== undefined && limit !== undefined && limit > 0) {
      usedPercent = (used / limit) * 100;
    }
    if (usedPercent === undefined) continue;
    usedPercent = Math.min(100, Math.max(0, usedPercent));
    const details = Array.isArray(entry.details)
      ? entry.details
          .filter((detail) => detail !== null && typeof detail === 'object' && typeof detail.label === 'string')
          .map((detail) =>
            defined({
              label: detail.label,
              used: finite(detail.used),
              limit: finite(detail.limit),
              unit: typeof detail.unit === 'string' && detail.unit !== '' ? detail.unit : undefined,
            }),
          )
      : [];
    result.push(
      defined({
        key: typeof entry.key === 'string' && entry.key !== '' ? entry.key : `limit:${result.length}`,
        label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : 'Limit',
        usedPercent,
        remainingPercent: Math.min(100, Math.max(0, 100 - usedPercent)),
        used,
        limit,
        unit: typeof entry.unit === 'string' && entry.unit !== '' ? entry.unit : 'percent',
        periodMs: finite(entry.periodMs),
        resetsAt: finite(entry.resetsAt),
        details: details.length === 0 ? undefined : details,
      }),
    );
  }
  return result;
}

export function createUsageCore(options = {}) {
  const {
    dataDir,
    ttlMs = DEFAULT_TTL_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS,
    staleWindowMs = DEFAULT_STALE_WINDOW_MS,
    now = () => Date.now(),
    fetchImpl = globalThis.fetch,
    loadEnv = () => (dataDir ? loadDotEnvMap(dataDir) : {}),
    processEnv = process.env,
  } = options;

  const providers = new Map();
  const cache = new Map();
  const secrets = new Set();
  let inflight = null;
  let inflightForce = false;
  let cacheEpoch = 0;

  const clean = (text) => {
    const raw = text instanceof Error ? text.message : String(text ?? '');
    return shortMessage(redact(raw, secrets));
  };

  function hashCredential(val) {
    if (!val) return '';
    return crypto.createHash('sha256').update(val).digest('hex');
  }

  function failure(error, transientHint) {
    const transient = typeof error?.transient === 'boolean' ? error.transient : (transientHint ?? true);
    const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'failed';
    return { code, message: clean(error), transient };
  }

  function resolveCredential(provider, dotEnv) {
    const refs = Array.isArray(provider.credentialRefs)
      ? provider.credentialRefs
      : provider.credentialRef
        ? [provider.credentialRef]
        : [];
    if (refs.length === 0) return { value: undefined, ref: undefined };
    for (const ref of refs) {
      const val = getEnvValue(ref, dotEnv, processEnv);
      if (val) {
        secrets.add(val);
        return { value: val, ref };
      }
    }
    return { value: undefined, ref: refs[0] };
  }

  function pack(provider, reading, matchedRef) {
    const definitions = Array.isArray(reading.billingDefinitions) ? reading.billingDefinitions : [];
    const billing = definitions.length === 0 ? [] : evaluateBillingList(definitions, now());
    const refs = Array.isArray(provider.credentialRefs)
      ? provider.credentialRefs
      : provider.credentialRef
        ? [provider.credentialRef]
        : [];
    const editableKey = refs.find((ref) => USAGE_CREDENTIAL_WHITELIST.includes(ref));
    return defined({
      id: provider.id,
      title: provider.title,
      kind: provider.kind,
      order: provider.order,
      credentialRef: matchedRef ?? refs[0],
      credentialRefs: refs.length > 0 ? refs : undefined,
      editableCredentialKey: editableKey,
      credentialHint: provider.credentialHint,
      status: reading.status,
      subscriptions: reading.subscriptions.length === 0 ? undefined : reading.subscriptions,
      balances: reading.balances.length === 0 ? undefined : reading.balances,
      limits: reading.limits.length === 0 ? undefined : reading.limits,
      billing: billing.length === 0 ? undefined : billing,
      error: reading.error,
      fetchedAt: reading.fetchedAt,
      stale: reading.stale === true ? true : undefined,
    });
  }

  async function readOne(provider, force, signal, dotEnv, epochAtStart) {
    const cached = cache.get(provider.id);
    const current = now();
    const { value: credential, ref: matchedRef } = resolveCredential(provider, dotEnv);
    const credHash = hashCredential(credential);
    const cacheMatchesCred =
      cached !== undefined && cached.matchedRef === matchedRef && cached.credHash === credHash;

    if (!force && cacheMatchesCred && current - cached.at < ttlMs) {
      return pack(provider, cached.reading, cached.matchedRef ?? matchedRef);
    }

    const hasRefs =
      (Array.isArray(provider.credentialRefs) && provider.credentialRefs.length > 0) ||
      Boolean(provider.credentialRef);
    if (hasRefs && !credential) {
      cache.delete(provider.id);
      return pack(
        provider,
        {
          status: 'unconfigured',
          subscriptions: [],
          balances: [],
          limits: [],
          billingDefinitions: [],
          error: { code: 'unconfigured', message: matchedRef || '未配置凭据', transient: false },
          fetchedAt: current,
        },
        matchedRef,
      );
    }

    try {
      const http = createHttpFacade(timeoutMs, signal, fetchImpl);
      const reading = await provider.read({
        credential,
        credentialRef: matchedRef,
        http,
        env: (key) => getEnvValue(key, dotEnv, processEnv),
        config: provider.config ?? {},
      });
      const normalized = {
        status: 'ok',
        subscriptions: normalizeSubscriptions(reading?.subscriptions, current),
        balances: normalizeBalances(reading?.balances),
        limits: normalizeLimits(reading?.limits),
        billingDefinitions: Array.isArray(reading?.billing) ? reading.billing : [],
        fetchedAt: current,
      };
      if (epochAtStart === cacheEpoch) {
        cache.set(provider.id, { at: current, reading: normalized, matchedRef, credHash });
      }
      return pack(provider, normalized, matchedRef);
    } catch (error) {
      if (signal?.aborted === true) throw error;
      const failureInfo = failure(error, true);
      if (cacheMatchesCred && current - cached.at < staleWindowMs && failureInfo.transient) {
        const stale = { ...cached.reading, stale: true, error: failureInfo };
        return pack(provider, stale, cached.matchedRef ?? matchedRef);
      }
      return pack(
        provider,
        {
          status: 'error',
          subscriptions: [],
          balances: [],
          limits: [],
          billingDefinitions: [],
          error: failureInfo,
          fetchedAt: current,
        },
        matchedRef,
      );
    }
  }

  async function snapshot(opts = {}) {
    const force = opts.force === true;
    const epochAtStart = cacheEpoch;
    if (inflight !== null && (!force || inflightForce)) {
      return inflight;
    }
    const run = (async () => {
      const dotEnv = loadEnv();
      const signal = opts.signal;
      const ordered = [...providers.values()].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id),
      );
      const results = await Promise.all(
        ordered.map((provider) => readOne(provider, force, signal, dotEnv, epochAtStart)),
      );
      return {
        version: 1,
        generatedAt: now(),
        refreshIntervalMs,
        editableCredentialKeys: [...USAGE_CREDENTIAL_WHITELIST],
        providers: results,
      };
    })();
    if (inflight === null || force) {
      inflight = run;
      inflightForce = force;
    }
    try {
      return await run;
    } finally {
      if (inflight === run) {
        inflight = null;
        inflightForce = false;
      }
    }
  }

  return {
    version: 1,
    registerProvider(entry) {
      assertProvider(entry);
      if (providers.has(entry.id)) {
        throw new Error(`usage: provider "${entry.id}" is already registered`);
      }
      if (Array.isArray(entry.billing)) {
        for (const definition of entry.billing) validateBilling(definition, `${entry.id}.billing`);
      }
      providers.set(entry.id, entry);
      cache.delete(entry.id);
      return () => {
        providers.delete(entry.id);
        cache.delete(entry.id);
      };
    },
    listProviders() {
      return [...providers.values()].map((entry) => ({
        id: entry.id,
        title: entry.title,
        kind: entry.kind,
        order: entry.order,
        credentialRefs: entry.credentialRefs ?? (entry.credentialRef ? [entry.credentialRef] : []),
      }));
    },
    snapshot,
    invalidate(id) {
      cacheEpoch += 1;
      if (id === undefined) cache.clear();
      else cache.delete(id);
    },
  };
}
