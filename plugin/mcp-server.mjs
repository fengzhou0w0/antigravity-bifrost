import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { triggerLiveModelRefresh } from './live-refresh.mjs';
import {
  checkGitUpdate,
  getPatchStatus,
  openConfigFolder,
  readRecentProxyLogs,
  resolveDataDir,
  runDoctor,
  scheduleDetachedPatchOp,
} from './ops.mjs';
import {
  createUsageTracker,
  saveUsageCredential,
  USAGE_CREDENTIAL_WHITELIST,
} from './usage/index.mjs';
import { getEnvValue, loadDotEnvMap } from './usage/core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(REPO_ROOT, 'api_model_integration', 'dist');
const PANEL_HTML_PATH = process.env.BIFROST_PANEL_HTML || path.join(__dirname, 'ui', 'dist', 'panel.html');
const APP_URI = 'ui://bifrost/panel.html';
const DATA_DIR = resolveDataDir();

const require = createRequire(import.meta.url);

function loadDistModules() {
  const configLoader = require(path.join(DIST_DIR, 'hermes', 'configLoader.js'));
  const configWriter = require(path.join(DIST_DIR, 'hermes', 'configWriter.js'));
  const modelDiscovery = require(path.join(DIST_DIR, 'hermes', 'modelDiscovery.js'));
  const providerRegistry = require(path.join(DIST_DIR, 'hermes', 'providerRegistry.js'));
  const subagentModels = require(path.join(DIST_DIR, 'proxy', 'subagentModels.js'));
  const modelIdentity = require(path.join(DIST_DIR, 'modelIdentity.js'));
  return { configLoader, configWriter, modelDiscovery, providerRegistry, subagentModels, modelIdentity };
}

export function readSlotUsage(modelIdentity, activeVariants, dataDir = DATA_DIR) {
  const capacity = modelIdentity?.NATIVE_MODEL_CAPACITY || 1651;
  let used = 0;
  try {
    const filename = path.join(dataDir, 'custom_model_identities.json');
    if (fs.existsSync(filename)) {
      const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
      const set = new Set();
      for (const idx of Object.values(parsed?.assignments || {})) {
        if (Number.isInteger(idx)) set.add(idx);
      }
      for (const idx of parsed?.reserved || []) {
        if (Number.isInteger(idx)) set.add(idx);
      }
      used = set.size;
    }
  } catch {
    used = activeVariants;
  }
  return {
    used,
    capacity,
    remaining: Math.max(0, capacity - used),
    activeVariants,
  };
}

export async function buildDashboardSnapshot() {
  const { configLoader, configWriter, subagentModels, modelIdentity } = loadDistModules();
  const snapshot = configLoader.loadHermesModels(DATA_DIR);
  const providers = configWriter.listProviderStates(DATA_DIR);
  const subagentRouting = configWriter.getSubagentRoutingConfig(DATA_DIR);
  const nativeSubagentModels = subagentModels.readNativeSubagentModelGroups(DATA_DIR);
  const patchStatus = await getPatchStatus(REPO_ROOT, DATA_DIR);
  const logs = readRecentProxyLogs(60);
  const dotEnv = loadDotEnvMap(DATA_DIR);
  const usageCredentialStates = {};
  for (const key of USAGE_CREDENTIAL_WHITELIST) {
    usageCredentialStates[key] = Boolean(getEnvValue(key, dotEnv));
  }

  return {
    version: '2.43.1',
    dataDirectory: snapshot.dataDirectory,
    yamlPath: snapshot.yamlPath,
    yamlExists: snapshot.yamlExists,
    envExists: snapshot.envExists,
    warnings: snapshot.warnings || [],
    models: snapshot.redactedModels || [],
    slotUsage: readSlotUsage(modelIdentity, (snapshot.redactedModels || []).length),
    providers,
    subagentRouting,
    nativeSubagentModels,
    patchStatus,
    logs,
    usageCredentialStates,
  };
}

function jsonToolResult(summaryText, structuredContent, isError = false) {
  return {
    isError,
    content: [{ type: 'text', text: summaryText }],
    structuredContent,
  };
}

function loadPanelHtml() {
  if (fs.existsSync(PANEL_HTML_PATH)) {
    return fs.readFileSync(PANEL_HTML_PATH, 'utf8');
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AGY Bifrost</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;color:#eee;background:#18181b;">
<h2>AGY Bifrost</h2><p>面板尚未构建，请运行 <code>npm run build:ui</code>。</p></body></html>`;
}

const APP_ONLY = { ui: { visibility: ['app'] } };
const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'AGY Bifrost', hideFloatingComposer: true },
      { type: 'global', title: 'AGY Bifrost' },
    ],
  },
};

function formatUsageSummary(snapshot) {
  const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : [];
  if (providers.length === 0) return '暂无已注册的用量提供方。';
  const lines = [];
  for (const p of providers) {
    if (p.status === 'unconfigured') continue;
    if (p.status === 'error') {
      lines.push(`- ${p.title}：读取失败（${p.error?.message || p.error?.code || 'unknown'}）`);
      continue;
    }
    const parts = [];
    if (Array.isArray(p.balances) && p.balances.length > 0) {
      const total = p.balances.find((b) => b.kind === 'total') || p.balances[0];
      if (Number.isFinite(total?.amount)) {
        parts.push(`${total.label} ${total.amount.toFixed(2)} ${total.unit}`);
      }
    }
    if (Array.isArray(p.limits) && p.limits.length > 0) {
      for (const lim of p.limits) {
        if (Number.isFinite(lim?.remainingPercent)) {
          parts.push(`${lim.label} 剩 ${lim.remainingPercent.toFixed(0)}%`);
        }
      }
    }
    if (Array.isArray(p.billing) && p.billing.length > 0) {
      const b = p.billing[0].current;
      if (b?.label) parts.push(b.label);
    }
    if (p.stale) parts.push('缓存');
    lines.push(`- ${p.title}：${parts.join(' · ') || '已连接'}`);
  }
  return lines.length > 0 ? lines.join('\n') : '当前未配置任何可用用量查询凭据。';
}

export function createBifrostMcpServer() {
  const usageTracker = createUsageTracker(DATA_DIR);
  const server = new McpServer(
    { name: 'antigravity-bifrost', version: '2.43.1' },
    { capabilities: { resources: {}, tools: {} } },
  );

  server.resource(
    'bifrost-panel',
    APP_URI,
    { mimeType: 'text/html;profile=mcp-app', _meta: { ui: { prefersBorder: false } } },
    async () => ({
      contents: [{ uri: APP_URI, mimeType: 'text/html;profile=mcp-app', text: loadPanelHtml() }],
    }),
  );

  // ── Model-visible tools ────────────────────────────────────────────────────

  server.registerTool(
    'open_bifrost_panel',
    {
      title: 'AGY Bifrost',
      description: '打开 AGY Bifrost 控制面板（模型管理、提供方与密钥、子代理四档路由、API 用量与余额、体检、更新与一键重启部署）。',
      inputSchema: {},
      _meta: PANE_META,
    },
    async () => {
      const snapshot = await buildDashboardSnapshot();
      const activeTiers = Object.entries(snapshot.subagentRouting?.tiers || {})
        .filter(([, rule]) => Boolean(rule?.model))
        .map(([k]) => k);
      return jsonToolResult(
        `AGY Bifrost 面板已就绪：已启用 ${snapshot.models.length} 个自定义模型变体，${activeTiers.length} 个子代理档位接管（${activeTiers.join(', ') || '无'}），代理状态：${snapshot.patchStatus.proxyHealthy ? '正常' : '未响应'}。`,
        snapshot,
      );
    },
  );

  server.registerTool(
    'bifrost_status',
    {
      title: '查看 AGY Bifrost 状态',
      description: '返回补丁预检状态、代理健康度、已启用模型数量与子代理四档路由摘要。',
      inputSchema: {},
    },
    async () => {
      const snapshot = await buildDashboardSnapshot();
      const summary = {
        patchStatus: snapshot.patchStatus,
        enabledModelCount: snapshot.models.length,
        providerCount: snapshot.providers.filter((p) => p.hasApiKey || p.isCustom).length,
        subagentRouting: snapshot.subagentRouting,
        warnings: snapshot.warnings,
      };
      return jsonToolResult(
        [
          `补丁预检：${summary.patchStatus.preflightOk ? '通过' : '未通过'}`,
          `本地代理 (50999)：${summary.patchStatus.proxyHealthy ? '在线' : '离线'}`,
          `已启用模型变体：${summary.enabledModelCount}`,
          `原始备份：${summary.patchStatus.hasBackup ? '存在' : '无'}`,
        ].join(' | '),
        summary,
      );
    },
  );

  server.registerTool(
    'bifrost_doctor',
    {
      title: 'AGY Bifrost 环境体检',
      description: '运行只读健康检查（构建产物、模型配置、本地代理、传输栈与安装目录状态）。',
      inputSchema: {},
    },
    async () => {
      const res = await runDoctor(REPO_ROOT);
      return jsonToolResult(res.output || (res.ok ? '体检通过' : '体检发现异常'), res, !res.ok);
    },
  );

  server.registerTool(
    'bifrost_usage',
    {
      title: '查看 API 用量与余额',
      description: '只读查询已配置 API 提供方（DeepSeek、智谱 GLM/Z.AI、MiniMax CN、小米 MiMo、OpenCode Go、OpenRouter、Kimi）的剩余额度、账户余额与当前峰谷/活动倍率。',
      inputSchema: {
        force: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const snapshot = await usageTracker.snapshot({ force: args.force === true });
        return jsonToolResult(formatUsageSummary(snapshot), snapshot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return jsonToolResult(`查询失败：${msg}`, { error: msg }, true);
      }
    },
  );

  // ── App-only tools (called exclusively by the side-pane UI) ────────────────

  server.registerTool(
    'bifrost_get_usage',
    {
      title: 'Load usage snapshot',
      description: 'Load API usage, quotas, balances and billing tiers.',
      inputSchema: {
        force: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const snapshot = await usageTracker.snapshot({ force: args.force === true });
        return jsonToolResult('ok', snapshot);
      } catch (err) {
        return jsonToolResult(
          err instanceof Error ? err.message : String(err),
          { error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.registerTool(
    'bifrost_save_usage_credential',
    {
      title: 'Save usage credential',
      description: 'Save or clear a whitelisted standalone usage credential in .env.',
      inputSchema: {
        key: z.enum([...USAGE_CREDENTIAL_WHITELIST]),
        value: z.string().optional(),
        clear: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const result = saveUsageCredential(DATA_DIR, args.key, {
          value: args.value || '',
          clear: args.clear === true,
        });
        usageTracker.invalidate();
        const snapshot = await usageTracker.snapshot({ force: true });
        return jsonToolResult(result.configured ? `已保存 ${args.key}` : `已清除 ${args.key}`, {
          ...result,
          snapshot,
        });
      } catch (err) {
        return jsonToolResult(
          err instanceof Error ? err.message : String(err),
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          true,
        );
      }
    },
  );

  server.registerTool(
    'bifrost_get_dashboard',
    { title: 'Refresh dashboard', description: 'Load full AGY Bifrost dashboard state.', inputSchema: {}, _meta: APP_ONLY },
    async () => jsonToolResult('ok', await buildDashboardSnapshot()),
  );

  server.registerTool(
    'bifrost_save_credentials',
    {
      title: 'Save provider credentials',
      description: 'Save API key / baseUrl / apiMode for a provider.',
      inputSchema: {
        scopeKey: z.string().min(1),
        providerId: z.string().optional(),
        isCustom: z.boolean().optional(),
        apiKey: z.string().optional(),
        clearApiKey: z.boolean().optional(),
        baseUrl: z.string().optional(),
        displayName: z.string().optional(),
        apiMode: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter, providerRegistry } = loadDistModules();
        const apiMode = args.apiMode ? providerRegistry.canonicalApiMode(args.apiMode) : undefined;
        configWriter.saveProviderCredentials(DATA_DIR, {
          scopeKey: args.scopeKey,
          providerId: args.providerId,
          isCustom: args.isCustom,
          apiKey: args.apiKey,
          clearApiKey: args.clearApiKey,
          baseUrl: args.baseUrl,
          displayName: args.displayName,
          apiMode,
        });
        const liveRefresh = await triggerLiveModelRefresh();
        usageTracker.invalidate();
        const dashboard = await buildDashboardSnapshot();
        return jsonToolResult('已保存提供方凭据', { success: true, liveRefresh, dashboard });
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_save_custom_provider',
    {
      title: 'Save custom provider',
      description: 'Create or update a custom OpenAI/Anthropic/Gemini/Responses provider.',
      inputSchema: {
        name: z.string().min(1),
        previousName: z.string().optional(),
        baseUrl: z.string().min(1),
        apiMode: z.string().optional(),
        apiKey: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter, providerRegistry } = loadDistModules();
        const apiMode = args.apiMode ? providerRegistry.canonicalApiMode(args.apiMode) : undefined;
        configWriter.saveCustomProvider(DATA_DIR, {
          name: args.name,
          previousName: args.previousName,
          baseUrl: args.baseUrl,
          apiMode,
          apiKey: args.apiKey,
        });
        const liveRefresh = await triggerLiveModelRefresh();
        const dashboard = await buildDashboardSnapshot();
        return jsonToolResult('已保存自定义提供方', { success: true, liveRefresh, dashboard });
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_delete_custom_provider',
    {
      title: 'Delete custom provider',
      description: 'Delete a custom provider by scopeKey.',
      inputSchema: { scopeKey: z.string().min(1) },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter } = loadDistModules();
        configWriter.deleteCustomProvider(DATA_DIR, args.scopeKey);
        const liveRefresh = await triggerLiveModelRefresh();
        const dashboard = await buildDashboardSnapshot();
        return jsonToolResult('已删除自定义提供方', { success: true, liveRefresh, dashboard });
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_discover_models',
    {
      title: 'Discover provider models',
      description: 'Probe /models endpoint for a provider.',
      inputSchema: {
        scopeKey: z.string().min(1),
        isCustom: z.boolean().optional(),
        apiKey: z.string().optional(),
        baseUrl: z.string().optional(),
        apiMode: z.string().optional(),
        forceRefresh: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter, modelDiscovery, providerRegistry } = loadDistModules();
        const resolved = configWriter.resolveProviderSecretForDiscovery(DATA_DIR, args.scopeKey, args.isCustom === true);
        const typedKey = (args.apiKey || '').trim();
        const useTypedKey = Boolean(typedKey) && typedKey !== configWriter.maskSecret(resolved.apiKey) && !/^\*{4,}$/.test(typedKey);
        const apiKey = useTypedKey ? typedKey : resolved.apiKey;
        const baseUrl = args.baseUrl && args.baseUrl.trim() ? args.baseUrl.trim() : resolved.baseUrl;
        const apiMode = (args.apiMode ? providerRegistry.canonicalApiMode(args.apiMode) : undefined) || resolved.apiMode;
        const discovery = await modelDiscovery.discoverProviderModels({
          dataDirectory: DATA_DIR,
          scopeKey: args.scopeKey,
          providerId: resolved.providerId,
          baseUrl,
          apiKey,
          apiMode,
          headers: resolved.headers,
          allowUnauthorized: resolved.allowUnauthorized,
          forceRefresh: args.forceRefresh !== false,
        });
        return jsonToolResult(
          discovery.success ? `发现 ${discovery.models?.length || 0} 个模型` : discovery.error || '探测失败',
          { ...discovery, providers: configWriter.listProviderStates(DATA_DIR) },
          !discovery.success,
        );
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, models: [], error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_toggle_model',
    {
      title: 'Toggle model',
      description: 'Enable or disable a discovered model for a provider.',
      inputSchema: {
        scopeKey: z.string().min(1),
        modelId: z.string().min(1),
        enabled: z.boolean(),
        isCustom: z.boolean().optional(),
        displayName: z.string().optional(),
        contextWindow: z.number().optional(),
        maxOutputTokens: z.number().optional(),
        supportsThinking: z.boolean().optional(),
        supportsVision: z.boolean().optional(),
        thinkingLevels: z.array(z.string()).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter } = loadDistModules();
        configWriter.toggleProviderModel(DATA_DIR, {
          scopeKey: args.scopeKey,
          modelId: args.modelId,
          enabled: args.enabled,
          isCustom: args.isCustom,
          displayName: args.displayName,
          contextWindow: args.contextWindow,
          maxOutputTokens: args.maxOutputTokens,
          supportsThinking: args.supportsThinking,
          supportsVision: args.supportsVision,
          thinkingLevels: args.thinkingLevels,
        });
        const liveRefresh = await triggerLiveModelRefresh();
        const dashboard = await buildDashboardSnapshot();
        return jsonToolResult(args.enabled ? '已启用模型' : '已禁用模型', { success: true, liveRefresh, dashboard });
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_update_model_thinking',
    {
      title: 'Update model config',
      description: 'Update thinking mode/levels, display name, or Orchestrator/Executor roles for a model.',
      inputSchema: {
        scopeKey: z.string().min(1),
        modelKey: z.string().min(1),
        isCustom: z.boolean().optional(),
        thinkingMode: z.enum(['auto', 'off', 'fixed', 'multi']).optional(),
        thinkingLevels: z.array(z.string()).optional(),
        fixedEffort: z.string().optional(),
        displayName: z.string().optional(),
        resetDisplayName: z.boolean().optional(),
        nativeRoles: z.array(z.enum(['orchestrator', 'executor'])).optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter } = loadDistModules();
        configWriter.updateModelConfig(DATA_DIR, {
          scopeKey: args.scopeKey,
          modelKey: args.modelKey,
          isCustom: args.isCustom,
          thinkingMode: args.thinkingMode,
          thinkingLevels: args.thinkingLevels,
          fixedEffort: args.fixedEffort,
          displayName: args.resetDisplayName ? '' : args.displayName,
          nativeRoles: args.nativeRoles,
        });
        const liveRefresh = await triggerLiveModelRefresh();
        const dashboard = await buildDashboardSnapshot();
        return jsonToolResult('已更新模型配置', { success: true, liveRefresh, dashboard });
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_save_subagent_routing',
    {
      title: 'Save subagent routing',
      description: 'Save per-tier subagent routing rules (inherit, flash_lite, flash, pro).',
      inputSchema: {
        tiers: z.object({
          inherit: z.object({ model: z.string(), exemptBrowser: z.boolean() }).optional(),
          flash_lite: z.object({ model: z.string(), exemptBrowser: z.boolean() }).optional(),
          flash: z.object({ model: z.string(), exemptBrowser: z.boolean() }).optional(),
          pro: z.object({ model: z.string(), exemptBrowser: z.boolean() }).optional(),
        }),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        const { configWriter } = loadDistModules();
        const subagentRouting = configWriter.saveSubagentRoutingConfig(DATA_DIR, { tiers: args.tiers });
        const dashboard = await buildDashboardSnapshot();
        return jsonToolResult('已保存子代理四档路由', { success: true, subagentRouting, dashboard });
      } catch (err) {
        return jsonToolResult(err instanceof Error ? err.message : String(err), { success: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'bifrost_reload_models',
    { title: 'Reload models', description: 'Reload YAML config and trigger live model refresh.', inputSchema: {}, _meta: APP_ONLY },
    async () => {
      const { configLoader } = loadDistModules();
      configLoader.invalidateHermesModelsCache(DATA_DIR);
      const liveRefresh = await triggerLiveModelRefresh();
      const dashboard = await buildDashboardSnapshot();
      return jsonToolResult('已重新加载模型配置', { success: true, liveRefresh, dashboard });
    },
  );

  server.registerTool(
    'bifrost_run_doctor',
    { title: 'Run doctor', description: 'Run read-only diagnostics from panel.', inputSchema: {}, _meta: APP_ONLY },
    async () => {
      const res = await runDoctor(REPO_ROOT);
      return jsonToolResult(res.output || 'done', res, !res.ok);
    },
  );

  server.registerTool(
    'bifrost_check_update',
    { title: 'Check git update', description: 'Check origin/main for updates.', inputSchema: {}, _meta: APP_ONLY },
    async () => {
      const res = await checkGitUpdate(REPO_ROOT);
      return jsonToolResult(res.ok ? (res.hasUpdate ? `发现新版本 (${res.behind} 个提交)` : '已是最新版本') : res.error || '检查失败', res, !res.ok);
    },
  );

  server.registerTool(
    'bifrost_redeploy_and_restart',
    {
      title: 'Redeploy and restart Antigravity',
      description: 'Preflight, optionally git pull + build, then launch detached deploy + restart helper.',
      inputSchema: {
        confirm: z.boolean(),
        pullFirst: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      const res = await scheduleDetachedPatchOp(REPO_ROOT, 'deploy', {
        confirm: args.confirm,
        pullFirst: Boolean(args.pullFirst),
        dataDir: DATA_DIR,
      });
      return jsonToolResult(res.started ? '已启动后台部署任务，Antigravity 即将自动重启。' : res.error || '启动失败', res, !res.started);
    },
  );

  server.registerTool(
    'bifrost_restore_and_restart',
    {
      title: 'Restore original app and restart Antigravity',
      description: 'Verify backup exists, then launch detached restore + restart helper.',
      inputSchema: { confirm: z.boolean() },
      _meta: APP_ONLY,
    },
    async (args) => {
      const res = await scheduleDetachedPatchOp(REPO_ROOT, 'restore', {
        confirm: args.confirm,
        dataDir: DATA_DIR,
      });
      return jsonToolResult(res.started ? '已启动后台还原任务，Antigravity 即将自动重启。' : res.error || '启动失败', res, !res.started);
    },
  );

  server.registerTool(
    'bifrost_get_logs',
    {
      title: 'Read recent proxy logs',
      description: 'Return redacted [Proxy] / [Model Patch] lines from main.log.',
      inputSchema: { maxLines: z.number().min(10).max(300).optional() },
      _meta: APP_ONLY,
    },
    async (args) => {
      const res = readRecentProxyLogs(args.maxLines || 80);
      return jsonToolResult(`已读取 ${res.lines.length} 行日志`, res, !res.ok);
    },
  );

  server.registerTool(
    'bifrost_open_config_folder',
    { title: 'Open config folder', description: 'Open ~/.gemini/antigravity in file explorer.', inputSchema: {}, _meta: APP_ONLY },
    async () => {
      const res = openConfigFolder(DATA_DIR);
      return jsonToolResult(res.ok ? `已打开 ${res.path}` : res.error || '打开失败', res, !res.ok);
    },
  );

  return server;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(__filename);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isMainModule()) {
  const server = createBifrostMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
