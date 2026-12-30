import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

const preload = ts.transpileModule(readFileSync(resolve('src/customPreload.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

const openWindows: JSDOM[] = [];
afterEach(() => {
  for (const dom of openWindows.splice(0)) {
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    dom.window.close();
  }
});

const settle = () => new Promise<void>((done) => setTimeout(done, 25));

async function mountSubagentDom(
  html: string,
  url: string,
  routes: Record<string, { modelName: string; displayName: string; shortLabel: string; selector?: string; updatedAt: number }>,
) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${html}</body></html>`, {
    url,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  openWindows.push(dom);
  await new Promise<void>((done) => dom.window.addEventListener('DOMContentLoaded', () => done(), { once: true }));
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'hermes:get-subagent-routes') {
      return { success: true, routes };
    }
    return { success: true };
  });
  const context = dom.getInternalVMContext();
  Object.assign(context, {
    exports: {},
    require: (id: string) => {
      if (id !== 'electron') throw new Error(`Sandbox dependency: ${id}`);
      return { ipcRenderer: { invoke } };
    },
    Response,
    Request,
  });
  Object.assign(dom.window, {
    fetch: vi.fn(async () => new Response(JSON.stringify({ models: {} }), { headers: { 'content-type': 'application/json' } })),
  });
  runInContext(preload, context);
  dom.window.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  await settle();
  return { dom, invoke };
}

describe('subagent badge and composer chip overrides', () => {
  it('overrides routed overview badge and preserves token usage suffix, leaving unrouted badges untouched', async () => {
    const routedId = 'e16658e9-c5dc-47e7-aace-f789264999f5';
    const nativeId = '11111111-2222-3333-4444-555555555555';
    const { dom, invoke } = await mountSubagentDom(
      `
        <button type="button" data-testid="agy-subagent-badge" data-subagent-id="${routedId}" data-pt-tip="Gemini Helium (XHigh) (16.9k / 512.0k)">
          <span><svg></svg><span>3.3%</span></span>
          <span class="model-label">Helium</span>
        </button>
        <button type="button" data-testid="agy-subagent-badge" data-subagent-id="${nativeId}" data-pt-tip="Gemini 3 Flash (2.0k / 512.0k)">
          <span><svg></svg><span>0.4%</span></span>
          <span class="model-label">Flash</span>
        </button>
      `,
      'http://127.0.0.1:60114/c/d47de792-4b68-4bac-82fa-c01edd17b73a',
      {
        [routedId]: {
          modelName: 'native:gemini-helium-medium',
          displayName: 'Gemini Helium (Medium)',
          shortLabel: 'Helium·M',
          selector: 'inherit',
          updatedAt: 100,
        },
      },
    );
    expect(invoke).toHaveBeenCalledWith('hermes:get-subagent-routes');
    const routedBtn = dom.window.document.querySelector<HTMLElement>(`[data-subagent-id="${routedId}"]`)!;
    expect(routedBtn.querySelector('.model-label')?.textContent).toBe('Helium·M');
    expect(routedBtn.getAttribute('data-pt-tip')).toBe('Gemini Helium (Medium) [实际路由] (16.9k / 512.0k)');
    expect(routedBtn.getAttribute('data-bifrost-routed')).toBe('native:gemini-helium-medium');

    const nativeBtn = dom.window.document.querySelector<HTMLElement>(`[data-subagent-id="${nativeId}"]`)!;
    expect(nativeBtn.querySelector('.model-label')?.textContent).toBe('Flash');
    expect(nativeBtn.getAttribute('data-pt-tip')).toBe('Gemini 3 Flash (2.0k / 512.0k)');

    // Simulate agy-powertools refreshing token usage and overwriting the label.
    routedBtn.querySelector('.model-label')!.textContent = 'Helium';
    routedBtn.setAttribute('data-pt-tip', 'Gemini Helium (XHigh) (21.0k / 512.0k)');
    await new Promise<void>((done) => setTimeout(done, 220));
    expect(routedBtn.querySelector('.model-label')?.textContent).toBe('Helium·M');
    expect(routedBtn.getAttribute('data-pt-tip')).toBe('Gemini Helium (Medium) [实际路由] (21.0k / 512.0k)');
  });

  it('overrides the subagent bottom chatbox model chip using the /c/<id> URL', async () => {
    const childId = 'e16658e9-c5dc-47e7-aace-f789264999f5';
    const { dom } = await mountSubagentDom(
      `
        <span data-testid="agy-subagent-model-chip" data-pt-tip="Gemini Helium (XHigh)">Helium</span>
      `,
      `http://127.0.0.1:60114/c/${childId}?project=abc`,
      {
        [childId]: {
          modelName: 'models/hermes/u-1/glm-5.4@medium',
          displayName: 'GLM 5.4 (Medium)',
          shortLabel: 'GLM 5.4·M',
          selector: 'pro',
          updatedAt: 200,
        },
      },
    );
    const chip = dom.window.document.querySelector<HTMLElement>('[data-testid="agy-subagent-model-chip"]')!;
    expect(chip.textContent).toBe('GLM 5.4·M');
    expect(chip.getAttribute('data-pt-tip')).toBe('GLM 5.4 (Medium) [实际路由]');
    expect(chip.getAttribute('data-bifrost-routed')).toBe('models/hermes/u-1/glm-5.4@medium');
  });
});
