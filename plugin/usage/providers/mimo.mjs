/**
 * Xiaomi MiMo Token Plan adapter (uses console session Cookie).
 * Adapted from `@local/subscription-mimo`.
 */

export const DEFAULT_BASE_URL = 'https://platform.xiaomimimo.com';

const POOL_LABELS = {
  plan_total_token: '计划总额度',
  compensation_total_token: '补偿总额度',
  month_total_token: '月度总额度',
  token: 'Token 池',
};

function amount(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function extractMiMoPool(item) {
  if (item === null || typeof item !== 'object') return undefined;
  for (const key of ['plan_total_token', 'month_total_token', 'token', 'pool']) {
    const nested = item[key];
    const pool = nested !== null && typeof nested === 'object' ? nested : undefined;
    if (pool !== undefined) {
      const used = amount(pool.used ?? pool.used_token ?? pool.usage);
      const limit = amount(pool.limit ?? pool.total ?? pool.total_token);
      const percent = amount(pool.percent ?? pool.used_percent);
      if (used !== undefined || limit !== undefined || percent !== undefined) return { used, limit, percent };
    }
  }
  const used = amount(item.used ?? item.used_token ?? item.usage);
  const limit = amount(item.limit ?? item.total ?? item.total_token);
  const percent = amount(item.percent ?? item.used_percent);
  if (used !== undefined || limit !== undefined || percent !== undefined) return { used, limit, percent };
  return undefined;
}

function poolLimit(key, label, pool, resetsAt) {
  if (pool === undefined) return undefined;
  let usedPercent;
  if (pool.used !== undefined && pool.limit !== undefined && pool.limit > 0) {
    usedPercent = (pool.used / pool.limit) * 100;
  } else if (pool.percent !== undefined) {
    usedPercent = pool.percent > 0 && pool.percent < 1 ? pool.percent * 100 : pool.percent;
  }
  if (usedPercent === undefined) return undefined;
  usedPercent = Math.max(0, Math.min(100, usedPercent));
  return {
    key,
    label,
    usedPercent,
    used: pool.used,
    limit: pool.limit,
    unit: 'credit',
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
}

function poolLabel(item, fallback) {
  const name = typeof item?.name === 'string' && item.name !== '' ? item.name : '';
  return POOL_LABELS[name] ?? (name || fallback);
}

export function normalizeMiMoUsage(data, resetsAt) {
  const limits = [];
  const pools = Array.isArray(data?.usage?.items) ? data.usage.items : [];
  pools.forEach((item, index) => {
    const pool = extractMiMoPool(item);
    const label = poolLabel(item, typeof item?.planCode === 'string' && item.planCode !== '' ? item.planCode : 'Token Plan');
    const suffix = typeof item?.name === 'string' && item.name !== '' ? item.name : String(index);
    const limit = poolLimit(`plan.${suffix}`, label, pool, resetsAt);
    if (limit !== undefined) limits.push(limit);
  });
  const months = Array.isArray(data?.monthUsage?.items) ? data.monthUsage.items : [];
  months.forEach((item, index) => {
    const pool = extractMiMoPool(item);
    const label = poolLabel(item, typeof item?.planCode === 'string' && item.planCode !== '' ? item.planCode : '月度总额度');
    const suffix = typeof item?.name === 'string' && item.name !== '' ? item.name : String(index);
    const limit = poolLimit(`month.${suffix}`, label, pool, resetsAt);
    if (limit !== undefined) limits.push(limit);
  });
  return limits;
}

export function createMiMoProvider(config = {}) {
  const base = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  return {
    id: 'mimo',
    title: '小米 MiMo',
    kind: 'both',
    order: config.order ?? 50,
    credentialRefs: ['XIAOMI_MIMO_CONSOLE_COOKIE'],
    credentialHint: '需要控制台 Cookie（约 24 小时有效），不支持推理 API Key',
    async read({ credential, http }) {
      const headers = { Cookie: credential };
      const readOptional = async (endpointPath) => {
        try {
          return await http.json(`${base}${endpointPath}`, { headers });
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          return undefined;
        }
      };
      let usage;
      try {
        usage = await http.json(`${base}/api/v1/tokenPlan/usage`, { headers });
      } catch (error) {
        if (error?.code === 'unauthorized' || error?.code === 'forbidden') {
          error.code = 'sessionExpired';
          error.message = '控制台 Cookie 已过期或无效（约 24 小时有效），请重新获取';
        }
        throw error;
      }
      const detail = await readOptional('/api/v1/tokenPlan/detail');
      const balance = await readOptional('/api/v1/balance');
      const planCode =
        typeof detail?.data?.planCode === 'string' && detail.data.planCode !== '' ? detail.data.planCode : undefined;
      const currentPeriodEnd = amount(detail?.data?.currentPeriodEnd);
      const subscriptions =
        planCode === undefined
          ? []
          : [
              {
                key: 'plan',
                type: planCode,
                ...(currentPeriodEnd === undefined ? {} : { expiresAt: currentPeriodEnd }),
                ...(detail?.data?.expired === true ? { status: 'expired' } : {}),
              },
            ];
      const limits = normalizeMiMoUsage(usage?.data, currentPeriodEnd);
      const balances = [];
      const balanceAmount = amount(balance?.data?.balance ?? balance?.data?.amount ?? balance?.balance);
      if (balanceAmount !== undefined) {
        balances.push({ key: 'total:CNY', label: '总余额', amount: balanceAmount, unit: 'CNY', kind: 'total' });
      }
      if (subscriptions.length === 0 && limits.length === 0 && balances.length === 0) {
        const error = new Error('Token Plan 响应未包含可用数据');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return { subscriptions, balances, limits };
    },
  };
}
