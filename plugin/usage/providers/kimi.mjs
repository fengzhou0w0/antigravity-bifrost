/**
 * Kimi / Moonshot balance adapter.
 * Reuses `KIMI_CN_API_KEY`, `KIMI_API_KEY`, or `KIMI_CODING_API_KEY`.
 */

export const CN_ENDPOINT = 'https://api.moonshot.cn/v1/users/me/balance';
export const GLOBAL_ENDPOINT = 'https://api.moonshot.ai/v1/users/me/balance';

function amount(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function resolveKimiEndpoint({ env, credentialRef, explicitEndpoint }) {
  if (explicitEndpoint) return explicitEndpoint;
  if (credentialRef === 'KIMI_CN_API_KEY') return CN_ENDPOINT;
  const globalBase = (env?.('KIMI_BASE_URL') || '').toLowerCase();
  if (globalBase.includes('moonshot.cn')) return CN_ENDPOINT;
  return GLOBAL_ENDPOINT;
}

export function createKimiProvider(config = {}) {
  return {
    id: 'kimi',
    title: 'Kimi / Moonshot',
    kind: 'balance',
    order: config.order ?? 70,
    credentialRefs: ['KIMI_CN_API_KEY', 'KIMI_API_KEY', 'KIMI_CODING_API_KEY'],
    credentialHint: '复用「提供方与密钥」中 Kimi / Moonshot 的 API Key',
    async read({ credential, credentialRef, http, env }) {
      const endpoint = resolveKimiEndpoint({ env, credentialRef, explicitEndpoint: config.endpoint });
      const unit = endpoint.includes('moonshot.cn') ? 'CNY' : 'USD';
      const data = await http.json(endpoint, {
        headers: { Authorization: `Bearer ${credential}` },
      });
      const payload = data?.data;
      const available = amount(payload?.available_balance);
      const voucher = amount(payload?.voucher_balance);
      const cash = amount(payload?.cash_balance);
      const balances = [];
      if (available !== undefined) balances.push({ key: `total:${unit}`, label: '可用余额', amount: available, unit, kind: 'total' });
      if (voucher !== undefined) balances.push({ key: `granted:${unit}`, label: '代金券', amount: voucher, unit, kind: 'granted' });
      if (cash !== undefined) balances.push({ key: `toppedUp:${unit}`, label: '现金余额', amount: cash, unit, kind: 'toppedUp' });
      if (balances.length === 0) {
        const error = new Error('Kimi 余额接口未返回可用字段');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return { balances };
    },
  };
}
