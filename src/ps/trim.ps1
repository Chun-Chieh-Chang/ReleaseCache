# 修剪使用者工作集（EmptyWorkingSet）：只處理目前工作階段、非保護清單、非自身的程序；
# 預設跳過擁有可見視窗（含前景應用程式）的程序，避免造成使用者正在操作的程式卡頓。
$policy = $script:Spec.processPolicy
$deny = @{}
foreach ($n in @($policy.denyNames)) { $deny[$n.ToLowerInvariant()] = $true }
$patterns = @($policy.denyPatterns | ForEach-Object { $_.ToLowerInvariant() })
$selfNames = @($policy.selfNames | ForEach-Object { $_.ToLowerInvariant() })
$minWsMB = 30
if ($null -ne $script:Spec.minWsMB) { $minWsMB = [int]$script:Spec.minWsMB }
$selfPid = [int]$policy.selfPid
$skipForeground = $true
if ($null -ne $script:Spec.skipForeground) { $skipForeground = [bool]$script:Spec.skipForeground }
$dryRun = $false
if ($null -ne $script:Spec.dryRun) { $dryRun = [bool]$script:Spec.dryRun }

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WsTrim {
  [DllImport("psapi.dll", SetLastError = true)] public static extern bool EmptyWorkingSet(IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr h);
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static bool Trim(int pid) {
    IntPtr h = OpenProcess(0x0400 | 0x0100, false, pid);
    if (h == IntPtr.Zero) { return false; }
    try { return EmptyWorkingSet(h); } finally { CloseHandle(h); }
  }
  public static int[] GetVisibleWindowPids() {
    HashSet<int> set = new HashSet<int>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (IsWindowVisible(h)) {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        if (pid != 0) { set.Add((int)pid); }
      }
      return true;
    }, IntPtr.Zero);
    int[] arr = new int[set.Count];
    set.CopyTo(arr);
    return arr;
  }
}
"@

$before = $null
$after = $null
try { $before = Get-MemorySnapshot } catch { }

$mySession = (Get-Process -Id $PID).SessionId
$trimmed = @()
$failed = 0

$candidates = @()
foreach ($p in (Get-Process -ErrorAction SilentlyContinue)) {
  try {
    if ($p.Id -le 4 -or $p.Id -eq $selfPid) { continue }
    if ($p.SessionId -ne $mySession) { continue }
    $ws = [math]::Round($p.WorkingSet64 / 1MB, 1)
    if ($ws -lt $minWsMB) { continue }
    $lname = $p.ProcessName.ToLowerInvariant()
    if ($selfNames -contains $lname) { continue }
    if ($deny.ContainsKey($lname)) { continue }
    $blocked = $false
    foreach ($pat in $patterns) { if ($lname -like $pat) { $blocked = $true; break } }
    if ($blocked) { continue }
    $candidates += @{ proc = $p; ws = $ws }
  } catch { }
}

# 找出擁有可見頂層視窗的程序（包含前景應用程式、瀏覽器與最小化的視窗）
$fgPids = @{}
$fgFailed = $false
if ($skipForeground) {
  try {
    foreach ($fgPid in [WsTrim]::GetVisibleWindowPids()) { $fgPids[[int]$fgPid] = $true }
  } catch { $fgFailed = $true }
}

if ($fgFailed) {
  Send-Log -Message '無法列舉可見視窗，為安全起見取消本次記憶體修剪' -Level 'warn'
  Send-Result @{
    ok                     = $false
    error                  = 'cannot-detect-foreground'
    trimmed                = @()
    trimmedCount           = 0
    wsBeforeMB             = 0.0
    wsAfterMB              = 0.0
    failed                 = 0
    skippedForeground      = @()
    skippedForegroundCount = 0
    before                 = $before
    after                  = $null
  }
  return
}

$toTrim = @()
$skippedForeground = @()
foreach ($c in $candidates) {
  if ($skipForeground -and $fgPids.ContainsKey([int]$c.proc.Id)) {
    $skippedForeground += @{ pid = [int]$c.proc.Id; name = [string]$c.proc.ProcessName; wsMB = [double]$c.ws }
  } else {
    $toTrim += $c
  }
}

Send-Log -Message ("找到 {0} 個可修剪的背景程序（工作集 >= {1} MB）；跳過 {2} 個有可見視窗的程序" -f $toTrim.Count, $minWsMB, $skippedForeground.Count)

if ($dryRun) {
  Send-Result @{
    ok                     = $true
    dryRun                 = $true
    candidates             = @($toTrim | ForEach-Object { @{ pid = [int]$_.proc.Id; name = [string]$_.proc.ProcessName; wsMB = [double]$_.ws } } | Sort-Object { $_.wsMB } -Descending)
    candidateCount         = $toTrim.Count
    trimmed                = @()
    trimmedCount           = 0
    wsBeforeMB             = 0.0
    wsAfterMB              = 0.0
    failed                 = 0
    skippedForeground      = @($skippedForeground | Sort-Object { $_.wsMB } -Descending)
    skippedForegroundCount = $skippedForeground.Count
    before                 = $before
    after                  = $null
  }
  return
}

foreach ($c in $toTrim) {
  $p = $c.proc
  try {
    $ok = [WsTrim]::Trim($p.Id)
    if (-not $ok) { $failed++; continue }
    $p.Refresh()
    $wsAfter = [math]::Round($p.WorkingSet64 / 1MB, 1)
    $trimmed += @{ pid = [int]$p.Id; name = [string]$p.ProcessName; beforeMB = [double]$c.ws; afterMB = [double]$wsAfter }
  } catch { }
}

Start-Sleep -Milliseconds 300
try { $after = Get-MemorySnapshot } catch { }

$sumBefore = 0.0
$sumAfter = 0.0
foreach ($t in $trimmed) { $sumBefore += $t.beforeMB; $sumAfter += $t.afterMB }

Send-Log -Message ("已修剪 {0} 個背景程序，工作集合計 {1} MB -> {2} MB" -f $trimmed.Count, [math]::Round($sumBefore, 1), [math]::Round($sumAfter, 1))

Send-Result @{
  ok                     = $true
  dryRun                 = $false
  trimmed                = @($trimmed | Sort-Object { $_.beforeMB } -Descending)
  trimmedCount           = $trimmed.Count
  wsBeforeMB             = [math]::Round($sumBefore, 1)
  wsAfterMB              = [math]::Round($sumAfter, 1)
  failed                 = $failed
  skippedForeground      = @($skippedForeground | Sort-Object { $_.wsMB } -Descending)
  skippedForegroundCount = $skippedForeground.Count
  before                 = $before
  after                  = $after
}
