<h1 align="center">Antigravity Bifrost</h1>

<table>
  <tr>
    <td width="136" align="center" valign="middle">
      <img width="112" height="112" src="./assets/logo.svg?v=2" alt="Antigravity Bifrost" />
    </td>
    <td valign="middle">
      <p>面向 <strong>Antigravity</strong> 桌面端的轻量级自定义模型桥接补丁。</p>
      <p>在原生对话界面无缝接入第三方 API 模型，同时保持官方链路稳定连通。</p>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#核心能力">核心能力</a> |
  <a href="#快速上手">快速上手</a> |
  <a href="#安全与备份">安全与备份</a> |
  <a href="#常用命令">常用命令</a> |
  <a href="./LICENSE">Apache-2.0 许可证</a>
</p>

> [!NOTE]
> 默认不修改官方 `language_server.exe`，并在 `~/.gemini/antigravity/patch-backups` 保留原始备份，随时可无损还原。

## 核心能力

> 设计参考上游项目：[Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch)

| 模块 | 核心特性 |
| --- | --- |
| **自定义模型接入** | 支持 OpenAI、Anthropic、Gemini、Ollama 及兼容中转站，一键探测模型列表；支持 5 档思考等级路由与自动降级。 |
| **防掉登录与签名修复** | 第三方接口返回 `401 / 403` 时自动转为 `400`，避免误判 Google 登录失效；自动修复损坏的思考签名。 |
| **Electron `net.fetch` 传输** | 官方流量走 Chromium 原生网络栈与系统代理，支持流式零缓冲透传、断连自动重试与实验配置缓存兜底。 |
| **可视化设置面板** | 在「设置 → Models & Usage」内嵌管理界面，配置与密钥分开保存在本地 `hermes_models.yaml` 与 `.env`。 |
| **角色解锁与会话路由** | 支持在 `Orchestrator` / `Executor` 中选用内置与自定义模型，支持子代理路由及 OpenCode 会话头。 |
| **事务化部署与体检** | 内置预检、部署、无损还原与 `doctor` 体检脚本，安装失败自动回滚。 |

## 快速上手

1. **构建与测试**（需 Node.js 22.12+）
   ```powershell
   cd api_model_integration
   npm install
   npm run build
   npm test
   ```
2. **预检与部署**（部署前完全关闭 Antigravity）
   ```powershell
   node scripts/deploy.mjs --check
   node scripts/deploy.mjs
   ```
   如自定义模型未出现在列表中，再改用 `node scripts/deploy.mjs --patch-language-server`。
3. **添加模型**
   打开 Antigravity，进入 **设置 → Models & Usage**，填入 API Key 与地址，探测并勾选模型即可使用。

## 安全与备份

- **仅限本机回环**：本地代理只监听 `127.0.0.1` 并校验来源。
- **密钥本地隔离**：API Key 仅保存在 `~/.gemini/antigravity/.env`，不写入日志与缓存。
- **外置原始备份**：备份独立保存在 `~/.gemini/antigravity/patch-backups`，还原时校验指纹，不会覆盖官方升级。

## 常用命令

```powershell
cd api_model_integration

npm run build                     # 编译
npm run lint                      # 代码检查
npm test                          # 运行测试
npm run doctor                    # 健康检查
node scripts/deploy.mjs --check   # 只读预检
node scripts/deploy.mjs           # 部署补丁
node scripts/deploy.mjs --restore # 还原官方文件

# 仓库根目录同步上游更新
pwsh -File scripts/sync-upstream.ps1         # 查看新提交
pwsh -File scripts/sync-upstream.ps1 -Merge  # 合并上游更新
```

## 致谢与许可证

- 本项目基于 [Luofeng-Cloud/antigravity-api-patch](https://github.com/Luofeng-Cloud/antigravity-api-patch) 演进，按 **“现状（AS IS）”** 提供。
- 开源许可证：[Apache License 2.0](./LICENSE)。
