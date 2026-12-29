<h1 align="center">Antigravity Bifrost</h1>

<table>
  <tr>
    <td width="136" align="center" valign="middle">
      <img width="112" height="112" src="./assets/logo.svg" alt="Antigravity Bifrost" />
    </td>
    <td valign="middle">
      <p>面向 <strong>Antigravity</strong> 桌面端的轻量级自定义模型桥接补丁：基于 Electron 原生 <code>net.fetch</code> 网络栈与零缓冲流式透传。</p>
      <p>用于在原生对话界面无缝接入自定义第三方 API 模型，同时保持官方链路稳定连通与快速启动。</p>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#核心能力">核心能力</a> |
  <a href="#快速上手">快速上手</a> |
  <a href="#安全与备份机制">安全与备份</a> |
  <a href="#常用命令">常用命令</a> |
  <a href="./LICENSE">Apache-2.0 许可证</a>
</p>

> [!NOTE]
> **适用范围与默认行为**
> 本项目仅面向独立桌面版 **Antigravity**（`Resources/app.asar`，已验证 `2.43.1`），默认**不修改** `language_server.exe` 官方二进制文件。所有补丁均通过事务化流程写入，并在外置目录 `~/.gemini/antigravity/patch-backups` 保留可校验的原始备份，随时可无损还原。

## 核心能力

- **多协议自定义模型接入与思考路由**
  - 支持接入 **OpenAI Chat / Responses、Anthropic、Gemini、Ollama** 及任意兼容中转站，内置 31 个主流服务商预设与一键 `/models` 探测
  - 完整支持 `Low / Medium / High / XHigh / Max` 5 档思考等级路由与 HTTP `400/422` 自动降级重试（按 `(apiUrl, model)` 缓存可用上限）
  - **防掉登录保护**：第三方服务商返回 `401 / 403` 时自动重映射为 `400`，避免 Antigravity 误判 Google 登录态失效而踢回登录页
  - 原生保留 `thoughtSignature` 400 自动修复、Anthropic 思考签名清理与受损会话主动修复
- **Electron 原生 `net.fetch` 传输与高可用透传**
  - 主进程所有官方转发统一走 Chromium 原生 `net.fetch`（原生 HTTP/2 多路复用、BoringSSL 与系统代理栈），非 Electron / 测试环境自动回退到 `globalThis.fetch`
  - 对 `loadCodeAssist`、`cascadeNuxes`、`fetchUserInfo`、`retrieveUserQuotaSummary`、`writeTrajectoryAcls` 等控制与元数据接口采用**零缓冲纯流式透传**，保留 `accept-encoding`，并在输出端安全剥离 `content-encoding` / `content-length` 防止二次解压
  - 启动期控制接口使用 15s / 20s 有界超时与退避重试；`/v1internal:listExperiments` 内置**内存缓存兜底**，防止代理瞬时抖动返回 `502` 导致插件或 sidecar 启动失败
  - 官方生成流（`streamGenerateContent` / `generateContent`）保留 300s 空闲超时，仅在首包前的连接级错误时重试一次，不在超时后重复提交非幂等请求
- **设置页可视化模型管理 UI**
  - 在 Antigravity 设置页「Models & Usage」内嵌可视化控制台（`已选模型与思考等级` + `提供方与密钥`）
  - 模型声明原子写入 `~/.gemini/antigravity/hermes_models.yaml`，API 密钥隔离存入 `~/.gemini/antigravity/.env`，支持行内改名与一键恢复默认显示名
- **Orchestrator / Executor 角色与会话路由**
  - 支持在原生 `Orchestrator` / `Executor` 角色选择器中解锁内置与自选模型（通过 `/v1internal:listExperiments` 合并注入）
  - 支持子代理（Subagent）跨模型路由与 `x-opencode-session` 按会话路由请求头（兼容 OpenCode Go 网关）
- **事务化部署与健康检查**
  - 提供只读预检（`--check`）、事务化部署、无损还原（`--restore`）以及 `doctor` 环境体检，仅向 `app.asar` 注入受白名单校验的 `dist/modelPatch` 模块

## 快速上手

1. **安装依赖、构建与测试**（要求 **Node.js 22.12+**）
   ```powershell
   cd api_model_integration
   npm install
   npm run build
   npm run lint
   npm test
   ```
2. **只读预检与部署**
   ```powershell
   # 先做只读预检，确认当前安装版本兼容
   node scripts/deploy.mjs --check

   # 完全关闭 Antigravity 后执行部署（默认不改 language_server.exe）
   node scripts/deploy.mjs
   ```
   > 仅在极少数确实绕过启动参数的构建版本导致自定义模型未出现在列表时，才需使用可选参数 `node scripts/deploy.mjs --patch-language-server`。
3. **配置自定义模型**
   - 重新打开 Antigravity，进入 **设置 → Models & Usage**；
   - 添加服务商 API Key 与地址，探测并勾选需要的模型与思考等级，保存后即可在模型选择器中直接使用。
4. **健康检查与还原**
   ```powershell
   # 查看构建产物、模型配置、本地代理与传输栈状态
   npm run doctor

   # 如需卸载补丁并恢复官方原始文件（需先关闭 Antigravity）
   node scripts/deploy.mjs --restore
   ```

## 安全与备份机制

- **仅监听本机回环**：本地代理严格绑定 `127.0.0.1`，校验 `Host` 与浏览器 `Origin`，并剥离 `Connection` 等逐跳头与敏感请求头。
- **凭据本地隔离**：所有 API Key 仅保存在 `~/.gemini/antigravity/.env`，IPC 与界面返回均经脱敏处理，不写入日志或模型缓存；`400/422` 请求体调试转储默认关闭（仅在显式设置 `ANTIGRAVITY_DEBUG_400_DUMP=1` 时启用）。
- **外置原始备份**：备份存放在 `~/.gemini/antigravity/patch-backups`，避免污染安装目录或触发 Windows 路径长度限制；还原时会校验指纹，拒绝覆盖官方升级后的新文件。

## 常用命令

```powershell
# 进入核心工程目录
cd api_model_integration

npm run build                    # TypeScript 编译
npm run lint                     # ESLint 代码检查
npm test                         # 运行全部 Vitest 测试
npm run doctor                   # 只读健康检查
node scripts/deploy.mjs --check  # 只读兼容性预检
node scripts/deploy.mjs          # 部署补丁（需先关闭 Antigravity）
node scripts/deploy.mjs --restore # 还原官方原始文件（需先关闭 Antigravity）

# 在仓库根目录同步上游更新
pwsh -File scripts/sync-upstream.ps1         # 仅检查新提交
pwsh -File scripts/sync-upstream.ps1 -Merge  # 合并上游更新
```

## 致谢与许可证

- 本项目基于 [Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch) 演进，感谢原作者及社区贡献者。
- 本项目为非官方社区工具，按 **“现状（AS IS）”** 提供，使用前请遵守相关平台服务条款。
- 开源许可证：[Apache License 2.0](./LICENSE)。
