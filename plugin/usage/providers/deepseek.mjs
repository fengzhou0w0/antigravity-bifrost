/**
 * DeepSeek balance adapter + verified peak/off-peak billing rule.
 * Adapted from `@local/subscription-deepseek`.
 */

export const DEFAULT_ENDPOINT = 'https://api.deepseek.com/user/balance';

export const HOLIDAYS_2026 = [
  '2026-01-01',
  '2026-01-02',
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-02-20',
  '2026-02-23',
  '2026-04-06',
  '2026-05-01',
  '2026-05-04',
  '2026-05-05',
  '2026-06-19',
  '2026-09-25',
  '2026-10-01',
  '2026-10-02',
  '2026-10-05',
  '2026-10-06',
  '2026-10-07',
];

export const DEEPSEEK_BILLING = {
  key: 'peak-offpeak',
  label: 'DeepSeek 峰谷定价',
  kind: 'schedule',
  multiplierMode: 'price',
  timezoneOffsetMinutes: 480,
  schedule: {
    peakWindows: [
      ['09:00', '12:00'],
      ['14:00', '18:00'],
    ],
    weekdaysOnly: true,
    holidays: HOLIDAYS_2026,
    peakLabel: '高峰时段',
    offPeakLabel: '空闲时段（5 折）',
    peakMultiplier: 1,
    offPeakMultiplier: 0.5,
  },
};

function amount(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function createDeepSeekProvider(config = {}) {
  const endpoint = config.endpoint || DEFAULT_ENDPOINT;
  return {
    id: 'deepseek',
    title: 'DeepSeek',
    kind: 'balance',
    order: config.order ?? 10,
    credentialRefs: ['DEEPSEEK_API_KEY'],
    credentialHint: '复用「提供方与密钥」中 DeepSeek 的 API Key',
    async read({ credential, http }) {
      const data = await http.json(endpoint, {
        headers: { Authorization: `Bearer ${credential}` },
      });
      const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : [];
      const balances = [];
      for (const info of infos) {
        if (info === null || typeof info !== 'object') continue;
        const currency = typeof info.currency === 'string' && info.currency !== '' ? info.currency : 'CNY';
        const total = amount(info.total_balance);
        const granted = amount(info.granted_balance);
        const toppedUp = amount(info.topped_up_balance);
        if (total !== undefined) balances.push({ key: `total:${currency}`, label: '总余额', amount: total, unit: currency, kind: 'total' });
        if (granted !== undefined) balances.push({ key: `granted:${currency}`, label: '赠金', amount: granted, unit: currency, kind: 'granted' });
        if (toppedUp !== undefined) balances.push({ key: `toppedUp:${currency}`, label: '充值', amount: toppedUp, unit: currency, kind: 'toppedUp' });
      }
      if (balances.length === 0) {
        const error = new Error('余额接口未返回可用的 balance_infos');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return {
        balances,
        billing: [DEEPSEEK_BILLING],
      };
    },
  };
}
