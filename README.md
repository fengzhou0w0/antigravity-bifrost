# antigravity-bifrost

基于 [Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch) 的精简下游项目（保留完整 Git 祖先历史，可随时同步上游更新）。

## 与上游的核心差异

1. **只保留四大核心能力**
   - 自定义第三方 API 模型接入（OpenAI / Anthropic / Responses / Gemini 协议转换、5 档思考路由、`401/403 -> 400` 防掉登录保护）；
   - 设置页可视化模型管理 UI（`hermes_models.yaml` + `.env` 原子读写、模型探测）；
   - 内置 Orchestrator / Executor 角色解锁（`listExperiments` 注入）；
   - 子代理（Subagent）模型路由与 OpenCode 会话头（`opencodeSession`）。
2. **裁剪非核心与历史死代码**
   - 移除 `theme-patch/`、`browserTranslate.ts` 及渲染进程里的地址栏翻译幽灵按钮、`cloudCodeRouting.ts` 以及 15 个早期整包替换遗留的死代码文件与无用依赖（`chrome-devtools-mcp`、`electron-updater`、`shell-env`）。
3. **网络连通性与稳定性升级（Electron `net.fetch`）**
   - 新增 `src/proxy/electronTransport.ts`：在 Electron 主进程优先使用原生 Chromium `net.fetch`（原生 HTTP/2、BoringSSL、系统代理栈），非 Electron/测试环境自动回退到 `globalThis.fetch`；
   - 新增 `src/proxy/googlePassthrough.ts`：
     - 所有非拦截官方控制/元数据接口（`loadCodeAssist`、`cascadeNuxes`、`fetchUserInfo`、`retrieveUserQuotaSummary`、`writeTrajectoryAcls` 等）走**零缓冲纯流式透传**，保留 `accept-encoding`，并在输出端安全剥离 `content-encoding`/`content-length`；
     - 为 `/v1internal:listExperiments` 补齐**断连重试 + 内存缓存兜底**，防止启动期代理抖动返回 `502` 导致插件/sidecar 概率性不加载；
     - 控制面接口收紧为 15s/20s 有界超时，避免启动卡死 120s。

## 构建、测试与部署

```powershell
cd api_model_integration
npm install
npm run build
npm run lint
npm test

# 只读预检（推荐先不改 language_server.exe 二进制）
node scripts/deploy.mjs --check

# 关闭 Antigravity 后部署
node scripts/deploy.mjs
# 仅当 2.43.x 实测自定义模型未出现在原生列表时，再使用可选二进制补丁：
# node scripts/deploy.mjs --patch-language-server

# 健康检查
npm run doctor
```

## 同步上游更新

```powershell
# 查看上游新提交
pwsh -File scripts/sync-upstream.ps1

# 合并上游更新（自动维持已裁剪目录处于删除状态）
pwsh -File scripts/sync-upstream.ps1 -Merge
```

## 开源协议

基于 [Apache License 2.0](LICENSE) 开源。
