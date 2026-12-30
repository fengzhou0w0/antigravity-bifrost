/**
 * Zhipu / Z.AI Coding Plan quota adapter.
 * Automatically picks CN (`open.bigmodel.cn`) vs global (`api.z.ai`) endpoint
 * based on `ZAI_QUOTA_ENDPOINT`, `GLM_BASE_URL`, or credential ref.
 * Adapted from `@local/subscription-zhipu`.
 */

export const CN_ENDPOINT = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';
export const GLOBAL_ENDPOINT = 'https://api.z.ai/api/monitor/usage/quota/limit';

const UNIT_MS = {
  3: 60 * 60 * 1000,
  6: 7 * 24 * 60 * 60 * 1000,
  1: 24 * 60 * 60 * 1000,
  5: 60 * 1000,
};

function tokenWindowKey(entry) {
  if (entry.number === 5 && entry.unit === 3) return 'window.5h';
  if (entry.number === 1 && entry.unit === 6) return 'window.weekly';
  return `window.u${String(entry.unit)}n${String(entry.number)}`;
}

function tokenWindowLabel(entry) {
  if (entry.number === 5 && entry.unit === 3) return '5 小时额度';
  if (entry.number === 1 && entry.unit === 6) return '每周额度';
  return `${String(entry.number)} × unit ${String(entry.unit)}`;
}

export function resolveZhipuEndpoint({ env, credentialRef, explicitEndpoint }) {
  if (explicitEndpoint) return explicitEndpoint;
  const override = env?.('ZAI_QUOTA_ENDPOINT');
  if (override && /^https?:\/\//.test(override)) return override;
  const baseUrl = (env?.('GLM_BASE_URL') || env?.('ZAI_BASE_URL') || '').toLowerCase();
  if (baseUrl.includes('bigmodel.cn') || credentialRef === 'ZAI_CODING_CN_API_KEY') {
    return CN_ENDPOINT;
  }
  return GLOBAL_ENDPOINT;
}

function finiteNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function normalizeZhipuLimits(limits) {
  if (!Array.isArray(limits)) return [];
  const result = [];
  for (const entry of limits) {
    if (entry === null || typeof entry !== 'object') continue;
    const percentage = finiteNumber(entry.percentage);
    if (percentage === undefined) continue;
    const resetsAt = finiteNumber(entry.nextResetTime);
    const details = Array.isArray(entry.usageDetails)
      ? entry.usageDetails
          .filter((detail) => detail !== null && typeof detail === 'object' && typeof detail.modelCode === 'string')
          .map((detail) => ({ label: detail.modelCode, used: finiteNumber(detail.usage), unit: 'request' }))
      : [];
    if (entry.type === 'TIME_LIMIT') {
      result.push({
        key: 'tool.monthly',
        label: '工具月额度',
        usedPercent: percentage,
        used: finiteNumber(entry.currentValue),
        limit: finiteNumber(entry.usage),
        unit: 'request',
        ...(resetsAt === undefined ? {} : { resetsAt }),
        ...(details.length === 0 ? {} : { details }),
      });
      continue;
    }
    const unitMs = UNIT_MS[entry.unit];
    const periodMs = unitMs !== undefined && Number.isFinite(entry.number) ? unitMs * entry.number : undefined;
    result.push({
      key: tokenWindowKey(entry),
      label: tokenWindowLabel(entry),
      usedPercent: percentage,
      unit: 'percent',
      ...(periodMs === undefined ? {} : { periodMs }),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    });
  }
  return result;
}

export function createZhipuProvider(config = {}) {
  return {
    id: 'zhipu',
    title: '智谱 GLM / Z.AI',
    kind: 'limits',
    order: config.order ?? 30,
    credentialRefs: ['GLM_API_KEY', 'ZAI_API_KEY', 'Z_AI_API_KEY', 'ZAI_CODING_CN_API_KEY'],
    credentialHint: '复用「提供方与密钥」中 Z.AI / GLM 的 API Key（自动识别国内/国际端点）',
    async read({ credential, credentialRef, http, env }) {
      const endpoint = resolveZhipuEndpoint({ env, credentialRef, explicitEndpoint: config.endpoint });
      const data = await http.json(endpoint, {
        headers: { Authorization: `Bearer ${credential}` },
      });
      if (data === null || typeof data !== 'object' || data.success !== true || data.code !== 200) {
        const error = new Error(typeof data?.msg === 'string' && data.msg !== '' ? data.msg : '智谱额度接口返回错误');
        error.code = 'api';
        error.transient = false;
        throw error;
      }
      const level = data.data?.level;
      const subscriptions = typeof level === 'string' && level !== '' ? [{ key: 'plan', type: level }] : [];
      const limits = normalizeZhipuLimits(data.data?.limits);
      if (limits.length === 0 && subscriptions.length === 0) {
        const error = new Error('额度响应未包含 limits 或套餐级别');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return { subscriptions, limits };
    },
  };
}
