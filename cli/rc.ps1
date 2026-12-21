# ReleaseCache PowerShell CLI wrapper
# 用法：powershell -ExecutionPolicy Bypass -File .\cli\rc.ps1 <指令> [選項]
# 需要 Node.js（與 npm install / npm run pack 相同）；實際邏輯在 cli\rc.js。

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }
try { $OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

function Test-IsElevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($id)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

function Get-FlatArgs {
  param($Items)
  foreach ($item in @($Items)) {
    if ($null -eq $item) { continue }
    if ($item -is [string]) { $item; continue }
    if ($item -is [System.Collections.IEnumerable]) {
      foreach ($sub in $item) {
        if ($null -ne $sub) { [string]$sub }
      }
      continue
    }
    [string]$item
  }
}

function Quote-Arg {
  param([string]$Value)
  if ($Value -eq '') { return '""' }
  if ($Value -notmatch '[\s"]') { return $Value }
  $escaped = $Value -replace '(\\*)"', '$1$1\"'
  $escaped = $escaped -replace '(\\+)$', '$1$1'
  return '"' + $escaped + '"'
}

$raw = @(Get-FlatArgs -Items $args)
$wantAdmin = $false
$rest = New-Object System.Collections.Generic.List[string]
$seenPositional = $false

foreach ($token in $raw) {
  if ($token -ieq '-Admin' -or $token -ieq '--admin' -or $token -ieq '/admin') {
    $wantAdmin = $true
    continue
  }
  if (-not $seenPositional -and $token -notlike '-*' -and $token -ieq 'admin') {
    $wantAdmin = $true
    continue
  }
  if ($token -notlike '-*' -and $token -ne '--') { $seenPositional = $true }
  $rest.Add($token)
}

if ($wantAdmin -and -not (Test-IsElevated)) {
  $exe = $null
  try { $exe = (Get-Process -Id $PID).Path } catch { }
  if (-not $exe) { $exe = Join-Path $PSHOME 'powershell.exe' }

  $argList = New-Object System.Collections.Generic.List[string]
  $argList.Add('-NoProfile')
  $argList.Add('-ExecutionPolicy')
  $argList.Add('Bypass')
  $argList.Add('-File')
  $argList.Add((Quote-Arg $PSCommandPath))
  foreach ($item in $rest) { $argList.Add((Quote-Arg $item)) }

  [Console]::Out.WriteLine('正在以管理員身分重新啟動 ReleaseCache CLI（將出現 UAC 提示）…')
  try {
    $proc = Start-Process -FilePath $exe -Verb RunAs -ArgumentList ($argList -join ' ') -Wait -PassThru -ErrorAction Stop
    if ($null -eq $proc.ExitCode) { exit 0 }
    exit $proc.ExitCode
  } catch {
    [Console]::Error.WriteLine('已取消或無法以管理員身分啟動：' + $_.Exception.Message)
    exit 1
  }
}

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
if (-not $nodeCmd) {
  [Console]::Error.WriteLine('找不到 Node.js（node.exe）。請先安裝 Node.js 20+，或在專案目錄執行 npm install。')
  exit 1
}
$nodePath = $nodeCmd.Source
if (-not $nodePath) { $nodePath = $nodeCmd.Path }

$cliJs = Join-Path $PSScriptRoot 'rc.js'
if (-not (Test-Path -LiteralPath $cliJs)) {
  [Console]::Error.WriteLine('找不到 CLI 主程式：' + $cliJs)
  exit 1
}

$restArray = $rest.ToArray()
$ErrorActionPreference = 'Continue'
& $nodePath $cliJs @restArray
$code = $LASTEXITCODE
if ($null -eq $code) { $code = 0 }
exit $code
