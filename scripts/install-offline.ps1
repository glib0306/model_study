<#
.SYNOPSIS
  Install MARS application dependencies from the offline repository, with no network access.
.DESCRIPTION
  1. Verifies every file in <RepoDir> against manifest.sha256 (SRS section 75). Any mismatch stops the install.
  2. Checks the repository lockfiles match the ones in this checkout.
  3. Runs `npm ci --offline` for backend and frontend from the cached packages.
  4. Builds both applications.
  Database setup stays manual: see docs\SETUP.md.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-offline.ps1 -RepoDir E:\MARS-offline
#>
param([Parameter(Mandatory = $true)][string]$RepoDir)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$RepoDir = (Resolve-Path $RepoDir).Path
$manifest = Join-Path $RepoDir 'manifest.sha256'
if (-not (Test-Path $manifest)) { throw "No manifest.sha256 in $RepoDir" }

Write-Host 'Verifying offline repository hashes ...'
$bad = 0
$listed = @{}
foreach ($line in Get-Content $manifest -Encoding UTF8) {
  if (-not $line.Trim()) { continue }
  $hash, $rel = $line -split '  ', 2
  $listed[$rel] = $true
  $path = Join-Path $RepoDir ($rel.Replace('/', '\'))
  if (-not (Test-Path -LiteralPath $path)) { Write-Host "MISSING  $rel" -ForegroundColor Red; $bad++; continue }
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLower()
  if ($actual -ne $hash) { Write-Host "CHANGED  $rel" -ForegroundColor Red; $bad++ }
}
Get-ChildItem -Path $RepoDir -Recurse -File | Where-Object { $_.FullName -ne $manifest } | ForEach-Object {
  $rel = $_.FullName.Substring($RepoDir.Length + 1).Replace('\', '/')
  if (-not $listed.ContainsKey($rel)) { Write-Host "EXTRA    $rel" -ForegroundColor Red; $bad++ }
}
if ($bad -gt 0) { throw "$bad file(s) failed verification. Do not install from this repository." }
Write-Host 'All files match the manifest.' -ForegroundColor Green

$cache = Join-Path $RepoDir 'node-packages\npm-cache'
foreach ($app in @('backend', 'frontend')) {
  $dir = Join-Path $root $app
  $repoLock = Join-Path $RepoDir "node-packages\$app.package-lock.json"
  $localLock = Join-Path $dir 'package-lock.json'
  if ((Get-FileHash $repoLock).Hash -ne (Get-FileHash $localLock).Hash) {
    throw "$app\package-lock.json differs from the offline repository's copy; rebuild the repository for this version"
  }
  Write-Host "Installing $app from the offline cache ..."
  Push-Location $dir
  try {
    & npm ci --offline --cache $cache --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed for $app" }
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "build failed for $app" }
  } finally { Pop-Location }
}
Write-Host 'Application dependencies installed. Next: configure backend\.env, run "npm run migrate" and "npm run create-admin" in backend.' -ForegroundColor Green
