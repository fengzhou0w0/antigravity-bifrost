import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readJson, redact } from '../usage/http.mjs';
import { evaluateBilling, parseClock, validateBilling } from '../usage/billing.mjs';
import { createUsageCore, saveUsageCredential } from '../usage/core.mjs';
import { createDeepSeekProvider, DEEPSEEK_BILLING } from '../usage/providers/deepseek.mjs';
import { createZhipuProvider, CN_ENDPOINT, GLOBAL_ENDPOINT, normalizeZhipuLimits, resolveZhipuEndpoint } from '../usage/providers/zhipu.mjs';
import { createMiniMaxProvider, normalizeMiniMaxRemains } from '../usage/providers/minimax.mjs';
import { createMiMoProvider, normalizeMiMoUsage } from '../usage/providers/mimo.mjs';
import { createOpenCodeGoProvider } from '../usage/providers/opencode-go.mjs';
import { createOpenRouterProvider } from '../usage/providers/openrouter.mjs';
import { createKimiProvider, CN_ENDPOINT as KIMI_CN, GLOBAL_ENDPOINT as KIMI_GLOBAL, resolveKimiEndpoint } from '../usage/providers/kimi.mjs';

function mockFetch(handler) {
  return async (url, init) => {
    const res = await handler(url, init);
    const body = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? null);
    return {
      ok: (res.status ?? 200) >= 200 && (res.status ?? 200) < 300,
      status: res.status ?? 200,
      text: async () => body,
    };
  };
}

describe('plugin/usage/http', () => {
  it('redacts known secrets and cookie headers/tokens', () => {
    const secret = 'sk-super-secret-value-123456';
    const raw = `fail ${secret} Cookie: serviceToken=abc123; userId=9988`;
    const cleaned = redact(raw, [secret]);
    assert.ok(!cleaned.includes(secret));
    assert.ok(!cleaned.includes('abc123'));
    assert.ok(!cleaned.includes('9988'));
    assert.ok(cleaned.includes('[REDACTED]'));
  });

  it('maps HTTP statuses cleanly in readJson', async () => {
    await assert.rejects(
      () => readJson('https://example.com/a', { fetchImpl: mockFetch(() => ({ status: 401, body: { msg: 'bad key' } })) }),
      (err) => err.code === 'unauthorized' && err.transient === false && err.status === 401,
    );
    await assert.rejects(
      () => readJson('https://example.com/b', { fetchImpl: mockFetch(() => ({ status: 503, body: { message: 'down' } })) }),
      (err) => err.code === 'upstream' && err.transient === true && err.status === 503,
    );
    await assert.rejects(
      () => readJson('https://example.com/c', { fetchImpl: mockFetch(() => ({ status: 200, body: 'not-json' })) }),
      (err) => err.code === 'parse' && err.transient === true,
    );
  });
});

describe('plugin/usage/billing', () => {
  it('rejects invalid clocks like 24:30 and equal campaign window bounds', () => {
    assert.throws(() => parseClock('24:30'), /HH:MM/);
    assert.equal(parseClock('24:00'), 1440);
    assert.throws(
      () =>
        validateBilling({
          key: 'c',
          label: 'camp',
          kind: 'campaign',
          validFrom: '2026-01-01T00:00:00Z',
          validUntil: '2026-12-31T00:00:00Z',
          campaignWindow: { start: '09:00', end: '09:00', multiplier: 0.5 },
        }),
      /must differ/,
    );
  });

  it('evaluates DeepSeek peak/off-peak/weekend/holiday windows in UTC+8', () => {
    // 2026-12-30 Wednesday 10:00 UTC+8 = 02:00 UTC -> peak
    const peak = evaluateBilling(DEEPSEEK_BILLING, Date.parse('2026-12-30T02:00:00Z'));
    assert.equal(peak.current.key, 'peak');
    assert.equal(peak.current.multiplier, 1);

    // 2026-12-30 Wednesday 13:00 UTC+8 = 05:00 UTC -> lunch off-peak
    const lunch = evaluateBilling(DEEPSEEK_BILLING, Date.parse('2026-12-30T05:00:00Z'));
    assert.equal(lunch.current.key, 'offPeak');
    assert.equal(lunch.current.multiplier, 0.5);

    // 2026-10-01 Thursday (statutory holiday) 10:00 UTC+8 -> off-peak
    const holiday = evaluateBilling(DEEPSEEK_BILLING, Date.parse('2026-10-01T02:00:00Z'));
    assert.equal(holiday.current.key, 'offPeak');

    // 2026-12-26 Saturday 10:00 UTC+8 -> off-peak
    const weekend = evaluateBilling(DEEPSEEK_BILLING, Date.parse('2026-12-26T02:00:00Z'));
    assert.equal(weekend.current.key, 'offPeak');
  });
});

describe('plugin/usage/core', () => {
  it('redacts long secrets (>200 chars) BEFORE truncating error messages', async () => {
    const longCookie = `serviceToken=${'a'.repeat(240)}; userId=secret_user_1`;
    const core = createUsageCore({
      loadEnv: () => ({ TEST_COOKIE: longCookie }),
      processEnv: {},
    });
    core.registerProvider({
      id: 'long-secret',
      title: 'Long Secret',
      credentialRefs: ['TEST_COOKIE'],
      async read({ credential }) {
        throw new Error(`upstream echoed ${credential}`);
      },
    });
    const snap = await core.snapshot();
    const p = snap.providers[0];
    assert.equal(p.status, 'error');
    assert.ok(!p.error.message.includes('aaaa'));
    assert.ok(p.error.message.includes('[REDACTED]'));
  });

  it('invalidates cache when credential changes and serves stale on transient error with same credential', async () => {
    let time = 1_000_000;
    let currentKey = 'key-v1';
    let calls = 0;
    let failTransient = false;
    const core = createUsageCore({
      ttlMs: 60_000,
      staleWindowMs: 600_000,
      now: () => time,
      loadEnv: () => ({ DEEPSEEK_API_KEY: currentKey }),
      processEnv: {},
    });
    core.registerProvider({
      id: 'mock',
      title: 'Mock',
      credentialRefs: ['DEEPSEEK_API_KEY'],
      async read({ credential }) {
        calls += 1;
        if (failTransient) {
          const e = new Error('network hiccup');
          e.code = 'network';
          e.transient = true;
          throw e;
        }
        return { balances: [{ key: 'total:CNY', label: '总余额', amount: credential === 'key-v1' ? 10 : 99, unit: 'CNY', kind: 'total' }] };
      },
    });

    const s1 = await core.snapshot();
    assert.equal(s1.providers[0].balances[0].amount, 10);
    assert.equal(calls, 1);

    // Same credential within TTL hits cache
    time += 10_000;
    const s2 = await core.snapshot();
    assert.equal(s2.providers[0].balances[0].amount, 10);
    assert.equal(calls, 1);

    // Transient failure after TTL returns stale snapshot
    time += 60_000;
    failTransient = true;
    const s3 = await core.snapshot();
    assert.equal(s3.providers[0].status, 'ok');
    assert.equal(s3.providers[0].stale, true);
    assert.equal(s3.providers[0].balances[0].amount, 10);

    // Credential change bypasses stale/TTL cache
    failTransient = false;
    currentKey = 'key-v2';
    const s4 = await core.snapshot();
    assert.equal(s4.providers[0].stale, undefined);
    assert.equal(s4.providers[0].balances[0].amount, 99);
  });

  it('saveUsageCredential enforces whitelist and preserves unrelated .env lines and CRLF', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bifrost-usage-env-'));
    try {
      const envPath = path.join(tmp, '.env');
      fs.writeFileSync(envPath, '# keep comment\r\nDEEPSEEK_API_KEY=sk-keep\r\nXIAOMI_MIMO_CONSOLE_COOKIE=old\r\n', 'utf8');
      assert.throws(() => saveUsageCredential(tmp, 'DEEPSEEK_API_KEY', { value: 'evil' }), /不允许/);
      assert.throws(() => saveUsageCredential(tmp, 'OPENCODE_GO_API_KEY', { value: 'evil' }), /不允许/);

      saveUsageCredential(tmp, 'XIAOMI_MIMO_CONSOLE_COOKIE', { value: 'new-cookie-val' });
      const content1 = fs.readFileSync(envPath, 'utf8');
      assert.ok(content1.includes('# keep comment\r\n'));
      assert.ok(content1.includes('DEEPSEEK_API_KEY=sk-keep\r\n'));
      assert.ok(content1.includes('XIAOMI_MIMO_CONSOLE_COOKIE=new-cookie-val\r\n'));
      assert.ok(!content1.includes('old'));

      saveUsageCredential(tmp, 'XIAOMI_MIMO_CONSOLE_COOKIE', { clear: true });
      const content2 = fs.readFileSync(envPath, 'utf8');
      assert.ok(content2.includes('DEEPSEEK_API_KEY=sk-keep'));
      assert.ok(!content2.includes('XIAOMI_MIMO_CONSOLE_COOKIE='));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('plugin/usage/providers', () => {
  it('DeepSeek parses balances and attaches billing', async () => {
    const p = createDeepSeekProvider();
    const res = await p.read({
      credential: 'sk-test',
      http: { json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: '12.50', granted_balance: '2.50', topped_up_balance: '10.00' }] }) },
    });
    assert.equal(res.balances.length, 3);
    assert.equal(res.balances[0].amount, 12.5);
    assert.equal(res.billing.length, 1);
  });

  it('Zhipu selects endpoint properly and parses TOKENS_LIMIT + TIME_LIMIT', () => {
    assert.equal(resolveZhipuEndpoint({ env: (k) => (k === 'GLM_BASE_URL' ? 'https://open.bigmodel.cn/api/paas/v4' : ''), credentialRef: 'GLM_API_KEY' }), CN_ENDPOINT);
    assert.equal(resolveZhipuEndpoint({ env: () => '', credentialRef: 'ZAI_API_KEY' }), GLOBAL_ENDPOINT);
    const limits = normalizeZhipuLimits([
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 25, nextResetTime: 1000 },
      { type: 'TIME_LIMIT', percentage: 40, currentValue: 40, usage: 100, usageDetails: [{ modelCode: 'search', usage: 12 }] },
    ]);
    assert.equal(limits.length, 2);
    assert.equal(limits[0].key, 'window.5h');
    assert.equal(limits[1].key, 'tool.monthly');
    assert.equal(limits[1].details[0].label, 'search');
  });

  it('MiniMax parses 5h and weekly windows', () => {
    const limits = normalizeMiniMaxRemains([
      {
        model_name: 'general',
        start_time: 1000,
        end_time: 19_000_000,
        current_interval_remaining_percent: 80,
        current_interval_usage_count: 20,
        current_interval_total_count: 100,
        current_weekly_remaining_percent: 60,
      },
    ]);
    assert.equal(limits.length, 2);
    assert.equal(limits[0].usedPercent, 20);
    assert.equal(limits[1].usedPercent, 40);
  });

  it('MiMo keeps unique keys for multiple pools and does not amplify percent===1 to 100%', () => {
    const limits = normalizeMiMoUsage({
      usage: {
        items: [
          { name: 'plan_total_token', percent: 1 },
          { name: 'compensation_total_token', percent: 0.5 },
        ],
      },
    });
    assert.equal(limits.length, 2);
    assert.notEqual(limits[0].key, limits[1].key);
    assert.equal(limits[0].usedPercent, 1);
    assert.equal(limits[1].usedPercent, 50);
  });

  it('MiMo maps 401 to sessionExpired', async () => {
    const p = createMiMoProvider();
    await assert.rejects(
      () =>
        p.read({
          credential: 'bad-cookie',
          http: {
            json: async () => {
              const e = new Error('HTTP 401');
              e.code = 'unauthorized';
              throw e;
            },
          },
        }),
      (err) => err.code === 'sessionExpired',
    );
  });

  it('OpenCode Go parses rolling/weekly/monthly windows', async () => {
    const p = createOpenCodeGoProvider();
    const res = await p.read({
      credential: 'go-key',
      http: { json: async () => ({ usage: { rolling: { percent: 12, resetsAt: '2026-12-30T10:00:00Z' }, weekly: { percent: 34 } } }) },
    });
    assert.equal(res.limits.length, 2);
    assert.equal(res.limits[0].key, 'window.rolling');
  });

  it('OpenRouter ignores null limits and prefers unauthorized/forbidden when both endpoints fail', async () => {
    const p = createOpenRouterProvider();
    const res = await p.read({
      credential: 'or-key',
      http: {
        json: async (url) => {
          if (url.includes('/credits')) throw new Error('credits down');
          return { data: { limit: null, limit_remaining: null, usage: 0 } };
        },
      },
    }).catch((err) => err);
    assert.equal(res.code, 'shape');

    await assert.rejects(
      () =>
        p.read({
          credential: 'bad-or-key',
          http: {
            json: async (url) => {
              if (url.includes('/auth/key')) {
                const e = new Error('HTTP 401');
                e.code = 'unauthorized';
                throw e;
              }
              const e = new Error('HTTP 500');
              e.code = 'upstream';
              throw e;
            },
          },
        }),
      (err) => err.code === 'unauthorized',
    );
  });

  it('Kimi does not mix CN base URL with global key', () => {
    assert.equal(
      resolveKimiEndpoint({
        credentialRef: 'KIMI_API_KEY',
        env: (k) => (k === 'KIMI_CN_BASE_URL' ? 'https://api.moonshot.cn/v1' : ''),
      }),
      KIMI_GLOBAL,
    );
    assert.equal(
      resolveKimiEndpoint({
        credentialRef: 'KIMI_CN_API_KEY',
        env: () => '',
      }),
      KIMI_CN,
    );
  });
});
