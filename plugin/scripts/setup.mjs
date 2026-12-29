#!/usr/bin/env node
/**
 * One-command setup for AGY Bifrost:
 * 1. Install root plugin dependencies
 * 2. Install api_model_integration dependencies
 * 3. Build api_model_integration TypeScript modules
 * 4. Build single-file plugin control panel HTML
 * 5. Link plugin into ~/.gemini/config/plugins/antigravity-bifrost
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const INTEGRATION_DIR = path.join(REPO_ROOT, 'api_model_integration');

function run(label, cmd, args, cwd) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (result.error) {
    console.error(`Failed to run ${cmd}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function runNpm(label, args, cwd) {
  if (process.platform === 'win32') {
    run(label, 'cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`], cwd);
  } else {
    run(label, 'npm', args, cwd);
  }
}

runNpm('安装根目录插件依赖', ['install'], REPO_ROOT);
runNpm('安装 api_model_integration 依赖', ['install'], INTEGRATION_DIR);
runNpm('编译底层桥接模块', ['run', 'build'], INTEGRATION_DIR);
runNpm('打包 AGY Bifrost 控制面板', ['run', 'build:ui'], REPO_ROOT);
run('注册 AGY Bifrost 插件到本地 Antigravity', process.execPath, [path.join(REPO_ROOT, 'plugin', 'scripts', 'install-plugin.mjs')], REPO_ROOT);

console.log('\n安装完成！下一步：');
console.log('1. 打开（或重启）Antigravity，在侧边栏「+」菜单或左侧栏打开 AGY Bifrost 面板。');
console.log('2. 在「总览与运维」点击「重新部署并重启」完成底层桥接部署。');
console.log('3. 重启后在「提供方与密钥」配置你的服务商地址与 API Key，即可开始使用。');
