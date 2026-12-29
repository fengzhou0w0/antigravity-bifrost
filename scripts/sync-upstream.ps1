param(
  [switch]$Merge,
  [string]$UpstreamRemote = "upstream",
  [string]$UpstreamBranch = "main"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$remoteUrl = git remote get-url $UpstreamRemote 2>$null
if (-not $remoteUrl) {
  Write-Error "Upstream remote '$UpstreamRemote' not found. Add it with: git remote add upstream https://github.com/Luofeng-Cloud/antigravity-api-patch.git"
  exit 1
}

Write-Host "==> Fetching $UpstreamRemote/$UpstreamBranch ($remoteUrl)..." -ForegroundColor Cyan
git fetch $UpstreamRemote $UpstreamBranch
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$incoming = git log "HEAD..$UpstreamRemote/$UpstreamBranch" --oneline
if (-not $incoming) {
  Write-Host "Already up to date with $UpstreamRemote/$UpstreamBranch." -ForegroundColor Green
  exit 0
}

Write-Host "==> Incoming commits from $UpstreamRemote/${UpstreamBranch}:" -ForegroundColor Yellow
$incoming | ForEach-Object { Write-Host "  $_" }

if (-not $Merge) {
  Write-Host "`nRun again with -Merge to merge these upstream commits (pruned paths will be re-checked)." -ForegroundColor Cyan
  exit 0
}

$dirty = git status --short
if ($dirty) {
  Write-Error "Working tree is dirty. Commit or stash changes before merging upstream."
  exit 2
}

Write-Host "==> Merging $UpstreamRemote/$UpstreamBranch..." -ForegroundColor Cyan
git merge --no-ff --no-commit "$UpstreamRemote/$UpstreamBranch"

# Ensure downstream-pruned paths remain deleted after upstream merges.
$prunedPaths = @(
  "api_model_integration/theme-patch",
  "api_model_integration/src/browserTranslate.ts",
  "api_model_integration/src/__tests__/browser-translate.test.ts",
  "api_model_integration/src/__tests__/orchestrator-executor-menu.test.ts",
  "api_model_integration/src/proxy/cloudCodeRouting.ts",
  "api_model_integration/src/__tests__/cloudCodeRouting.test.ts",
  "api_model_integration/src/__tests__/cloudCodeDiscovery.test.ts",
  "api_model_integration/src/main.ts",
  "api_model_integration/src/languageServer.ts",
  "api_model_integration/src/preload.ts",
  "api_model_integration/src/ipcHandlers.ts",
  "api_model_integration/src/menu.ts",
  "api_model_integration/src/tray.ts",
  "api_model_integration/src/updater.ts",
  "api_model_integration/src/loadingOverlay.ts",
  "api_model_integration/src/keybindings.ts",
  "api_model_integration/src/customScheme.ts",
  "api_model_integration/src/storage.ts",
  "api_model_integration/src/paths.ts",
  "api_model_integration/src/utils.ts",
  "api_model_integration/src/constants.ts",
  "api_model_integration/src/services/settingsService.ts",
  "api_model_integration/src/__tests__/ipc-compatibility.test.ts",
  "api_model_integration/src/__tests__/language-server-startup.test.ts"
)
foreach ($p in $prunedPaths) {
  if (Test-Path $p) {
    git rm -rf --ignore-unmatch $p | Out-Null
    Write-Host "  Kept pruned: $p" -ForegroundColor DarkGray
  }
}

Write-Host "`n==> Merge staged. Next steps:" -ForegroundColor Cyan
Write-Host "  1. Resolve any conflicts (check git status)."
Write-Host "  2. cd api_model_integration && npm run build && npm test"
Write-Host "  3. git commit"
