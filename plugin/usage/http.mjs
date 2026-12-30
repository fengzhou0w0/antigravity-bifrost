/**
 * Shared HTTP + error normalization + secret redaction for API usage providers.
 * Adapted from `@local/subscriptions-core/http`.
 */

import { redactLogLine } from '../ops.mjs';

const ERROR_TEXT_LIMIT = 200;

export class SubscriptionError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {boolean} transient
   * @param {number} [status]
   */
  constructor(code, message, transient, status) {
    super(message);
    this.name = 'SubscriptionError';
    this.code = code;
    this.transient = transient;
    this.status = status;
  }
}

function statusFailure(status) {
  if (status === 401) return new SubscriptionError('unauthorized', 'HTTP 401', false, status);
  if (status === 403) return new SubscriptionError('forbidden', 'HTTP 403', false, status);
  if (status === 404) return new SubscriptionError('notFound', 'HTTP 404', false, status);
  if (status === 408) return new SubscriptionError('timeout', 'HTTP 408', true, status);
  if (status === 429) return new SubscriptionError('rateLimited', 'HTTP 429', true, status);
  if (status >= 500) return new SubscriptionError('upstream', `HTTP ${status}`, true, status);
  return new SubscriptionError('http', `HTTP ${status}`, false, status);
}

function upstreamText(data) {
  if (data === null || typeof data !== 'object') return '';
  const candidate =
    typeof data.message === 'string'
      ? data.message
      : typeof data.msg === 'string'
        ? data.msg
        : typeof data.error === 'string'
          ? data.error
          : data.error !== null && typeof data.error === 'object' && typeof data.error.message === 'string'
            ? data.error.message
            : '';
  return candidate.replace(/\s+/g, ' ').trim().slice(0, ERROR_TEXT_LIMIT);
}

function finishFailure(response, data) {
  const failure = statusFailure(response.status);
  const extra = upstreamText(data);
  if (extra !== '') failure.message = `${failure.message}: ${extra.slice(0, ERROR_TEXT_LIMIT)}`;
  return failure;
}

export function shortMessage(error) {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, ' ').trim().slice(0, ERROR_TEXT_LIMIT);
}

export async function readJson(url, options = {}) {
  const { headers = {}, signal, method = 'GET', fetchImpl = globalThis.fetch } = options;
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      signal,
    });
  } catch (error) {
    if (signal?.aborted === true) {
      if (error?.name === 'TimeoutError') {
        throw new SubscriptionError('timeout', '请求超时', true);
      }
      throw error;
    }
    throw new SubscriptionError('network', shortMessage(error), true);
  }
  let text;
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new SubscriptionError('network', shortMessage(error), true);
  }
  let data;
  try {
    data = text === '' ? null : JSON.parse(text);
  } catch {
    if (!response.ok) throw finishFailure(response, null);
    throw new SubscriptionError('parse', '响应不是有效的 JSON', true, response.status);
  }
  if (!response.ok) throw finishFailure(response, data);
  return data;
}

export function createHttpFacade(timeoutMs, outerSignal, fetchImpl = globalThis.fetch) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = outerSignal === undefined ? timeout : AbortSignal.any([outerSignal, timeout]);
  return {
    json: (url, options = {}) => readJson(url, { ...options, signal, fetchImpl }),
  };
}

export function redact(text, secrets = []) {
  let value = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < 4) continue;
    value = value.split(secret).join('[REDACTED]');
  }
  value = value
    .replace(/\b(cookie\s*[:=]\s*)([^\r\n]+)/gi, '$1[REDACTED]')
    .replace(/\b(serviceToken|userId|cUserId|passToken|mimo_session)\s*=\s*[^;\s&]+/gi, '$1=[REDACTED]');
  return redactLogLine(value);
}
