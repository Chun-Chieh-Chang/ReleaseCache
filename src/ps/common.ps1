$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }
try { $OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

$script:Spec = $null
if ($env:RC_SPEC) {
  try { $script:Spec = $env:RC_SPEC | ConvertFrom-Json } catch { }
}

function Send-Log {
  param([string]$Message, [string]$Level = 'info')
  $payload = @{ t = 'log'; level = $Level; msg = $Message } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine('##LOG##' + $payload)
  [Console]::Out.Flush()
}

function Send-Result {
  param($Object)
  $json = $Object | ConvertTo-Json -Compress -Depth 10
  [Console]::Out.WriteLine('##RESULT##' + $json)
  [Console]::Out.Flush()
}

function Test-IsElevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($id)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

function Get-NormalizedPath {
  param([string]$Path)
  if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
  try { return [System.IO.Path]::GetFullPath($Path) } catch { return $null }
}

function Test-PathUnderRoots {
  param([string]$FullPath, [string[]]$Roots)
  if (-not $FullPath) { return $false }
  $norm = $FullPath.TrimEnd('\')
  foreach ($r in @($Roots)) {
    if ([string]::IsNullOrWhiteSpace($r)) { continue }
    $rr = $null
    try { $rr = [System.IO.Path]::GetFullPath($r).TrimEnd('\') } catch { continue }
    if ($norm.Equals($rr, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($norm.StartsWith($rr + '\', [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

# 絕不允許直接刪除的根目錄（即使被錯誤地放進允許清單）
function Test-ForbiddenRoot {
  param([string]$FullPath)
  $norm = $FullPath.TrimEnd('\')
  if ($norm -match '^[A-Za-z]:$') { return $true }
  $forbidden = @(
    $env:SystemRoot,
    $env:windir,
    $env:ProgramFiles,
    ${env:ProgramFiles(x86)},
    $env:ProgramW6432,
    $env:USERPROFILE,
    $env:LOCALAPPDATA,
    $env:APPDATA,
    $env:ProgramData
  ) | Where-Object { $_ }
  foreach ($f in $forbidden) {
    $ff = $null
    try { $ff = [System.IO.Path]::GetFullPath($f).TrimEnd('\') } catch { continue }
    if ($norm.Equals($ff, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

# 遞迴統計目錄大小（不跟隨 junction / symlink，遇到無權限目錄直接略過）
function Get-TreeStats {
  param([string]$Root, [int]$MaxFiles = 300000)
  $result = @{ exists = $false; files = 0; bytes = [long]0; truncated = $false }
  if ([string]::IsNullOrWhiteSpace($Root)) { return $result }
  try { if (-not [System.IO.Directory]::Exists($Root)) { return $result } } catch { return $result }
  $result.exists = $true
  $files = 0
  $bytes = [long]0
  $stack = [System.Collections.Generic.Stack[string]]::new()
  $stack.Push($Root)
  while ($stack.Count -gt 0) {
    $dir = $stack.Pop()
    try {
      $di = [System.IO.DirectoryInfo]::new($dir)
      foreach ($fi in $di.EnumerateFiles()) {
        $files++
        try { $bytes += $fi.Length } catch { }
        if ($files -ge $MaxFiles) {
          $result.truncated = $true
          $result.files = $files
          $result.bytes = $bytes
          return $result
        }
      }
      foreach ($sub in $di.EnumerateDirectories()) {
        try {
          if (($sub.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
          $stack.Push($sub.FullName)
        } catch { }
      }
    } catch { }
  }
  $result.files = $files
  $result.bytes = $bytes
  return $result
}

function Get-MemorySnapshot {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
  $perf = $null
  try { $perf = Get-CimInstance -ClassName Win32_PerfRawData_PerfOS_Memory -ErrorAction SilentlyContinue } catch { }
  $totalKB = [double]$os.TotalVisibleMemorySize
  $freeKB = [double]$os.FreePhysicalMemory
  $commitTotalKB = [double]$os.TotalVirtualMemorySize
  $commitFreeKB = [double]$os.FreeVirtualMemory
  $standby = [long]0
  if ($perf) {
    try {
      $standby = [long]$perf.StandbyCacheCoreBytes + [long]$perf.StandbyCacheNormalPriorityBytes + [long]$perf.StandbyCacheReserveBytes
    } catch { }
  }
  return @{
    totalMB       = [math]::Round($totalKB / 1024, 1)
    availMB       = [math]::Round($freeKB / 1024, 1)
    usedPct       = if ($totalKB -gt 0) { [math]::Round((1 - ($freeKB / $totalKB)) * 100, 1) } else { 0 }
    standbyMB     = [math]::Round($standby / 1MB, 1)
    commitUsedMB  = [math]::Round(($commitTotalKB - $commitFreeKB) / 1024, 1)
    commitLimitMB = [math]::Round($commitTotalKB / 1024, 1)
  }
}
