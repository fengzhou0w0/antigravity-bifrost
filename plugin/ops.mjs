import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

export function resolveDataDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

export function resolveDeployBackupEnv(dataDir = resolveDataDir()) {
  if (process.env.ANTIGRAVITY_PATCH_BACKUP_DIR) {
    return { ANTIGRAVITY_PATCH_BACKUP_DIR: process.env.ANTIGRAVITY_PATCH_BACKUP_DIR };
  }
  try {
    const realDataDir = fs.realpathSync(dataDir);
    if (path.resolve(realDataDir).toLowerCase() !== path.resolve(dataDir).toLowerCase()) {
      return { ANTIGRAVITY_PATCH_BACKUP_DIR: path.join(realDataDir, 'patch-backups') };
    }
  } catch {
    // Let deploy.mjs report missing or invalid directories.
  }
  return {};
}

export function resolveOpsDir(dataDir = resolveDataDir()) {
  return path.join(dataDir, 'bifrost-ops');
}

export function resolveAntigravityResourcesDir() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const candidate = path.join(localAppData, 'Programs', 'antigravity', 'resources');
    if (fs.existsSync(candidate)) return candidate;
  } else if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Antigravity.app/Contents/Resources',
      path.join(os.homedir(), 'Applications', 'Antigravity.app', 'Contents', 'Resources'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  } else if (process.platform === 'linux') {
    const candidates = [
      '/opt/Antigravity/resources',
      '/opt/antigravity/resources',
      '/usr/share/antigravity/resources',
      '/usr/lib/antigravity/resources',
      path.join(os.homedir(), '.local', 'share', 'antigravity', 'resources'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export function resolveAntigravityExecutable() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const candidate = path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe');
    if (fs.existsSync(candidate)) return candidate;
  } else if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Antigravity.app',
      path.join(os.homedir(), 'Applications', 'Antigravity.app'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  } else if (process.platform === 'linux') {
    const candidates = [
      '/opt/Antigravity/antigravity',
      '/opt/antigravity/antigravity',
      '/usr/share/antigravity/antigravity',
      '/usr/lib/antigravity/antigravity',
      '/usr/bin/antigravity',
      path.join(os.homedir(), '.local', 'share', 'antigravity', 'antigravity'),
    ];
    for (const candidate of candidates) {
      try {
        if (!fs.statSync(candidate).isDirectory()) {
          fs.accessSync(candidate, fs.constants.X_OK);
          return candidate;
        }
      } catch {
        // Keep checking fallbacks.
      }
    }
  }
  return undefined;
}

export function redactLogLine(line) {
  return String(line)
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]')
    .replace(/\b(AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|x-api-key|authorization|token)\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]');
}

export function readLastOpResult(dataDir = resolveDataDir()) {
  const file = path.join(resolveOpsDir(dataDir), 'last-op.json');
  try {
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function runCmd(cmd, args, options = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: options.timeout ?? 20000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });
    return { ok: true, exitCode: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (err) {
    return {
      ok: false,
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || err?.message || ''),
    };
  }
}

export async function getPatchStatus(repoRoot, dataDir = resolveDataDir()) {
  const integrationDir = path.join(repoRoot, 'api_model_integration');
  const checkRes = await runCmd(process.execPath, ['scripts/deploy.mjs', '--check'], {
    cwd: integrationDir,
    timeout: 15000,
    env: resolveDeployBackupEnv(dataDir),
  });
  const combined = `${checkRes.stdout}\n${checkRes.stderr}`.trim();
  const backupDir = path.join(dataDir, 'patch-backups');
  const hasBackup = fs.existsSync(backupDir) && fs.readdirSync(backupDir).length > 0;

  let proxyHealthy = false;
  try {
    const res = await fetch('http://127.0.0.1:50999/health', {
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    });
    proxyHealthy = res.ok;
  } catch {
    proxyHealthy = false;
  }

  return {
    preflightOk: checkRes.ok,
    preflightMessage: combined.split(/\r?\n/).filter(Boolean).slice(-3).join(' | '),
    hasBackup,
    proxyHealthy,
    resourcesDir: resolveAntigravityResourcesDir() || null,
    executablePath: resolveAntigravityExecutable() || null,
    lastOp: readLastOpResult(dataDir),
  };
}

export async function runDoctor(repoRoot) {
  const integrationDir = path.join(repoRoot, 'api_model_integration');
  const doctorPath = path.join(integrationDir, 'scripts', 'doctor.mjs');
  const checks = [];
  if (fs.existsSync(doctorPath)) {
    try {
      const mod = await import(pathToFileURL(doctorPath).href);
      if (typeof mod.diagnose === 'function') {
        const result = await mod.diagnose({
          resources: resolveAntigravityResourcesDir(),
          dist: path.join(integrationDir, 'dist'),
        });
        if (result && Array.isArray(result.checks)) {
          return {
            ok: Boolean(result.healthy),
            checks: result.checks,
            output: result.checks.map((c) => `[${String(c.status).toUpperCase()}] ${c.name}: ${c.message}`).join('\n'),
          };
        }
      }
    } catch {
      // Fall back to CLI invocation below.
    }
  }
  const res = await runCmd(process.execPath, ['scripts/doctor.mjs'], {
    cwd: integrationDir,
    timeout: 20000,
  });
  return {
    ok: res.ok,
    checks,
    exitCode: res.exitCode,
    output: `${res.stdout}\n${res.stderr}`.trim(),
  };
}

export async function checkGitUpdate(repoRoot) {
  const branchRes = await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot });
  const branch = branchRes.ok ? branchRes.stdout.trim() : 'main';
  const headRes = await runCmd('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot });
  const headShort = headRes.ok ? headRes.stdout.trim() : '';
  const statusRes = await runCmd('git', ['status', '--short'], { cwd: repoRoot });
  const dirty = Boolean(statusRes.ok && statusRes.stdout.trim());

  const fetchRes = await runCmd('git', ['fetch', 'origin', branch], { cwd: repoRoot, timeout: 15000 });
  if (!fetchRes.ok) {
    return {
      ok: false,
      branch,
      headShort,
      remoteShort: '',
      ahead: 0,
      behind: 0,
      dirty,
      hasUpdate: false,
      error: `无法连接远端仓库：${(fetchRes.stderr || fetchRes.stdout).trim()}`,
    };
  }
  const remoteRes = await runCmd('git', ['rev-parse', '--short', `origin/${branch}`], { cwd: repoRoot });
  const remoteShort = remoteRes.ok ? remoteRes.stdout.trim() : '';
  const countsRes = await runCmd('git', ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`], {
    cwd: repoRoot,
  });
  let ahead = 0;
  let behind = 0;
  if (countsRes.ok) {
    const parts = countsRes.stdout.trim().split(/\s+/);
    ahead = Number(parts[0]) || 0;
    behind = Number(parts[1]) || 0;
  }
  return {
    ok: true,
    branch,
    headShort,
    remoteShort,
    ahead,
    behind,
    dirty,
    hasUpdate: behind > 0,
  };
}

export async function pullAndBuild(repoRoot) {
  const update = await checkGitUpdate(repoRoot);
  if (!update.ok) return { ok: false, step: 'fetch', error: update.error };
  if (update.dirty) {
    return { ok: false, step: 'dirty', error: '本地仓库有未提交修改，已中止自动拉取以保护你的改动。' };
  }
  if (update.behind > 0) {
    const pullRes = await runCmd('git', ['pull', '--ff-only', 'origin', update.branch], {
      cwd: repoRoot,
      timeout: 30000,
    });
    if (!pullRes.ok) {
      return { ok: false, step: 'pull', error: (pullRes.stderr || pullRes.stdout).trim() };
    }
  }
  const integrationDir = path.join(repoRoot, 'api_model_integration');
  const buildRes =
    process.platform === 'win32'
      ? await runCmd('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { cwd: integrationDir, timeout: 60000 })
      : await runCmd('npm', ['run', 'build'], { cwd: integrationDir, timeout: 60000 });
  if (!buildRes.ok) {
    return { ok: false, step: 'build', error: (buildRes.stderr || buildRes.stdout).trim() };
  }
  const checkRes = await runCmd(process.execPath, ['scripts/deploy.mjs', '--check'], {
    cwd: integrationDir,
    timeout: 15000,
    env: resolveDeployBackupEnv(),
  });
  if (!checkRes.ok) {
    return {
      ok: false,
      step: 'preflight',
      error: `预检失败，已中止重启部署：${(checkRes.stderr || checkRes.stdout).trim()}`,
    };
  }
  return { ok: true, updated: update.behind > 0, headBefore: update.headShort, remote: update.remoteShort };
}

export function buildWindowsHelperScript({ mode, integrationDir, resourcesDir, exePath, logPath, resultPath, nodePath, backupDir }) {
  const deployArgs = mode === 'restore' ? "scripts/deploy.mjs --restore" : "scripts/deploy.mjs";
  const asarPath = resourcesDir ? path.join(resourcesDir, 'app.asar') : '';
  const backupEnvLine = backupDir ? `\n$env:ANTIGRAVITY_PATCH_BACKUP_DIR = '${String(backupDir).replace(/'/g, "''")}'` : '';
  return `$ErrorActionPreference = 'Continue'
$logPath = '${logPath.replace(/'/g, "''")}'
$resultPath = '${resultPath.replace(/'/g, "''")}'
$integrationDir = '${integrationDir.replace(/'/g, "''")}'
$asarPath = '${asarPath.replace(/'/g, "''")}'
$exePath = '${(exePath || '').replace(/'/g, "''")}'
$nodePath = '${nodePath.replace(/'/g, "''")}'
$mode = '${mode}'${backupEnvLine}

"=== AGY Bifrost $mode started $(Get-Date -Format o) ===" | Set-Content -Path $logPath -Encoding UTF8
Start-Sleep -Milliseconds 1500

# 1. Gracefully close Antigravity
$procs = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue
if ($procs) {
  foreach ($p in $procs) {
    try { if ($p.MainWindowHandle -ne 0) { $null = $p.CloseMainWindow() } } catch {}
  }
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 400
  }
  Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}

# 2. Wait for app.asar lock release
if ($asarPath -and (Test-Path $asarPath)) {
  $lockDeadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $lockDeadline) {
    try {
      $fs = [System.IO.File]::Open($asarPath, 'Open', 'ReadWrite', 'None')
      $fs.Close()
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
}

# 3. Execute deploy / restore
Set-Location $integrationDir
$out = & $nodePath ${deployArgs} 2>&1
$exitCode = $LASTEXITCODE
$out | Add-Content -Path $logPath -Encoding UTF8
$ok = ($exitCode -eq 0)
$summary = @{
  mode = $mode
  ok = $ok
  exitCode = $exitCode
  finishedAt = (Get-Date -Format o)
  message = (($out | Select-Object -Last 3) -join ' | ')
}
$summary | ConvertTo-Json -Depth 3 | Set-Content -Path $resultPath -Encoding UTF8

# 4. Relaunch Antigravity
if ($exePath -and (Test-Path $exePath)) {
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  Start-Process -FilePath $exePath
}
`;
}

export function resolveWindowsPowerShellExecutable() {
  const candidate = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

export function launchWindowsDetachedScript(scriptPath, options = {}) {
  const psExe = resolveWindowsPowerShellExecutable();
  const timeoutMs = options.timeoutMs ?? 10000;
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const launcher = spawn(
      psExe,
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        "$p = $env:BIFROST_OP_SCRIPT; $proc = Start-Process -FilePath $env:BIFROST_PS_EXE -WindowStyle Hidden -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('\"' + $p + '\"')); if (-not $proc -or -not $proc.Id) { throw 'Failed to start helper process' }; Write-Output $proc.Id",
      ],
      {
        detached: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, BIFROST_OP_SCRIPT: scriptPath, BIFROST_PS_EXE: psExe },
      },
    );
    const timer = setTimeout(() => {
      try {
        launcher.kill();
      } catch {}
      finish({ ok: false, error: `启动后台部署脚本超时（${timeoutMs}ms）` });
    }, timeoutMs);
    launcher.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    launcher.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    launcher.on('error', (err) => {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    launcher.on('exit', (code) => {
      if (code !== 0) {
        finish({ ok: false, error: stderr.trim() || `启动后台部署脚本失败（exit ${code}）` });
        return;
      }
      const parsedPid = Number.parseInt(stdout.trim(), 10);
      finish({ ok: true, pid: Number.isFinite(parsedPid) && parsedPid > 0 ? parsedPid : undefined });
    });
  });
}

function shQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

export function buildPosixHelperScript({ platform, mode, integrationDir, exePath, logPath, resultPath, nodePath, backupDir }) {
  const deployFlag = mode === 'restore' ? ' --restore' : '';
  const backupEnvLine = backupDir ? `\nexport ANTIGRAVITY_PATCH_BACKUP_DIR=${shQuote(backupDir)}` : '';
  const quitBlock =
    platform === 'darwin'
      ? `osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
for _i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do
  pgrep -xi "Antigravity" >/dev/null 2>&1 || break
  sleep 0.5
done
pkill -9 -xi "Antigravity" >/dev/null 2>&1 || true`
      : `pkill -TERM -xi "antigravity" >/dev/null 2>&1 || true
for _i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do
  pgrep -xi "antigravity" >/dev/null 2>&1 || break
  sleep 0.5
done
pkill -KILL -xi "antigravity" >/dev/null 2>&1 || true`;
  const relaunchBlock =
    platform === 'darwin'
      ? `if [ -n "$EXE_PATH" ] && [ -e "$EXE_PATH" ]; then
  env -u ELECTRON_RUN_AS_NODE open -a "$EXE_PATH" >/dev/null 2>&1 || true
else
  env -u ELECTRON_RUN_AS_NODE open -a "Antigravity" >/dev/null 2>&1 || true
fi`
      : `if [ -n "$EXE_PATH" ] && [ -x "$EXE_PATH" ]; then
  env -u ELECTRON_RUN_AS_NODE nohup "$EXE_PATH" >/dev/null 2>&1 &
elif command -v antigravity >/dev/null 2>&1; then
  env -u ELECTRON_RUN_AS_NODE nohup antigravity >/dev/null 2>&1 &
fi`;

  return `#!/bin/sh
set -u
LOG_PATH=${shQuote(logPath)}
RESULT_PATH=${shQuote(resultPath)}
INTEGRATION_DIR=${shQuote(integrationDir)}
EXE_PATH=${shQuote(exePath || '')}
NODE_BIN=${shQuote(nodePath)}
MODE=${shQuote(mode)}${backupEnvLine}

sleep 1.5
printf '=== AGY Bifrost %s started %s ===\\n' "$MODE" "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" > "$LOG_PATH"

if [ ! -d "$INTEGRATION_DIR" ]; then
  printf 'ERROR: integration directory not found: %s\\n' "$INTEGRATION_DIR" >> "$LOG_PATH"
  "$NODE_BIN" -e '
const fs = require("node:fs");
const [mode, logPath, resultPath] = process.argv.slice(1);
fs.writeFileSync(resultPath, JSON.stringify({
  mode,
  ok: false,
  exitCode: 1,
  finishedAt: new Date().toISOString(),
  message: "integration directory not found",
}, null, 2), "utf8");
' "$MODE" "$LOG_PATH" "$RESULT_PATH"
  exit 1
fi

# 1. Gracefully close Antigravity
${quitBlock}
sleep 0.5

# 2. Execute deploy / restore
if cd "$INTEGRATION_DIR"; then
  "$NODE_BIN" scripts/deploy.mjs${deployFlag} >> "$LOG_PATH" 2>&1
  EXIT_CODE=$?
else
  printf 'ERROR: failed to cd into %s\\n' "$INTEGRATION_DIR" >> "$LOG_PATH"
  EXIT_CODE=1
fi

# 3. Write structured JSON result via Node (safe against quotes/newlines)
"$NODE_BIN" -e '
const fs = require("node:fs");
const [mode, codeStr, logPath, resultPath] = process.argv.slice(1);
const exitCode = Number(codeStr) || 0;
let tail = "";
try {
  const lines = fs.readFileSync(logPath, "utf8").split(/\\r?\\n/).filter(Boolean);
  tail = lines.slice(-3).join(" | ");
} catch {}
fs.writeFileSync(resultPath, JSON.stringify({
  mode,
  ok: exitCode === 0,
  exitCode,
  finishedAt: new Date().toISOString(),
  message: tail,
}, null, 2), "utf8");
' "$MODE" "$EXIT_CODE" "$LOG_PATH" "$RESULT_PATH"

# 4. Relaunch Antigravity
${relaunchBlock}
`;
}

export async function scheduleDetachedPatchOp(repoRoot, mode, options = {}) {
  if (mode !== 'deploy' && mode !== 'restore') {
    return { started: false, error: `不支持的操作模式：${mode}` };
  }
  if (!options.confirm) {
    return { started: false, error: '需要明确确认（confirm: true）后才能关闭并重启 Antigravity。' };
  }

  const dataDir = options.dataDir || resolveDataDir();
  const integrationDir = path.join(repoRoot, 'api_model_integration');

  if (mode === 'deploy' && options.pullFirst) {
    const pullRes = await pullAndBuild(repoRoot);
    if (!pullRes.ok) {
      return { started: false, step: pullRes.step, error: pullRes.error };
    }
  }

  const deployBackupEnv = resolveDeployBackupEnv(dataDir);
  const backupDir = deployBackupEnv.ANTIGRAVITY_PATCH_BACKUP_DIR;

  if (mode === 'deploy') {
    const checkRes = await runCmd(process.execPath, ['scripts/deploy.mjs', '--check'], {
      cwd: integrationDir,
      timeout: 15000,
      env: deployBackupEnv,
    });
    if (!checkRes.ok) {
      return {
        started: false,
        step: 'preflight',
        error: `预检未通过，未关闭 Antigravity：${(checkRes.stderr || checkRes.stdout).trim()}`,
      };
    }
  } else {
    const backupDir = path.join(dataDir, 'patch-backups');
    if (!fs.existsSync(backupDir) || fs.readdirSync(backupDir).length === 0) {
      return { started: false, step: 'backup', error: '未找到原始备份文件，无法执行还原。' };
    }
  }

  const opsDir = resolveOpsDir(dataDir);
  fs.mkdirSync(opsDir, { recursive: true });
  const logPath = path.join(opsDir, 'last-op.log');
  const resultPath = path.join(opsDir, 'last-op.json');
  const resourcesDir = resolveAntigravityResourcesDir();
  const exePath = resolveAntigravityExecutable();

  if (process.platform === 'win32') {
    const scriptPath = path.join(opsDir, 'run-op.ps1');
    const script = buildWindowsHelperScript({
      mode,
      integrationDir,
      resourcesDir,
      exePath,
      logPath,
      resultPath,
      nodePath: process.execPath,
      backupDir,
    });
    fs.writeFileSync(scriptPath, script, 'utf8');
    const launch = await launchWindowsDetachedScript(scriptPath);
    if (!launch.ok) {
      return { started: false, step: 'launch', error: `启动后台部署脚本失败：${launch.error}` };
    }
    return { started: true, mode, pid: launch.pid, logPath, resultPath };
  }

  if (process.platform === 'darwin' || process.platform === 'linux') {
    const scriptPath = path.join(opsDir, 'run-op.sh');
    const script = buildPosixHelperScript({
      platform: process.platform,
      mode,
      integrationDir,
      exePath,
      logPath,
      resultPath,
      nodePath: process.execPath,
      backupDir,
    });
    fs.writeFileSync(scriptPath, script, { encoding: 'utf8', mode: 0o700 });
    fs.chmodSync(scriptPath, 0o700);
    const child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' });
    child.unref();
    return { started: true, mode, logPath, resultPath };
  }

  return { started: false, error: '当前平台暂未提供自动重启辅助脚本，请关闭 Antigravity 后手动执行 deploy.mjs。' };
}

export function readRecentProxyLogs(maxLines = 80) {
  const limit = Math.max(10, Math.min(300, Number(maxLines) || 80));
  const candidates =
    process.platform === 'win32'
      ? [path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Antigravity', 'logs', 'main.log')]
      : process.platform === 'darwin'
        ? [path.join(os.homedir(), 'Library', 'Logs', 'Antigravity', 'main.log')]
        : [path.join(os.homedir(), '.config', 'Antigravity', 'logs', 'main.log')];
  const logFile = candidates.find((p) => fs.existsSync(p));
  if (!logFile) {
    return { ok: true, logFile: null, lines: [] };
  }
  try {
    const stat = fs.statSync(logFile);
    const readBytes = Math.min(stat.size, 256 * 1024);
    const fd = fs.openSync(logFile, 'r');
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
    fs.closeSync(fd);
    const allLines = buf.toString('utf8').split(/\r?\n/);
    const filtered = allLines
      .filter((line) => line.includes('[Proxy]') || line.includes('[Model Patch]') || line.includes('[Bifrost]'))
      .slice(-limit)
      .map(redactLogLine);
    return { ok: true, logFile, lines: filtered };
  } catch (err) {
    return { ok: false, logFile, lines: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export function openConfigFolder(dataDir = resolveDataDir()) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (process.platform === 'win32') {
      const child = spawn('explorer.exe', [dataDir], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [dataDir], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [dataDir], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    return { ok: true, path: dataDir };
  } catch (err) {
    return { ok: false, path: dataDir, error: err instanceof Error ? err.message : String(err) };
  }
}
