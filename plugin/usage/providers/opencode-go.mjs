/**
 * OpenCode Go rolling/weekly/monthly usage adapter.
 * Adapted from `@local/subscription-opencode-go`.
 */

export const DEFAULT_ENDPOINT = 'https://opencode.ai/zen/go/v1/usage';

const WINDOWS = [
  ['rolling', '滚动额度'],
  ['weekly', '每周额度'],
  ['monthly', '每月额度'],
];

function instant(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function finiteNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function createOpenCodeGoProvider(config = {}) {
  const endpoint = config.endpoint || DEFAULT_ENDPOINT;
  return {
    id: 'opencode-go',
    title: 'OpenCode Go',
    kind: 'limits',
    order: config.order ?? 20,
    credentialRefs: ['OPENCODE_GO_API_KEY'],
    credentialHint: '复用「提供方与密钥」中 OpenCode Go 的 API Key',
    async read({ credential, http }) {
      let data;
      try {
        data = await http.json(endpoint, {
          headers: { Authorization: `Bearer ${credential}` },
        });
      } catch (error) {
        if (error?.code === 'forbidden') error.message = '该 API Key 没有 OpenCode Go 订阅';
        else if (error?.code === 'unauthorized') error.message = 'OpenCode Zen API Key 无效或已过期';
        throw error;
      }
      const usage = data?.usage;
      if (usage === null || typeof usage !== 'object') {
        const error = new Error('usage 响应未包含 usage 对象');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      const limits = [];
      for (const [key, label] of WINDOWS) {
        const window = usage[key];
        if (window === null || typeof window !== 'object') continue;
        const percent = finiteNumber(window.percent);
        if (percent === undefined) continue;
        const resetsAt = instant(window.resetsAt);
        limits.push({
          key: `window.${key}`,
          label,
          usedPercent: percent,
          unit: 'percent',
          ...(resetsAt === undefined ? {} : { resetsAt }),
        });
      }
      if (limits.length === 0) {
        const error = new Error('usage 响应未包含可用的时间窗口');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return { limits };
    },
  };
}
