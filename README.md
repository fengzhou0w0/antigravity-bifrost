<h1 align="center">AGY Bifrost</h1>

<table>
  <tr>
    <td width="136" align="center" valign="middle">
      <img width="112" height="112" src="./assets/logo.svg?v=2" alt="AGY Bifrost" />
    </td>
    <td valign="middle">
      <p>面向 <strong>Antigravity</strong> 桌面端的标准插件与轻量级自定义模型桥接方案：自带可视化控制面板（侧边栏 / 全屏页），底层基于 Electron 原生 <code>net.fetch</code> 网络栈与零缓冲流式透传。</p>
      <p>在独立面板中统一管理多协议第三方模型、思考档位、<code>Orchestrator / Executor</code> 角色与子代理四档路由，并内置一键体检、拉取更新、自动重启部署与一键还原。</p>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#核心能力">核心能力</a> |
  <a href="#面板概览">面板概览</a> |
  <a href="#快速上手">快速上手</a> |
  <a href="#安全与隐私保护">安全与隐私</a> |
  <a href="#常用命令">常用命令</a> |
  <a href="./LICENSE">Apache-2.0 许可证</a>
</p>

> [!NOTE]
> 默认**不修改** `language_server.exe` 官方二进制文件。所有补丁均通过事务化流程写入，并在外置目录 `~/.gemini/antigravity/patch-backups` 保留可校验的原始备份，随时可无损还原。

## 核心能力

> 设计参考上游项目：[Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch)

| 模块 | 核心特性 |
| --- | --- |
| **标准 AGY 插件形态** | 以标准插件安装在 `~/.gemini/config/plugins/antigravity-bifrost`（含 MCP App 控制面板、Skill 与 Rule），不再向 Antigravity 原生设置页注入界面；AGY 自动更新覆盖补丁后，插件面板仍可用并支持一键重打。 |
| **多协议自定义模型** | 支持 **OpenAI Chat / Responses、Anthropic、Gemini、Ollama** 及任意兼容中转站，内置 31 个服务商预设、一键 `/models` 探测、缓存回显与手动添加模型 ID；支持 `多档展开 / 固定档位 / 关闭思考` 三种模式与 `400/422` 自动降级缓存。 |
| **隐私安全凭据管理** | 所有 API Key 隔离存于 `~/.gemini/antigravity/.env`，界面永不回显明文；服务器地址默认脱敏展示（如 `http://[fddd:***]:3012/v1`），点击「显示/编辑地址」才展开修改，有效防截屏泄露。 |
| **子代理按档位路由** | 为 `inherit / flash_lite / flash / pro` 四个内置档位独立指定**官方模型**或**自定义模型**及思考档位（`Low / Medium / High / XHigh / Max`）；每档独立提供**浏览器保持原生**开关（选「跟随原生」时自动禁用，保护看图任务），目标模型失效或被禁用时自动回退原生。 |
| **一键体检与重启部署** | 面板内提供一键 `doctor` 体检、检查 GitHub 更新、查看自动脱敏的最近代理日志；**拉取更新 + 重启部署**、**重新部署**与**一键还原**均强制二次确认并先跑只读预检，通过后由脱离主进程的后台脚本安全完成关闭、部署与自动重启。 |
| **Electron `net.fetch` 传输** | 主进程官方流量统一走 Chromium 原生 `net.fetch`（HTTP/2、BoringSSL 与系统代理栈），非 Electron / 测试环境自动回退 `globalThis.fetch`；控制与元数据接口走**零缓冲纯流式透传**。 |
| **防掉登录与签名修复** | 第三方服务商返回 `401 / 403` 时自动重映射为 `400`，避免误判 Google 登录态失效；保留 `thoughtSignature` 400 自动修复、Anthropic 思考签名清理与 `x-opencode-session` 按会话路由请求头。 |

## 面板概览

打开侧边栏 `+` 菜单或左侧栏中的 **AGY Bifrost**（也可直接对话说「打开 AGY Bifrost 控制面板」），包含 4 个标签页：

| 标签页 | 用途 |
| --- | --- |
| **总览与运维** | 查看本地代理（`50999`）、补丁预检、模型槽位与子代理接管状态；一键体检、检查更新、拉取更新 + 重启部署、重新部署、还原官方文件及查看脱敏日志。 |
| **模型与思考等级** | 搜索已启用模型、行内改名与恢复默认名、切换 `多档展开 / 固定档位 / 关闭思考` 模式、勾选 `Orchestrator / Executor` 原生角色或停用模型。 |
| **提供方与密钥** | 管理 31 个预设与自定义节点；脱敏确认地址与密钥是否已保存、一键清除密钥、探测 `/models`（含缓存回显与筛选）或手动添加模型 ID。 |
| **子代理四档路由** | 逐行配置 `inherit / flash_lite / flash / pro` 的接管模型（官方 + 自定义）、思考档位与「浏览器保持原生」开关，保存后对新派发子代理立即生效。 |

## 快速上手

1. **一条命令完成安装与插件注册**（支持 Windows / macOS / Linux，要求 **Node.js 22.12+**）
   ```bash
   git clone https://github.com/fengzhou0w0/antigravity-bifrost.git
   cd antigravity-bifrost
   npm run setup
   ```
   > `npm run setup` 会自动安装根目录与 `api_model_integration` 依赖、编译底层桥接模块、打包控制面板并链接到 `~/.gemini/config/plugins/antigravity-bifrost`。
2. **在面板内一键部署并开始使用**
   - 打开（或重启）Antigravity，在侧边栏 `+` 菜单或左侧栏打开 **AGY Bifrost** 面板（也可直接对话说「打开 AGY Bifrost 控制面板」）；
   - 在 **总览与运维** 点击 **「重新部署并重启」**（会先执行只读预检，通过后由脱离主进程的脚本自动关闭、部署并重新拉起 Antigravity）；
   - 重启后在 **提供方与密钥** 配置节点与密钥并启用模型，即可在原生界面直接使用。
   > 若自定义模型未出现在原生列表中，再手动执行可选参数：`cd api_model_integration && node scripts/deploy.mjs --patch-language-server`。

## 安全与隐私保护

- **仅监听本机回环**：本地代理严格绑定 `127.0.0.1`，校验 `Host` 与浏览器 `Origin`，并剥离逐跳头与敏感请求头。
- **凭据与地址默认脱敏**：API Key 隔离在 `~/.gemini/antigravity/.env`，日志自动脱敏 `Bearer`、`sk-`、`AIza`、`?key=` 等敏感字段；面板中服务器地址默认脱敏且不写入隐藏 DOM。
- **重启操作双重保险**：部署与还原按钮均强制二次确认并先执行 `deploy.mjs --check` 只读预检；预检失败绝不关闭 Antigravity。
- **外置原始备份**：备份存放在 `~/.gemini/antigravity/patch-backups`，还原时会校验指纹，拒绝覆盖官方升级后的新文件。

## 常用命令

```powershell
# 仓库根目录（插件相关）
npm run setup                     # 一条命令安装双层依赖、构建并注册插件
npm run build:ui                  # 打包单文件插件面板 plugin/ui/dist/panel.html
npm run test:plugin               # 运行插件端到端与运维单元测试
npm run install:plugin            # 将插件链接安装到 ~/.gemini/config/plugins/antigravity-bifrost
pwsh -File scripts/sync-upstream.ps1         # 检查上游更新
pwsh -File scripts/sync-upstream.ps1 -Merge  # 合并上游更新

# 底层桥接工程目录
cd api_model_integration
npm run build                     # TypeScript 编译
npm run lint                      # ESLint 检查
npm test                          # 运行全部 Vitest 测试
npm run doctor                    # 只读健康检查
node scripts/deploy.mjs --check   # 只读兼容性预检
node scripts/deploy.mjs           # 手动部署补丁（需先关闭 Antigravity）
node scripts/deploy.mjs --restore # 手动还原官方文件（需先关闭 Antigravity）
```

## 致谢与许可证

- 本项目基于 [Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch) 演进，感谢原作者及社区贡献者。
- 本项目为非官方社区工具，按 **“现状（AS IS）”** 提供，使用前请遵守相关平台服务条款。
- 开源许可证：[Apache License 2.0](./LICENSE)。
