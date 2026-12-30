/**
 * Assembles the default API usage tracker with all built-in providers.
 */

import { createUsageCore, saveUsageCredential, USAGE_CREDENTIAL_WHITELIST } from './core.mjs';
import { createDeepSeekProvider } from './providers/deepseek.mjs';
import { createOpenCodeGoProvider } from './providers/opencode-go.mjs';
import { createZhipuProvider } from './providers/zhipu.mjs';
import { createMiniMaxProvider } from './providers/minimax.mjs';
import { createMiMoProvider } from './providers/mimo.mjs';
import { createOpenRouterProvider } from './providers/openrouter.mjs';
import { createKimiProvider } from './providers/kimi.mjs';

export { USAGE_CREDENTIAL_WHITELIST, saveUsageCredential };

export function createUsageTracker(dataDir, options = {}) {
  const core = createUsageCore({ dataDir, ...options });
  core.registerProvider(createDeepSeekProvider());
  core.registerProvider(createOpenCodeGoProvider());
  core.registerProvider(createZhipuProvider());
  core.registerProvider(createMiniMaxProvider());
  core.registerProvider(createMiMoProvider());
  core.registerProvider(createOpenRouterProvider());
  core.registerProvider(createKimiProvider());
  return core;
}
