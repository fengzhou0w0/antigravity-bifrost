/**
 * OpenRouter credits & key limit adapter.
 * Reuses `OPENROUTER_API_KEY` from `.env`.
 */

export const AUTH_KEY_ENDPOINT = 'https://openrouter.ai/api/v1/auth/key';
export const CREDITS_ENDPOINT = 'https://openrouter.ai/api/v1/credits';

function amount(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function createOpenRouterProvider(config = {}) {
  const keyEndpoint = config.keyEndpoint || AUTH_KEY_ENDPOINT;
  const creditsEndpoint = config.creditsEndpoint || CREDITS_ENDPOINT;
  return {
    id: 'openrouter',
    title: 'OpenRouter',
    kind: 'both',
    order: config.order ?? 60,
    credentialRefs: ['OPENROUTER_API_KEY'],
    credentialHint: '复用「提供方与密钥」中 OpenRouter 的 API Key',
    async read({ credential, http }) {
      const headers = { Authorization: `Bearer ${credential}` };
      const [keyRes, creditsRes] = await Promise.allSettled([
        http.json(keyEndpoint, { headers }),
        http.json(creditsEndpoint, { headers }),
      ]);
      if (keyRes.status === 'rejected' && creditsRes.status === 'rejected') {
        const keyErr = keyRes.reason;
        if (keyErr?.code === 'unauthorized' || keyErr?.code === 'forbidden') {
          throw keyErr;
        }
        throw creditsRes.reason;
      }
      const balances = [];
      const limits = [];
      if (creditsRes.status === 'fulfilled') {
        const total = amount(creditsRes.value?.data?.total_credits);
        const used = amount(creditsRes.value?.data?.total_usage);
        if (total !== undefined && used !== undefined) {
          const remaining = Math.max(0, total - used);
          balances.push({ key: 'remaining:USD', label: '剩余额度', amount: remaining, unit: 'USD', kind: 'total' });
          balances.push({ key: 'total:USD', label: '累计充值', amount: total, unit: 'USD', kind: 'toppedUp' });
          if (total > 0) {
            limits.push({
              key: 'credits.total',
              label: '信用额度使用',
              usedPercent: (used / total) * 100,
              used,
              limit: total,
              unit: 'USD',
            });
          }
        }
      }
      if (keyRes.status === 'fulfilled') {
        const k = keyRes.value?.data;
        const kLimit = amount(k?.limit);
        const kUsage = amount(k?.usage);
        const kRemaining = amount(k?.limit_remaining);
        if (kRemaining !== undefined && balances.length === 0) {
          balances.push({ key: 'keyRemaining:USD', label: 'Key 剩余', amount: kRemaining, unit: 'USD', kind: 'total' });
        }
        if (kLimit !== undefined && kLimit > 0 && kUsage !== undefined) {
          limits.push({
            key: 'key.limit',
            label: '当前 Key 限额',
            usedPercent: (kUsage / kLimit) * 100,
            used: kUsage,
            limit: kLimit,
            unit: 'USD',
          });
        }
      }
      if (balances.length === 0 && limits.length === 0) {
        const error = new Error('OpenRouter 未返回可用额度数据');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return { balances, limits };
    },
  };
}
