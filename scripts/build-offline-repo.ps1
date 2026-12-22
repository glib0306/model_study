<#
.SYNOPSIS
  Build the MARS offline package repository on a machine WITH internet access.
.DESCRIPTION
  Fills <OutDir> with everything `install-offline.ps1` needs, then writes a
  SHA-256 manifest of every file (SRS sections 72 and 75, NFR-031):
    node-packages\npm-cache\     npm cache populated from the committed lockfiles
    node-packages\*.package-lock.json
    python-wheels\<env>\         wheels for each ai-engine\requirements\<env>.txt (Python 3.7, win_amd64)
    manifest.sha256              "<hash>  <relative path>" per line
  Installers for Node.js, Python, MySQL, the NVIDIA driver, CUDA and cuDNN are
  large and licence-bound; copy them into runtimes\ and cuda-installers\ by hand
  and re-run with -ManifestOnly to hash them.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-offline-repo.ps1 -OutDir E:\MARS-offline
#>
param(
  [Parameter(Mandatory = $true)][string]$OutDir,
  [switch]$ManifestOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path

if (-not $ManifestOnly) {
  $cache = Join-Path $OutDir 'node-packages\npm-cache'
  New-Item -ItemType Directory -Force -Path $cache | Out-Null
  foreach ($app in @('backend', 'frontend')) {
    $dir = Join-Path $root $app
    if (-not (Test-Path (Join-Path $dir 'package-lock.json'))) { throw "$app\package-lock.json is missing; run npm install there first" }
    Write-Host "Caching npm packages for $app ..."
    Push-Location $dir
    try {
      # A throwaway copy keeps the real node_modules untouched.
      $tmp = Join-Path $env:TEMP ("mars-npm-" + [guid]::NewGuid())
      New-Item -ItemType Directory -Path $tmp | Out-Null
      Copy-Item package.json, package-lock.json $tmp
      Push-Location $tmp
      try {
        & npm ci --cache $cache --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed for $app" }
      } finally { Pop-Location; Remove-Item -Recurse -Force $tmp }
      Copy-Item package-lock.json (Join-Path $OutDir "node-packages\$app.package-lock.json") -Force
    } finally { Pop-Location }
  }

  $reqDir = Join-Path $root 'ai-engine\requirements'
  if (Test-Path $reqDir) {
    foreach ($req in Get-ChildItem $reqDir -Filter *.txt) {
      $envName = [IO.Path]::GetFileNameWithoutExtension($req.Name)
      $dest = Join-Path $OutDir "python-wheels\$envName"
      New-Item -ItemType Directory -Force -Path $dest | Out-Null
      Write-Host "Downloading wheels for $envName ..."
      & py -3.7 -m pip download -r $req.FullName -d $dest --only-binary=:all: --platform win_amd64 --python-version 37 --implementation cp
      if ($LASTEXITCODE -ne 0) { throw "pip download failed for $envName" }
    }
  }
}

Write-Host 'Hashing files ...'
$manifest = Join-Path $OutDir 'manifest.sha256'
$lines = Get-ChildItem -Path $OutDir -Recurse -File |
  Where-Object { $_.FullName -ne $manifest } |
  Sort-Object FullName |
  ForEach-Object {
    $rel = $_.FullName.Substring($OutDir.Length + 1).Replace('\', '/')
    '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLower(), $rel
  }
[IO.File]::WriteAllLines($manifest, [string[]]$lines)
Write-Host ('{0} files hashed into {1}' -f $lines.Count, $manifest)
