/**
 * MiniMax CN Coding Plan remains adapter.
 * Adapted from `@local/subscription-minimax`.
 */

export const DEFAULT_ENDPOINT = 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains';

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function intervalLimit({ key, label, window, usedCount, totalCount, remainingPercent, resetsAt }) {
  let usedPercent;
  if (remainingPercent !== undefined) usedPercent = 100 - remainingPercent;
  else if (usedCount !== undefined && totalCount !== undefined && totalCount > 0) usedPercent = (usedCount / totalCount) * 100;
  if (usedPercent === undefined) return undefined;
  const periodMs = num(window.start) !== undefined && num(window.end) !== undefined ? window.end - window.start : undefined;
  const details =
    usedCount !== undefined && totalCount !== undefined && totalCount > 0
      ? [{ label: '已用', used: usedCount, limit: totalCount, unit: 'request' }]
      : undefined;
  return {
    key,
    label,
    usedPercent,
    unit: 'percent',
    ...(periodMs === undefined || periodMs <= 0 ? {} : { periodMs }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(details === undefined ? {} : { details }),
  };
}

export function normalizeMiniMaxRemains(remains) {
  if (!Array.isArray(remains)) return [];
  const multi = remains.length > 1;
  const limits = [];
  for (const entry of remains) {
    if (entry === null || typeof entry !== 'object') continue;
    const model = typeof entry.model_name === 'string' && entry.model_name !== '' ? entry.model_name : 'general';
    const suffix = multi && model !== 'general' ? `:${model}` : '';
    const name = multi && model !== 'general' ? ` (${model})` : '';
    const interval = intervalLimit({
      key: `window.5h${suffix}`,
      label: `5 小时额度${name}`,
      window: { start: num(entry.start_time), end: num(entry.end_time) },
      usedCount: num(entry.current_interval_usage_count),
      totalCount: num(entry.current_interval_total_count),
      remainingPercent: num(entry.current_interval_remaining_percent),
      resetsAt: num(entry.end_time),
    });
    const weekly = intervalLimit({
      key: `window.weekly${suffix}`,
      label: `每周额度${name}`,
      window: { start: num(entry.weekly_start_time), end: num(entry.weekly_end_time) },
      usedCount: num(entry.current_weekly_usage_count),
      totalCount: num(entry.current_weekly_total_count),
      remainingPercent: num(entry.current_weekly_remaining_percent),
      resetsAt: num(entry.weekly_end_time),
    });
    if (interval !== undefined) limits.push(interval);
    if (weekly !== undefined) limits.push(weekly);
  }
  return limits;
}

export function createMiniMaxProvider(config = {}) {
  const endpoint = config.endpoint || DEFAULT_ENDPOINT;
  return {
    id: 'minimax-cn',
    title: 'MiniMax (China)',
    kind: 'limits',
    order: config.order ?? 40,
    credentialRefs: ['MINIMAX_CN_API_KEY'],
    credentialHint: '复用「提供方与密钥」中 MiniMax (China) 的 API Key',
    async read({ credential, http }) {
      const data = await http.json(endpoint, {
        headers: { Authorization: `Bearer ${credential}` },
      });
      const status = data?.base_resp?.status_code;
      if (status !== 0) {
        const error = new Error(
          typeof data?.base_resp?.status_msg === 'string' && data.base_resp.status_msg !== ''
            ? data.base_resp.status_msg
            : 'MiniMax 接口返回错误',
        );
        error.code = 'api';
        error.transient = false;
        throw error;
      }
      const limits = normalizeMiniMaxRemains(data?.model_remains);
      if (limits.length === 0) {
        const error = new Error('remains 响应未包含可用的时间窗口');
        error.code = 'shape';
        error.transient = false;
        throw error;
      }
      return { limits };
    },
  };
}
