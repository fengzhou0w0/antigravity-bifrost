import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadHermesModels } from '../hermes/configLoader';
import { getSubagentRoutingConfig, saveSubagentRoutingConfig } from '../hermes/configWriter';
import { SubagentRoutingBridge, type SubagentRoutingPolicy } from '../proxy/subagentRouting';
import {
  extractNativeSubagentModelGroups,
  extractNativeSubagentModelIds,
  parseNativeSubagentModelId,
  resolveSubagentModelTarget,
} from '../proxy/subagentModels';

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
  it('round-trips per-tier subagent_routing config through hermes_models.yaml and removes it when reset to defaults', () => {
    const dir = makeTempDir();
    expect(getSubagentRoutingConfig(dir)).toEqual({
      tiers: {
        inherit: { model: '', exemptBrowser: true },
        flash_lite: { model: '', exemptBrowser: true },
        flash: { model: '', exemptBrowser: true },
        pro: { model: '', exemptBrowser: true },
      },
    });

    const saved = saveSubagentRoutingConfig(dir, {
      tiers: {
        inherit: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: false },
        flash: { model: 'native:gemini-helium-medium', exemptBrowser: true },
      },
    });
    expect(saved).toEqual({
      tiers: {
        inherit: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: false },
        flash_lite: { model: '', exemptBrowser: true },
        flash: { model: 'native:gemini-helium-medium', exemptBrowser: true },
        pro: { model: '', exemptBrowser: true },
      },
    });

    const snap = loadHermesModels(dir);
    expect(snap.subagentRouting).toEqual(saved);

    const reset = saveSubagentRoutingConfig(dir, {
      tiers: {
        inherit: { model: '', exemptBrowser: true },
        flash_lite: { model: '', exemptBrowser: true },
        flash: { model: '', exemptBrowser: true },
        pro: { model: '', exemptBrowser: true },
      },
    });
    expect(reset.tiers.inherit.model).toBe('');
    expect(fs.readFileSync(path.join(dir, 'hermes_models.yaml'), 'utf8')).not.toContain('subagent_routing');
  });

  it('migrates legacy flat subagent_routing config into per-tier rules', () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      [
        'subagent_routing:',
        '  default_model: models/hermes/custom/glm-5.4@medium',
        '  override_tiers: true',
        '  exempt_browser: false',
        '',
      ].join('\n'),
      'utf8',
    );
    const snap = loadHermesModels(dir);
    expect(snap.subagentRouting).toEqual({
      tiers: {
        inherit: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: false },
        flash_lite: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: false },
        flash: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: false },
        pro: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: false },
      },
    });

    // When legacy override_tiers was false, only inherit is migrated (use a fresh dir to avoid same-mtime cache hit).
    const dirInheritOnly = makeTempDir();
    fs.writeFileSync(
      path.join(dirInheritOnly, 'hermes_models.yaml'),
      [
        'subagent_routing:',
        '  default_model: models/hermes/custom/glm-5.4@medium',
        '  override_tiers: false',
        '  exempt_browser: true',
        '',
      ].join('\n'),
      'utf8',
    );
    const snapInheritOnly = loadHermesModels(dirInheritOnly);
    expect(snapInheritOnly.subagentRouting).toEqual({
      tiers: {
        inherit: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: true },
        flash_lite: { model: '', exemptBrowser: true },
        flash: { model: '', exemptBrowser: true },
        pro: { model: '', exemptBrowser: true },
      },
    });
  });

  it('removes subagent_routing from YAML when all tier models are cleared even if exemptBrowser was false', () => {
    const dir = makeTempDir();
    saveSubagentRoutingConfig(dir, {
      tiers: {
        flash: { model: 'native:gemini-helium-medium', exemptBrowser: false },
      },
    });
    expect(fs.readFileSync(path.join(dir, 'hermes_models.yaml'), 'utf8')).toContain('subagent_routing');

    saveSubagentRoutingConfig(dir, {
      tiers: {
        flash: { model: '', exemptBrowser: false },
      },
    });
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

  it('enforces independent per-tier model and exemptBrowser rules', () => {
    const bridge = new SubagentRoutingBridge();
    const resolveMixed = (selector: string) =>
      resolveSubagentModelTarget(
        [
          {
            name: 'models/hermes/custom/glm-5.4@medium',
            displayName: 'GLM 5.4 (Medium)',
            externalModelName: 'glm-5.4',
            provider: 'custom',
            apiUrl: 'https://example.com/v1',
            enabled: true,
          },
        ] as never[],
        selector,
        new Set(['gemini-helium-medium']),
      );

    const policy: SubagentRoutingPolicy = {
      tiers: {
        inherit: { model: '', exemptBrowser: true },
        flash_lite: { model: 'models/hermes/custom/glm-5.4@medium', exemptBrowser: true },
        flash: { model: 'native:gemini-helium-medium', exemptBrowser: false },
        pro: { model: '', exemptBrowser: true },
      },
    };

    const run = (model: string | undefined, typeName: string) => {
      const p = bridge.prepareRequest(
        {
          labels: { cascade_id: `conv-tier-${model || 'none'}-${typeName}` },
          contents: [{ role: 'user', parts: [{ text: 'go' }] }],
          tools: [{ functionDeclarations: [{ name: 'invoke_subagent', parameters: { type: 'object' } }] }],
        },
        resolveMixed,
      );
      p.context.policy = policy;
      const out = bridge.rewriteResponse(makeSubagentResponse(model, typeName, 'Work'), p.context, resolveMixed);
      return (out.candidates as Array<{ content: { parts: Array<{ functionCall: { args: Record<string, unknown> } }> } }>)[0]
        .content.parts[0].functionCall.args;
    };

    // flash_lite routes research to custom, exempts browser
    expect(String(run('flash_lite', 'research').Prompt)).toContain('[antigravity-subagent-route:');
    const flashLiteBrowser = run('flash_lite', 'browser');
    expect(flashLiteBrowser.Model).toBe('flash_lite');
    expect(String(flashLiteBrowser.Prompt)).not.toContain('[antigravity-subagent-route:');

    // flash routes BOTH research and browser to native:gemini-helium-medium
    const flashBrowser = run('flash', 'browser');
    expect(flashBrowser.Model).toBe('inherit');
    expect(String(flashBrowser.Prompt)).toContain('[antigravity-subagent-route:');
    const child = bridge.prepareRequest(
      {
        labels: { cascade_id: 'conv-child-flash-browser' },
        contents: [{ role: 'user', parts: [{ text: String(flashBrowser.Prompt) }] }],
      },
      resolveMixed,
    );
    expect(child.modelName).toBe('native:gemini-helium-medium');

    // pro and inherit remain native
    const proArgs = run('pro', 'research');
    expect(proArgs.Model).toBe('pro');
    expect(String(proArgs.Prompt)).not.toContain('[antigravity-subagent-route:');
    const inheritArgs = run('inherit', 'research');
    expect(inheritArgs.Model).toBe('inherit');
    expect(String(inheritArgs.Prompt)).not.toContain('[antigravity-subagent-route:');
  });

  it('routes flash subagents to native:<id> official models via resolveSubagentModelTarget', () => {
    const bridge = new SubagentRoutingBridge();
    const resolveWithNative = (selector: string) =>
      resolveSubagentModelTarget([], selector, new Set(['gemini-helium-medium']));

    const parentPrepared = bridge.prepareRequest(
      {
        labels: { cascade_id: 'conv-parent-native' },
        contents: [{ role: 'user', parts: [{ text: 'spawn a child' }] }],
        tools: [{ functionDeclarations: [{ name: 'invoke_subagent', parameters: { type: 'object' } }] }],
      },
      resolveWithNative,
    );
    parentPrepared.context.policy = {
      defaultModel: 'native:gemini-helium-medium',
      overrideTiers: true,
      exemptBrowser: true,
    };

    const rewritten = bridge.rewriteResponse(
      makeSubagentResponse('flash', 'research', 'Check files'),
      parentPrepared.context,
      resolveWithNative,
    );
    const callArgs = (
      (rewritten.candidates as Array<{ content: { parts: Array<{ functionCall: { args: Record<string, unknown> } }> } }>)[0]
        .content.parts[0].functionCall.args
    );
    expect(callArgs.Model).toBe('inherit');
    expect(String(callArgs.Prompt)).toContain('[antigravity-subagent-route:');

    const childPrepared = bridge.prepareRequest(
      {
        labels: { cascade_id: 'conv-child-native' },
        contents: [{ role: 'user', parts: [{ text: String(callArgs.Prompt) }] }],
      },
      resolveWithNative,
    );
    expect(childPrepared.modelName).toBe('native:gemini-helium-medium');
    expect(childPrepared.body.contents?.[0]?.parts?.[0]?.text).not.toContain('[antigravity-subagent-route:');

    // Stale official ID missing from allowedNativeIds falls back cleanly to native tier.
    const stalePrepared = bridge.prepareRequest(
      {
        labels: { cascade_id: 'conv-parent-stale-native' },
        contents: [{ role: 'user', parts: [{ text: 'spawn a child' }] }],
        tools: [{ functionDeclarations: [{ name: 'invoke_subagent', parameters: { type: 'object' } }] }],
      },
      resolveWithNative,
    );
    stalePrepared.context.policy = {
      defaultModel: 'native:removed-model-id',
      overrideTiers: true,
      exemptBrowser: true,
    };
    const staleRewritten = bridge.rewriteResponse(
      makeSubagentResponse('flash', 'research', 'Check files'),
      stalePrepared.context,
      resolveWithNative,
    );
    const staleArgs = (
      (staleRewritten.candidates as Array<{ content: { parts: Array<{ functionCall: { args: Record<string, unknown> } }> } }>)[0]
        .content.parts[0].functionCall.args
    );
    expect(staleArgs.Model).toBe('flash');
    expect(String(staleArgs.Prompt)).not.toContain('[antigravity-subagent-route:');
  });
});

describe('official subagent model helpers', () => {
  it('validates native:<id> selectors, preserves exact custom names, and checks allowedNativeIds', () => {
    expect(parseNativeSubagentModelId('native:gemini-helium-medium')).toBe('gemini-helium-medium');
    expect(parseNativeSubagentModelId('native:bad model/id')).toBeUndefined();
    expect(parseNativeSubagentModelId('native:')).toBeUndefined();
    expect(parseNativeSubagentModelId('gemini-helium-medium')).toBeUndefined();

    const customModels = [
      {
        name: 'models/hermes/custom/glm-5.4@medium',
        displayName: 'GLM 5.4 (Medium)',
        externalModelName: 'glm-5.4',
        provider: 'custom',
        apiUrl: 'https://example.com/v1',
        enabled: true,
      },
      {
        name: 'native:my-custom',
        displayName: 'Custom Native Prefix',
        externalModelName: 'my-custom',
        provider: 'custom',
        apiUrl: 'https://example.com/v1',
        enabled: true,
      },
    ];
    expect(resolveSubagentModelTarget(customModels as never[], 'native:gemini-helium-high')).toBe(
      'native:gemini-helium-high',
    );
    expect(
      resolveSubagentModelTarget(customModels as never[], 'native:gemini-helium-high', new Set(['gemini-helium-low'])),
    ).toBeUndefined();
    expect(
      resolveSubagentModelTarget(customModels as never[], 'native:gemini-helium-high', new Set(['gemini-helium-high'])),
    ).toBe('native:gemini-helium-high');
    expect(resolveSubagentModelTarget(customModels as never[], 'native:my-custom')).toBe('native:my-custom');
    expect(resolveSubagentModelTarget(customModels as never[], 'models/hermes/custom/glm-5.4@medium')).toBe(
      'models/hermes/custom/glm-5.4@medium',
    );
    expect(resolveSubagentModelTarget(customModels as never[], 'native:invalid/id')).toBeUndefined();
  });

  it('extracts native catalog IDs from availableModels and nested catalog shapes', () => {
    expect([...extractNativeSubagentModelIds({ availableModels: { 'gemini-helium-medium': {} } })]).toEqual([
      'gemini-helium-medium',
    ]);
    expect([...extractNativeSubagentModelIds({ catalog: { models: { 'gemini-4-neon-low': {} } } })]).toEqual([
      'gemini-4-neon-low',
    ]);
  });

  it('extracts, filters, deduplicates (-tiered), and sorts official model families', () => {
    const groups = extractNativeSubagentModelGroups({
      models: {
        'gemini-helium-tiered-high': { displayName: 'Gemini Helium (High)', recommended: true },
        'gemini-helium-high': { displayName: 'Gemini Helium (High)', recommended: true },
        'gemini-helium-low': { displayName: 'Gemini Helium (Low)', recommended: true },
        'gemini-helium-xhigh': { displayName: 'Gemini Helium (XHigh)', recommended: true },
        'gemini-helium-medium': { displayName: 'Gemini Helium (Medium)', recommended: true },
        'gemini-3-flash': { displayName: 'Gemini 3 Flash', recommended: false },
        'gemini-2.5-flash': { displayName: 'Gemini 3.5 Flash Lite', recommended: true },
        'gemini-3.5-flash-lite': { displayName: 'Gemini 3.5 Flash Lite', recommended: true },
        'gemini-3.1-flash-image': { displayName: 'Gemini 3.1 Flash Image', recommended: false },
        'gemini-nano-banana-3': { displayName: 'Nano Banana 3', recommended: false },
        'gemini-pro-orchestrator': { displayName: 'Orchestrator (Carbon)', recommended: true },
        'gemini-flash-worker-agy': { displayName: 'Gemini Helium (Orchestrator)', recommended: false },
        'tab_flash_lite_preview': { displayName: 'Tab Preview', recommended: false },
        'empty-display': { displayName: '', recommended: true },
      },
    });

    expect(groups.map((g) => g.familyLabel)).toEqual([
      'Gemini 3.5 Flash Lite',
      'Gemini Helium',
      'Gemini 3 Flash',
    ]);
    const helium = groups.find((g) => g.familyLabel === 'Gemini Helium')!;
    expect(helium.levels.map((l) => l.value)).toEqual([
      'native:gemini-helium-low',
      'native:gemini-helium-medium',
      'native:gemini-helium-high',
      'native:gemini-helium-xhigh',
    ]);
    expect(helium.levels.map((l) => l.levelLabel)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
  });
});
