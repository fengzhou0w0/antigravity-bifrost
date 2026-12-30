/**
 * Pure billing evaluator: reduces weekly peak/off-peak schedules and dated
 * campaigns into the current tier (key, label, multiplier, endsAt).
 * Adapted from `@local/subscriptions-core/billing`.
 */

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1_440;
const SEARCH_MINUTES = 8 * DAY_MINUTES;

export const BILLING_KEYS = new Set([
  'key',
  'label',
  'kind',
  'multiplierMode',
  'timezoneOffsetMinutes',
  'schedule',
  'validFrom',
  'validUntil',
  'campaignWindow',
  'standardLabel',
]);

const SCHEDULE_KEYS = new Set([
  'peakWindows',
  'weekdaysOnly',
  'holidays',
  'peakLabel',
  'offPeakLabel',
  'peakMultiplier',
  'offPeakMultiplier',
]);

const CAMPAIGN_KEYS = new Set(['start', 'end', 'multiplier', 'label']);

function rejectUnknown(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) throw new Error(`${where}: unknown key "${key}"`);
  }
}

export function parseClock(text, where = 'clock') {
  if (typeof text !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(text)) {
    throw new Error(`${where}: expected a HH:MM clock, got ${JSON.stringify(text)}`);
  }
  const [hour, minute] = text.split(':').map(Number);
  return hour * 60 + minute;
}

export function parseInstant(value, where = 'instant') {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`${where}: expected an epoch-ms number or an ISO timestamp`);
}

export function validateBilling(definition, where = 'billing') {
  if (definition === null || typeof definition !== 'object') {
    throw new Error(`${where}: expected an object`);
  }
  rejectUnknown(definition, BILLING_KEYS, where);
  if (typeof definition.key !== 'string' || definition.key === '') {
    throw new Error(`${where}: "key" must be a non-empty string`);
  }
  if (typeof definition.label !== 'string' || definition.label === '') {
    throw new Error(`${where}: "label" must be a non-empty string`);
  }
  if (definition.kind !== 'schedule' && definition.kind !== 'campaign') {
    throw new Error(`${where}: "kind" must be "schedule" or "campaign"`);
  }
  const mode = definition.multiplierMode ?? 'price';
  if (mode !== 'price' && mode !== 'quota') {
    throw new Error(`${where}: "multiplierMode" must be "price" or "quota"`);
  }
  const offset = definition.timezoneOffsetMinutes ?? 480;
  if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) {
    throw new Error(`${where}: "timezoneOffsetMinutes" must be an integer offset in minutes`);
  }
  if (definition.kind === 'schedule') {
    const schedule = definition.schedule;
    if (schedule === null || typeof schedule !== 'object') {
      throw new Error(`${where}: schedule kind needs a "schedule" object`);
    }
    rejectUnknown(schedule, SCHEDULE_KEYS, `${where}.schedule`);
    if (!Array.isArray(schedule.peakWindows) || schedule.peakWindows.length === 0) {
      throw new Error(`${where}.schedule: "peakWindows" must be a non-empty array`);
    }
    for (const window of schedule.peakWindows) {
      if (!Array.isArray(window) || window.length !== 2) {
        throw new Error(`${where}.schedule: each peak window is [start, end]`);
      }
      const start = typeof window[0] === 'string' ? parseClock(window[0], `${where}.schedule`) : window[0];
      const end = typeof window[1] === 'string' ? parseClock(window[1], `${where}.schedule`) : window[1];
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > DAY_MINUTES || start >= end) {
        throw new Error(`${where}.schedule: peak window ${JSON.stringify(window)} must be an increasing [start, end) pair`);
      }
    }
    if (schedule.holidays !== undefined) {
      if (!Array.isArray(schedule.holidays)) {
        throw new Error(`${where}.schedule: "holidays" must be an array of YYYY-MM-DD`);
      }
      for (const day of schedule.holidays) {
        if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
          throw new Error(`${where}.schedule: invalid holiday ${JSON.stringify(day)}`);
        }
      }
    }
  } else {
    if (definition.validFrom === undefined && definition.validUntil === undefined) {
      throw new Error(`${where}: campaign needs validFrom and/or validUntil`);
    }
    if (definition.validFrom !== undefined) parseInstant(definition.validFrom, `${where}.validFrom`);
    if (definition.validUntil !== undefined) parseInstant(definition.validUntil, `${where}.validUntil`);
    const window = definition.campaignWindow;
    if (window !== undefined) {
      if (window === null || typeof window !== 'object') {
        throw new Error(`${where}.campaignWindow: expected an object`);
      }
      rejectUnknown(window, CAMPAIGN_KEYS, `${where}.campaignWindow`);
      const start = parseClock(window.start, `${where}.campaignWindow.start`);
      const end = parseClock(window.end, `${where}.campaignWindow.end`);
      if (start === end) {
        throw new Error(`${where}.campaignWindow: "start" and "end" must differ`);
      }
      if (typeof window.multiplier !== 'number' || !Number.isFinite(window.multiplier) || window.multiplier < 0) {
        throw new Error(`${where}.campaignWindow: "multiplier" must be a non-negative number`);
      }
    }
  }
  return definition;
}

function localParts(instantMs, offsetMinutes) {
  const shifted = new Date(instantMs + offsetMinutes * MINUTE_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const weekday = shifted.getUTCDay();
  const minuteOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  return {
    year,
    month,
    day,
    weekday,
    minuteOfDay,
    date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    dayStartMs: Date.UTC(year, month - 1, day) - offsetMinutes * MINUTE_MS,
  };
}

function peakWindows(schedule) {
  return schedule.peakWindows.map(([start, end]) => [
    typeof start === 'string' ? parseClock(start, 'peakWindows') : start,
    typeof end === 'string' ? parseClock(end, 'peakWindows') : end,
  ]);
}

function offDay(parts, schedule) {
  if (schedule.weekdaysOnly !== false && (parts.weekday === 0 || parts.weekday === 6)) return true;
  const holidays = schedule.holidays ?? [];
  return holidays.includes(parts.date);
}

function scheduleState(definition, now) {
  const offset = definition.timezoneOffsetMinutes ?? 480;
  const schedule = definition.schedule;
  const parts = localParts(now, offset);
  const windows = peakWindows(schedule);
  const inPeak =
    !offDay(parts, schedule) &&
    windows.some(([start, end]) => parts.minuteOfDay >= start && parts.minuteOfDay < end);
  return inPeak
    ? {
        key: 'peak',
        label: schedule.peakLabel ?? 'Peak hours',
        multiplier: schedule.peakMultiplier ?? 1,
      }
    : {
        key: 'offPeak',
        label: schedule.offPeakLabel ?? 'Off-peak hours',
        multiplier: schedule.offPeakMultiplier ?? 0.5,
      };
}

function nextScheduleChange(definition, now) {
  const currentKey = scheduleState(definition, now).key;
  let cursor = Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  for (let step = 0; step < SEARCH_MINUTES; step += 1, cursor += MINUTE_MS) {
    if (scheduleState(definition, cursor).key !== currentKey) return cursor;
  }
  return null;
}

function campaignState(definition, now) {
  const offset = definition.timezoneOffsetMinutes ?? 480;
  const from = definition.validFrom === undefined ? -Infinity : parseInstant(definition.validFrom, 'validFrom');
  const until = definition.validUntil === undefined ? Infinity : parseInstant(definition.validUntil, 'validUntil');
  if (now < from || now > until) return null;
  const window = definition.campaignWindow;
  if (window === undefined) {
    return {
      current: {
        key: 'campaign',
        label: definition.label,
        multiplier: 1,
        ...(Number.isFinite(until) ? { endsAt: until } : {}),
      },
      nextChangeAt: Number.isFinite(until) ? until : null,
    };
  }
  const start = parseClock(window.start, 'campaignWindow.start');
  const end = parseClock(window.end, 'campaignWindow.end');
  const parts = localParts(now, offset);
  const minute = parts.minuteOfDay;
  const inside = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  if (inside) {
    let endMs = parts.dayStartMs + end * MINUTE_MS;
    if (start > end && minute >= start) endMs += DAY_MINUTES * MINUTE_MS;
    const endsAt = Math.min(endMs, until);
    return {
      current: { key: 'campaign', label: window.label ?? definition.label, multiplier: window.multiplier, endsAt },
      nextChangeAt: endsAt,
    };
  }
  let startMs = parts.dayStartMs + start * MINUTE_MS;
  if (start <= minute) startMs += DAY_MINUTES * MINUTE_MS;
  if (startMs > until) return null;
  return {
    current: {
      key: 'standard',
      label: definition.standardLabel ?? 'Standard pricing',
      multiplier: 1,
      endsAt: startMs,
    },
    nextChangeAt: startMs,
  };
}

export function evaluateBilling(definition, now) {
  if (definition.kind === 'schedule') {
    const current = scheduleState(definition, now);
    const endsAt = nextScheduleChange(definition, now);
    return {
      key: definition.key,
      label: definition.label,
      multiplierMode: definition.multiplierMode ?? 'price',
      current: { ...current, ...(endsAt === null ? {} : { endsAt }) },
    };
  }
  const result = campaignState(definition, now);
  if (result === null) return null;
  return {
    key: definition.key,
    label: definition.label,
    multiplierMode: definition.multiplierMode ?? 'price',
    current: result.current,
  };
}

export function evaluateBillingList(definitions, now) {
  const entries = [];
  for (const definition of definitions ?? []) {
    try {
      const entry = evaluateBilling(validateBilling(definition), now);
      if (entry !== null) entries.push(entry);
    } catch {
      // Drop invalid billing definitions rather than failing the provider.
    }
  }
  return entries;
}
