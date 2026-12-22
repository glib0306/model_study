<#
.SYNOPSIS
  MARS pre-installation check (SRS section 74, steps 1-4, plus runtime versions).
.DESCRIPTION
  Checks the workstation against the MARS target profile and prints PASS / WARN / FAIL
  for each item. Writes a JSON report next to this script (or to -ReportPath).
  Runs on Windows PowerShell 5.1 with no network access and no admin rights.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\check-hardware.ps1 -InstallDrive D
#>
param(
  [string]$InstallDrive = 'D',
  [int]$MinFreeGB = 200,
  [string]$ReportPath = ''
)

$ErrorActionPreference = 'Stop'
$results = New-Object System.Collections.ArrayList

function Add-Result([string]$Item, [string]$Status, [string]$Detail) {
  [void]$results.Add([pscustomobject]@{ item = $Item; status = $Status; detail = $Detail })
  $color = @{ PASS = 'Green'; WARN = 'Yellow'; FAIL = 'Red'; INFO = 'Gray' }[$Status]
  Write-Host ('[{0}] {1}: {2}' -f $Status, $Item, $Detail) -ForegroundColor $color
}

# 1. Windows architecture
$os = Get-CimInstance Win32_OperatingSystem
if ($os.OSArchitecture -match '64') {
  $status = if ($os.Caption -match 'Windows 10') { 'PASS' } else { 'WARN' }
  Add-Result 'Operating system' $status ('{0} {1} build {2}' -f $os.Caption, $os.OSArchitecture, $os.BuildNumber)
} else {
  Add-Result 'Operating system' 'FAIL' ('{0} is not 64-bit' -f $os.Caption)
}

# 2. CPU
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cpuStatus = if ($cpu.Name -match 'E-2176G') { 'PASS' } else { 'WARN' }
Add-Result 'CPU' $cpuStatus ('{0}; {1} cores / {2} threads' -f $cpu.Name.Trim(), $cpu.NumberOfCores, $cpu.NumberOfLogicalProcessors)
if ($cpu.NumberOfLogicalProcessors -lt 12) { Add-Result 'CPU threads' 'WARN' 'Fewer than the 12 logical threads the resource plan assumes' }

# 3. GPU
$gpus = Get-CimInstance Win32_VideoController
$nvidia = $gpus | Where-Object { $_.Name -match 'NVIDIA' }
if ($nvidia) {
  $g = $nvidia | Select-Object -First 1
  $gStatus = if ($g.Name -match 'P1000') { 'PASS' } else { 'WARN' }
  Add-Result 'GPU' $gStatus ('{0}, driver {1}' -f $g.Name, $g.DriverVersion)
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if (-not $smi) {
    $candidate = Join-Path $env:ProgramFiles 'NVIDIA Corporation\NVSMI\nvidia-smi.exe'
    if (Test-Path $candidate) { $smi = Get-Item $candidate }
  }
  if ($smi) {
    $q = & $smi.Source --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader 2>$null
    if (-not $q) { $q = & $smi.Source --query-gpu=name,memory.total,driver_version --format=csv,noheader 2>$null }
    Add-Result 'nvidia-smi' 'PASS' ($q -join '; ')
  } else {
    Add-Result 'nvidia-smi' 'WARN' 'Not found. GPU monitoring (HRS-008, HRS-009) needs the NVIDIA driver tools.'
  }
} else {
  Add-Result 'GPU' 'WARN' 'No NVIDIA GPU found. MARS will run CPU-only (HRS-005).'
}

# RAM
$ramGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
$ramStatus = if ($ramGB -ge 31) { 'PASS' } elseif ($ramGB -ge 16) { 'WARN' } else { 'FAIL' }
Add-Result 'System memory' $ramStatus ('{0} GB' -f $ramGB)

# 4. Disk
$drive = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='{0}:'" -f $InstallDrive.TrimEnd(':'))
if ($drive) {
  $freeGB = [math]::Round($drive.FreeSpace / 1GB, 1)
  $dStatus = if ($freeGB -ge $MinFreeGB) { 'PASS' } else { 'FAIL' }
  Add-Result ('Disk {0}:' -f $InstallDrive) $dStatus ('{0} GB free of {1} GB (need {2} GB)' -f $freeGB, [math]::Round($drive.Size / 1GB), $MinFreeGB)
  try {
    $part = Get-Partition -DriveLetter $InstallDrive.TrimEnd(':') -ErrorAction Stop
    $media = (Get-PhysicalDisk | Where-Object { $_.DeviceId -eq [string]$part.DiskNumber }).MediaType
    $mStatus = if ($media -eq 'SSD') { 'PASS' } elseif ($media -eq 'HDD') { 'WARN' } else { 'INFO' }
    Add-Result 'Disk type' $mStatus ([string]$media)
  } catch {
    Add-Result 'Disk type' 'INFO' 'Could not determine (needs the Storage module)'
  }
} else {
  Add-Result ('Disk {0}:' -f $InstallDrive) 'FAIL' 'Drive not found'
}

# Runtimes pinned by the SRS
function Get-Version([string]$Exe, [string[]]$VersionArgs) {
  $cmd = Get-Command $Exe -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  try { return ((& $cmd.Source @VersionArgs 2>&1) | Out-String).Trim() } catch { return $null }
}
$node = Get-Version 'node' @('-v')
if ($node -match '^v12\.(\d+)') {
  $nodeStatus = if ([int]$Matches[1] -ge 22) { 'PASS' } else { 'FAIL' }
  Add-Result 'Node.js' $nodeStatus ('{0} (Next.js 12 needs 12.22 or newer)' -f $node)
} elseif ($node) { Add-Result 'Node.js' 'WARN' ('{0}; the SRS pins 12.x' -f $node) } else { Add-Result 'Node.js' 'FAIL' 'Not installed' }

$py = Get-Version 'py' @('-3.7', '--version')
if (-not $py) { $py = Get-Version 'python' @('--version') }
if ($py -match 'Python 3\.7') { Add-Result 'Python' 'PASS' $py }
elseif ($py) { Add-Result 'Python' 'WARN' ('{0}; the SRS pins 3.7' -f $py) } else { Add-Result 'Python' 'FAIL' 'Not installed' }

$mysql = Get-Version 'mysql' @('--version')
if ($mysql) { Add-Result 'MySQL client' 'INFO' $mysql } else { Add-Result 'MySQL client' 'WARN' 'mysql.exe not on PATH' }

$fails = @($results | Where-Object { $_.status -eq 'FAIL' }).Count
$warns = @($results | Where-Object { $_.status -eq 'WARN' }).Count
if (-not $ReportPath) { $ReportPath = Join-Path $PSScriptRoot 'hardware-report.json' }
[pscustomobject]@{
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  computer = $env:COMPUTERNAME
  failures = $fails
  warnings = $warns
  results = $results
} | ConvertTo-Json -Depth 4 | Out-File -FilePath $ReportPath -Encoding utf8

Write-Host ''
Write-Host ('{0} failure(s), {1} warning(s). Report: {2}' -f $fails, $warns, $ReportPath)
if ($fails -gt 0) { exit 1 }
