import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CustomModel } from '../proxy';
import { catalogModelSlug, localModelSlug } from '../proxy/modelCatalog';
import {
  formatSubagentRouteLabel,
  readSubagentRouteLabels,
  recordPersistedSubagentRoute,
  resolveConfiguredSubagentModel,
} from '../proxy/subagentModels';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const model = (name: string, enabled = true): CustomModel => ({
  name,
  enabled,
  displayName: 'Same visible label',
  description: '',
  provider: 'openai',
  apiUrl: 'http://127.0.0.1:1/v1',
  apiKey: '',
  externalModelName: 'shared-upstream',
});

describe('configured subagent model selection', () => {
  it('keeps effort variants distinct despite identical display and external names', () => {
    const models = [model('models/medium'), model('models/high')];
    for (const entry of models) {
      expect(resolveConfiguredSubagentModel(models, entry.name)).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, localModelSlug(entry))).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, `models/${catalogModelSlug(entry, models)}`)).toBe(entry);
    }
    expect(resolveConfiguredSubagentModel(models, 'Same visible label')).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, 'custom-shared-upstream')).toBeUndefined();
  });

  it('does not let a looser name match make a unique catalog alias ambiguous', () => {
    const qwen = { ...model('models/qwen'), displayName: 'Qwen coder', externalModelName: 'qwen3-coder' };
    const local = { ...model('models/local'), displayName: 'Local', externalModelName: 'coder' };
    const models = [qwen, local];
    expect(resolveConfiguredSubagentModel(models, 'custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'models/custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'coder')).toBe(local);
  });

  it('falls back to display or upstream names, then to the last path segment', () => {
    const omni = {
      ...model('models/custom/openrouter/omni-intelligent'),
      displayName: 'Omni',
      externalModelName: 'openrouter/omni-intelligent',
    };
    const other = { ...model('models/other'), displayName: 'Other', externalModelName: 'other-model' };
    const models = [omni, other];
    expect(resolveConfiguredSubagentModel(models, 'Omni')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'openrouter/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'models/custom/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'intelligent')).toBeUndefined();
  });

  it('rejects disabled entries and gives exact saved names priority over another entry alias', () => {
    const first = model('models/first');
    const disabled = model(`models/${localModelSlug(first)}`, false);
    const models = [first, disabled];
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, localModelSlug(disabled))).toBeUndefined();
    disabled.enabled = true;
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBe(disabled);
  });
});

describe('subagent route labels and persistence', () => {
  it('formats compact short labels for official, custom, provider-prefixed, and very long model names', () => {
    const customModels = [
      { name: 'models/hermes/u-1/glm-5.4@medium', displayName: 'GLM 5.4 (Medium)' },
      { name: 'models/hermes/u-1/mimo@high', displayName: 'Xiaomi MiMo · mimo-v2.6-pro (High)' },
      { name: 'models/hermes/u-1/long@xhigh', displayName: 'Super Long Relay Model Name (XHigh)' },
    ];
    const catalog = { models: { 'gemini-helium-medium': { displayName: 'Gemini Helium (Medium)' } } };

    expect(formatSubagentRouteLabel('native:gemini-helium-medium', customModels, catalog)).toEqual({
      displayName: 'Gemini Helium (Medium)',
      shortLabel: 'Helium·M',
    });
    expect(formatSubagentRouteLabel('native:gemini-helium-xhigh', customModels, {})).toEqual({
      displayName: 'Gemini Helium (XHigh)',
      shortLabel: 'Helium·XH',
    });
    expect(formatSubagentRouteLabel('models/hermes/u-1/glm-5.4@medium', customModels, catalog)).toEqual({
      displayName: 'GLM 5.4 (Medium)',
      shortLabel: 'GLM 5.4·M',
    });
    expect(formatSubagentRouteLabel('models/hermes/u-1/mimo@high', customModels, catalog)).toEqual({
      displayName: 'Xiaomi MiMo · mimo-v2.6-pro (High)',
      shortLabel: 'mimo-v2.6-pro·H',
    });
    const longLabel = formatSubagentRouteLabel('models/hermes/u-1/long@xhigh', customModels, catalog);
    expect(longLabel.shortLabel.endsWith('…·XH')).toBe(true);
    expect(longLabel.shortLabel.length).toBeLessThanOrEqual(20);
  });

  it('persists bounded route labels and prefers live bindings when reading', () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'agy-route-labels-'));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, 'last_native_catalog.json'),
      JSON.stringify({ models: { 'gemini-helium-medium': { displayName: 'Gemini Helium (Medium)' } } }),
      'utf8',
    );
    recordPersistedSubagentRoute(
      dir,
      { conversationId: 'old-1', modelName: 'models/hermes/u-1/glm-5.4@medium', selector: 'pro', updatedAt: 10 },
      2,
    );
    recordPersistedSubagentRoute(
      dir,
      { conversationId: 'keep-2', modelName: 'native:gemini-helium-medium', selector: 'inherit', updatedAt: 20 },
      2,
    );
    recordPersistedSubagentRoute(
      dir,
      { conversationId: 'keep-3', modelName: 'models/hermes/u-1/glm-5.4@medium', selector: 'pro', updatedAt: 30 },
      2,
    );

    const labels = readSubagentRouteLabels(
      dir,
      [{ conversationId: 'keep-2', modelName: 'models/hermes/u-1/glm-5.4@medium', selector: 'pro', updatedAt: 99 }],
      [{ name: 'models/hermes/u-1/glm-5.4@medium', displayName: 'GLM 5.4 (Medium)' }],
    );
    expect(labels['old-1']).toBeUndefined();
    expect(labels['keep-2']).toMatchObject({ shortLabel: 'GLM 5.4·M', displayName: 'GLM 5.4 (Medium)', updatedAt: 99 });
    expect(labels['keep-3']).toMatchObject({ shortLabel: 'GLM 5.4·M', selector: 'pro', updatedAt: 30 });
  });
});
