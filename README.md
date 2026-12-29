<h1 align="center">Antigravity Bifrost</h1>

<table>
  <tr>
    <td width="136" align="center" valign="middle">
      <img width="112" height="112" src="./assets/logo.svg?v=2" alt="Antigravity Bifrost" />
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
> 默认**不修改** `language_server.exe` 官方二进制文件。所有补丁均通过事务化流程写入，并在外置目录 `~/.gemini/antigravity/patch-backups` 保留可校验的原始备份，随时可无损还原。

## 核心能力

> 设计参考上游项目：[Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch)

| 模块 | 核心特性 |
| --- | --- |
| **多协议自定义模型接入** | 支持 **OpenAI Chat / Responses、Anthropic、Gemini、Ollama** 及任意兼容中转站，内置 31 个主流服务商预设与一键 `/models` 探测；完整支持 `Low / Medium / High / XHigh / Max` 5 档思考等级路由与 HTTP `400/422` 自动降级缓存。 |
| **防掉登录与签名修复** | 第三方服务商返回 `401 / 403` 时自动重映射为 `400`，避免误判 Google 登录态失效；保留 `thoughtSignature` 400 自动修复、Anthropic 思考签名清理与受损会话主动修复。 |
| **Electron `net.fetch` 传输** | 主进程官方流量统一走 Chromium 原生 `net.fetch`（HTTP/2、BoringSSL 与系统代理栈），非 Electron / 测试环境自动回退 `globalThis.fetch`；控制与元数据接口走**零缓冲纯流式透传**。 |
| **启动韧性与流式超时** | 控制接口使用 15s / 20s 有界超时与退避重试，实验配置接口内置**内存缓存兜底**，防止瞬时 `502` 影响插件加载；官方生成流保留 300s 空闲超时，仅在首包前连接错误时重试一次，不在超时后重复提交非幂等请求。 |
| **可视化设置面板** | 在 Antigravity 设置页「Models & Usage」内嵌控制台（`已选模型与思考等级` + `提供方与密钥`），模型配置原子写入 `~/.gemini/antigravity/hermes_models.yaml`，API 密钥隔离存入 `~/.gemini/antigravity/.env`，支持行内改名与一键恢复默认显示名。 |
| **角色解锁与会话路由** | 在原生 `Orchestrator` / `Executor` 选择器中解锁内置与自选模型；支持 `x-opencode-session` 按会话路由请求头（兼容 OpenCode Go 网关）。 |
| **子代理按档位路由** | 在设置页为 `inherit / flash_lite / flash / pro` 四个内置档位单独指定接管模型（支持**官方模型**与**自定义模型**）及思考档位（`Low / Medium / High / XHigh / Max`）；每档独立提供**浏览器保持原生**开关（选「跟随原生」时自动禁用，保护看图任务），目标模型失效或被禁用时自动回退原生。 |
| **事务化部署与体检** | 提供只读预检（`--check`）、事务化部署、无损还原（`--restore`）以及 `doctor` 环境体检，仅注入白名单模块，默认不改 `language_server.exe`。 |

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

   # 完全关闭 Antigravity 后执行部署
   node scripts/deploy.mjs
   ```
   > 若自定义模型未出现在原生列表中，再使用可选参数 `node scripts/deploy.mjs --patch-language-server`。
3. **配置自定义模型与子代理路由**
   - 重新打开 Antigravity，进入 **设置 → Models & Usage**；
   - 添加服务商 API Key 与地址，探测并勾选需要的模型与思考等级，保存后即可在模型选择器中直接使用；
   - 按需在「子代理按档位路由」卡片中为 `inherit / flash_lite / flash / pro` 独立选择接管模型、思考档位与「浏览器保持原生」开关，保存后对新派发的子代理立即生效，无需重启。
4. **健康检查与还原**
   ```powershell
   # 查看构建产物、模型配置、本地代理与传输栈状态
   npm run doctor

   # 如需卸载补丁并恢复官方原始文件（需先关闭 Antigravity）
   node scripts/deploy.mjs --restore
   ```

## 安全与备份机制

- **仅监听本机回环**：本地代理严格绑定 `127.0.0.1`，校验 `Host` 与浏览器 `Origin`，并剥离逐跳头与敏感请求头。
- **凭据本地隔离**：所有 API Key 仅保存在 `~/.gemini/antigravity/.env`，IPC 与界面返回均经脱敏处理，不写入日志或模型缓存；`400/422` 请求体调试转储默认关闭（需显式设置 `ANTIGRAVITY_DEBUG_400_DUMP=1` 才启用）。
- **外置原始备份**：备份存放在 `~/.gemini/antigravity/patch-backups`，避免污染安装目录或触发 Windows 路径长度限制；还原时会校验指纹，拒绝覆盖官方升级后的新文件。

## 常用命令

```powershell
# 进入核心工程目录
cd api_model_integration

npm run build                     # TypeScript 编译
npm run lint                      # ESLint 代码检查
npm test                          # 运行全部 Vitest 测试
npm run doctor                    # 只读健康检查
node scripts/deploy.mjs --check   # 只读兼容性预检
node scripts/deploy.mjs           # 部署补丁（需先关闭 Antigravity）
node scripts/deploy.mjs --restore # 还原官方原始文件（需先关闭 Antigravity）

# 在仓库根目录同步上游更新
pwsh -File scripts/sync-upstream.ps1         # 仅检查新提交
pwsh -File scripts/sync-upstream.ps1 -Merge  # 合并上游更新
```

## 致谢与许可证

- 本项目基于 [Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch) 演进，感谢原作者及社区贡献者。
- 本项目为非官方社区工具，按 **“现状（AS IS）”** 提供，使用前请遵守相关平台服务条款。
- 开源许可证：[Apache License 2.0](./LICENSE)。
