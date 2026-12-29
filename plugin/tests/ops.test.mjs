import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { redactLogLine, scheduleDetachedPatchOp } from '../ops.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('plugin/ops', () => {
  it('redacts bearer tokens, sk- keys, and auth headers from logs', () => {
    const line =
      'Authorization: Bearer abc.def.ghi api_key=secret123 sk-1234567890abcdef x-api-key: tok999';
    const redacted = redactLogLine(line);
    assert.ok(!redacted.includes('abc.def.ghi'));
    assert.ok(!redacted.includes('secret123'));
    assert.ok(!redacted.includes('sk-1234567890abcdef'));
    assert.ok(!redacted.includes('tok999'));
    assert.ok(redacted.includes('[REDACTED]'));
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
});

describe('plugin/mcp-server', () => {
  it('imports cleanly and creates MCP server instance', async () => {
    const mod = await import('../mcp-server.mjs');
    const server = mod.createBifrostMcpServer();
    assert.ok(server);
  });
});
