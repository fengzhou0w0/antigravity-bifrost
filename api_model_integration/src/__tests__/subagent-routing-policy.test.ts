import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadHermesModels } from '../hermes/configLoader';
import { getSubagentRoutingConfig, saveSubagentRoutingConfig } from '../hermes/configWriter';
import { SubagentRoutingBridge, type SubagentRoutingPolicy } from '../proxy/subagentRouting';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'agy-subagent-policy-'));
  tempDirs.push(dir);
  return dir;
}

function makeSubagentResponse(
  model: string | undefined,
  typeName = 'research',
  prompt = 'Inspect the repository',
) {
  const args: Record<string, unknown> = { Prompt: prompt, Role: 'Test', TypeName: typeName };
  if (model !== undefined) args.Model = model;
  return {
    candidates: [
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_1',
                name: 'invoke_subagent',
                args,
              },
            },
          ],
        },
      },
    ],
  };
}

describe('subagent_routing YAML config', () => {
  it('round-trips subagent_routing config through hermes_models.yaml and removes it when reset to defaults', () => {
    const dir = makeTempDir();
    expect(getSubagentRoutingConfig(dir)).toEqual({
      defaultModel: '',
      overrideTiers: true,
      exemptBrowser: true,
    });

    const saved = saveSubagentRoutingConfig(dir, {
      defaultModel: 'models/hermes/custom/glm-5.4@medium',
      overrideTiers: true,
      exemptBrowser: false,
    });
    expect(saved).toEqual({
      defaultModel: 'models/hermes/custom/glm-5.4@medium',
      overrideTiers: true,
      exemptBrowser: false,
    });

    const snap = loadHermesModels(dir);
    expect(snap.subagentRouting).toEqual(saved);

    const reset = saveSubagentRoutingConfig(dir, {
      defaultModel: '',
      overrideTiers: true,
      exemptBrowser: true,
    });
    expect(reset.defaultModel).toBe('');
    expect(fs.readFileSync(path.join(dir, 'hermes_models.yaml'), 'utf8')).not.toContain('subagent_routing');
  });
});

describe('SubagentRoutingBridge policy enforcement', () => {
  const models = new Map<string, string>([
    ['models/hermes/custom/glm-5.4@medium', 'models/hermes/custom/glm-5.4@medium'],
    ['models/hermes/custom/deepseek@high', 'models/hermes/custom/deepseek@high'],
  ]);
  const resolve = (selector: string) => models.get(selector);

  function runRewrite(
    subagentModel: string | undefined,
    typeName: string,
    policy?: SubagentRoutingPolicy,
    parentModelName?: string,
  ) {
    const bridge = new SubagentRoutingBridge();
    const prepared = bridge.prepareRequest(
      {
        labels: { cascade_id: 'conv-policy-1' },
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        tools: [{ functionDeclarations: [{ name: 'invoke_subagent', parameters: { type: 'object' } }] }],
      },
      resolve,
    );
    if (policy) prepared.context.policy = policy;
    if (parentModelName) prepared.context.modelName = parentModelName;
    const rewritten = bridge.rewriteResponse(makeSubagentResponse(subagentModel, typeName), prepared.context, resolve);
    const callArgs = (
      (rewritten.candidates as Array<{ content: { parts: Array<{ functionCall: { args: Record<string, unknown> } }> } }>)[0]
        .content.parts[0].functionCall.args
    );
    return callArgs;
  }

  it('reroutes inherit and omitted Model to configured policy defaultModel on official parents', () => {
    const policy: SubagentRoutingPolicy = {
      defaultModel: 'models/hermes/custom/glm-5.4@medium',
      overrideTiers: true,
      exemptBrowser: true,
    };
    const r1 = runRewrite('inherit', 'research', policy);
    expect(r1.Model).toBe('inherit');
    expect(String(r1.Prompt)).toContain('[antigravity-subagent-route:');

    const r2 = runRewrite(undefined, 'self', policy);
    expect(String(r2.Prompt)).toContain('[antigravity-subagent-route:');
  });

  it('respects overrideTiers for flash / flash_lite / pro', () => {
    for (const tier of ['flash', 'flash_lite', 'pro']) {
      const overridden = runRewrite(tier, 'research', {
        defaultModel: 'models/hermes/custom/glm-5.4@medium',
        overrideTiers: true,
        exemptBrowser: true,
      });
      expect(String(overridden.Prompt)).toContain('[antigravity-subagent-route:');

      const keptNative = runRewrite(tier, 'research', {
        defaultModel: 'models/hermes/custom/glm-5.4@medium',
        overrideTiers: false,
        exemptBrowser: true,
      });
      expect(keptNative.Model).toBe(tier);
      expect(String(keptNative.Prompt)).not.toContain('[antigravity-subagent-route:');
    }
  });

  it('exempts browser subagents when exemptBrowser is true and overrides them when false', () => {
    const exempted = runRewrite('flash', 'browser', {
      defaultModel: 'models/hermes/custom/glm-5.4@medium',
      overrideTiers: true,
      exemptBrowser: true,
    });
    expect(exempted.Model).toBe('flash');
    expect(String(exempted.Prompt)).not.toContain('[antigravity-subagent-route:');

    const forced = runRewrite('flash', 'browser', {
      defaultModel: 'models/hermes/custom/glm-5.4@medium',
      overrideTiers: true,
      exemptBrowser: false,
    });
    expect(String(forced.Prompt)).toContain('[antigravity-subagent-route:');
  });

  it('falls back gracefully to native behavior when policy defaultModel is disabled or missing', () => {
    const fallback = runRewrite('flash', 'research', {
      defaultModel: 'models/hermes/custom/deleted-model',
      overrideTiers: true,
      exemptBrowser: true,
    });
    expect(fallback.Model).toBe('flash');
    expect(String(fallback.Prompt)).not.toContain('[antigravity-subagent-route:');
  });

  it('preserves explicit custom model selectors even when policy defaultModel is set', () => {
    const explicit = runRewrite('models/hermes/custom/deepseek@high', 'research', {
      defaultModel: 'models/hermes/custom/glm-5.4@medium',
      overrideTiers: true,
      exemptBrowser: true,
    });
    expect(String(explicit.Prompt)).toContain('[antigravity-subagent-route:');
  });
});
