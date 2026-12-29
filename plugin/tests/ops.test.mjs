import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPosixHelperScript, redactLogLine, runDoctor, scheduleDetachedPatchOp } from '../ops.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('plugin/ops', () => {
  it('redacts bearer tokens, sk- keys, AIza keys, query keys, and auth headers from logs', () => {
    const line =
      'Authorization: Bearer abc.def.ghi api_key=secret123 sk-1234567890abcdef AIzaSyD1234567890abcdef12345678 ?key=qsecret99 x-api-key: tok999';
    const redacted = redactLogLine(line);
    assert.ok(!redacted.includes('abc.def.ghi'));
    assert.ok(!redacted.includes('secret123'));
    assert.ok(!redacted.includes('sk-1234567890abcdef'));
    assert.ok(!redacted.includes('AIzaSyD1234567890abcdef12345678'));
    assert.ok(!redacted.includes('qsecret99'));
    assert.ok(!redacted.includes('tok999'));
    assert.ok(redacted.includes('[REDACTED]'));
  });

  it('runDoctor returns structured checks from doctor.mjs', async () => {
    const res = await runDoctor(REPO_ROOT);
    assert.ok(Array.isArray(res.checks));
    assert.ok(res.checks.length > 0);
    assert.equal(typeof res.ok, 'boolean');
  });

  it('refuses detached patch operations without explicit confirmation', async () => {
    const res = await scheduleDetachedPatchOp(REPO_ROOT, 'deploy', { confirm: false });
    assert.equal(res.started, false);
    assert.match(res.error || '', /confirm/);
  });

  it('refuses restore when no backup exists', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bifrost-ops-test-'));
    try {
      const res = await scheduleDetachedPatchOp(REPO_ROOT, 'restore', { confirm: true, dataDir: tmp });
      assert.equal(res.started, false);
      assert.equal(res.step, 'backup');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('builds safe POSIX detached helper scripts for macOS and Linux', () => {
    const mac = buildPosixHelperScript({
      platform: 'darwin',
      mode: 'deploy',
      integrationDir: "/tmp/o'reilly/api_model_integration",
      exePath: '/Applications/Antigravity.app',
      logPath: '/tmp/last-op.log',
      resultPath: '/tmp/last-op.json',
      nodePath: '/usr/local/bin/node',
    });
    assert.ok(mac.includes(`'/tmp/o'\\''reilly/api_model_integration'`));
    assert.ok(mac.includes('tell application "Antigravity" to quit'));
    assert.ok(mac.includes('open -a "$EXE_PATH"'));
    assert.ok(!mac.includes('scripts/deploy.mjs --restore'));

    const linux = buildPosixHelperScript({
      platform: 'linux',
      mode: 'restore',
      integrationDir: '/opt/bifrost/api_model_integration',
      exePath: '/opt/Antigravity/antigravity',
      logPath: '/tmp/last-op.log',
      resultPath: '/tmp/last-op.json',
      nodePath: '/usr/bin/node',
    });
    assert.ok(linux.includes('pkill -TERM -xi "antigravity"'));
    assert.ok(linux.includes('scripts/deploy.mjs --restore'));
    assert.ok(linux.includes('env -u ELECTRON_RUN_AS_NODE nohup "$EXE_PATH"'));
    assert.ok(mac.includes('env -u ELECTRON_RUN_AS_NODE open -a "$EXE_PATH"'));
  });
});

describe('plugin/mcp-server', () => {
  it('imports cleanly, computes read-only slotUsage with NATIVE_MODEL_CAPACITY, and creates MCP server', async () => {
    const mod = await import('../mcp-server.mjs');
    const server = mod.createBifrostMcpServer();
    assert.ok(server);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bifrost-slot-test-'));
    try {
      fs.writeFileSync(
        path.join(tmp, 'custom_model_identities.json'),
        JSON.stringify({ assignments: { a: 0, b: 1 }, reserved: [2] }),
        'utf8',
      );
      const usage = mod.readSlotUsage({ NATIVE_MODEL_CAPACITY: 1651 }, 2, tmp);
      assert.deepEqual(usage, { used: 3, capacity: 1651, remaining: 1648, activeVariants: 2 });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('responds to JSON-RPC initialize over stdio when launched directly', async () => {
    const serverPath = path.resolve(__dirname, '..', 'mcp-server.mjs');
    const req = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      },
    });
    const stdout = await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [serverPath], { timeout: 8000 }, (err, out) => {
        if (err && !out) reject(err);
        else resolve(String(out || ''));
      });
      child.stdin.write(`${req}\n`);
      child.stdin.end();
    });
    assert.match(stdout, /"serverInfo":\{"name":"antigravity-bifrost"/);
  });

  it('built panel.html enforces [hidden] display:none so confirm bar stays hidden by default', () => {
    const htmlPath = path.resolve(__dirname, '..', 'ui', 'dist', 'panel.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
    assert.ok(html.includes('bf-confirm" class="bf-confirm" hidden'));
  });

  it('handles stdio JSON-RPC tools/call for dashboard, logs, doctor, and status', async () => {
    const serverPath = path.resolve(__dirname, '..', 'mcp-server.mjs');
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bifrost_status', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bifrost_get_dashboard', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bifrost_get_logs', arguments: { maxLines: 20 } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'bifrost_run_doctor', arguments: {} } },
    ];
    const stdout = await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [serverPath], { timeout: 15000 }, (err, out) => {
        if (err && !out) reject(err);
        else resolve(String(out || ''));
      });
      child.stdin.write(`${messages.map((m) => JSON.stringify(m)).join('\n')}\n`);
      child.stdin.end();
    });
    const parsed = stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const byId = new Map(parsed.map((item) => [item.id, item]));
    assert.ok(byId.get(2)?.result?.structuredContent?.patchStatus);
    assert.ok(Array.isArray(byId.get(3)?.result?.structuredContent?.providers));
    assert.ok(Array.isArray(byId.get(4)?.result?.structuredContent?.lines));
    assert.ok(Array.isArray(byId.get(5)?.result?.structuredContent?.checks));
  });
});
