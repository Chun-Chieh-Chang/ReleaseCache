# 終止背景程序：執行前重新驗證 PID / 名稱 / 路徑 / 啟動時間，並再次套用保護規則
$policy = $script:Spec.processPolicy
$deny = @{}
foreach ($n in @($policy.denyNames)) { $deny[$n.ToLowerInvariant()] = $true }
$patterns = @($policy.denyPatterns | ForEach-Object { $_.ToLowerInvariant() })
$selfNames = @($policy.selfNames | ForEach-Object { $_.ToLowerInvariant() })
$allowedRoots = @($policy.allowedRoots)
# 系統目錄清單由主程序的 policy 帶入（正式流程為 SystemRoot / windir）；測試可傳入空陣列
$systemRoots = @($env:SystemRoot, $env:windir)
if ($null -ne $policy.systemRoots) { $systemRoots = @($policy.systemRoots) }
$selfPid = [int]$policy.selfPid
$gracefulTimeoutMs = 2500
if ($null -ne $script:Spec.gracefulTimeoutMs) { $gracefulTimeoutMs = [int]$script:Spec.gracefulTimeoutMs }
$results = @()

foreach ($t in @($script:Spec.targets)) {
  if (-not $t) { continue }
  $pidNum = [int]$t.pid
  $name = [string]$t.name
  $exe = [string]$t.exe
  $r = @{ pid = $pidNum; name = $name; ok = $false; reason = ''; freedMB = 0.0; method = '' }

  try {
    if ($pidNum -le 4 -or $pidNum -eq $selfPid) { $r.reason = 'protected'; $results += $r; continue }
    $p = Get-Process -Id $pidNum -ErrorAction SilentlyContinue
    if (-not $p) { $r.reason = 'not-running'; $results += $r; continue }
    if ($p.ProcessName -ne $name) { $r.reason = 'identity-changed'; $results += $r; continue }
    $liveExe = $null
    try { $liveExe = $p.Path } catch { }
    if (-not $liveExe -or -not $liveExe.Equals($exe, [System.StringComparison]::OrdinalIgnoreCase)) { $r.reason = 'identity-changed'; $results += $r; continue }
    if ($t.started) {
      try {
        $liveStart = $p.StartTime.ToUniversalTime()
        $wantStart = [DateTime]::Parse([string]$t.started, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
        if ([math]::Abs(($liveStart - $wantStart).TotalSeconds) -gt 2) { $r.reason = 'identity-changed'; $results += $r; continue }
      } catch { }
    }
    $lname = $p.ProcessName.ToLowerInvariant()
    if ($selfNames -contains $lname) { $r.reason = 'protected'; $results += $r; continue }
    if ($deny.ContainsKey($lname)) { $r.reason = 'protected'; $results += $r; continue }
    $blocked = $false
    foreach ($pat in $patterns) { if ($lname -like $pat) { $blocked = $true; break } }
    if ($blocked) { $r.reason = 'protected'; $results += $r; continue }
    if (-not (Test-PathUnderRoots -FullPath $liveExe -Roots $allowedRoots)) { $r.reason = 'outside-allowed-roots'; $results += $r; continue }
    if (Test-PathUnderRoots -FullPath $liveExe -Roots $systemRoots) { $r.reason = 'system-path'; $results += $r; continue }

    $wsBefore = [math]::Round($p.WorkingSet64 / 1MB, 1)

    # 先嘗試正常關閉（送出 WM_CLOSE 給主視窗），讓程式有機會儲存資料；逾時才強制終止
    $closedGracefully = $false
    try {
      if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
        if ($p.CloseMainWindow()) {
          $deadline = (Get-Date).AddMilliseconds($gracefulTimeoutMs)
          while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 150
            $still = $null
            try { $still = Get-Process -Id $pidNum -ErrorAction SilentlyContinue } catch { }
            if (-not $still) { $closedGracefully = $true; break }
          }
        }
      }
    } catch { }

    if ($closedGracefully) {
      $r.ok = $true
      $r.method = 'close-window'
      $r.freedMB = $wsBefore
      Send-Log -Message ("已正常關閉 {0} (PID {1})，約釋放 {2} MB" -f $name, $pidNum, $wsBefore)
    } else {
      Stop-Process -Id $pidNum -Force -ErrorAction Stop
      Start-Sleep -Milliseconds 400
      $still = $null
      try { $still = Get-Process -Id $pidNum -ErrorAction SilentlyContinue } catch { }
      if ($still) {
        $r.reason = 'still-running'
      } else {
        $r.ok = $true
        $r.method = 'force-kill'
        $r.freedMB = $wsBefore
        Send-Log -Message ("已強制結束 {0} (PID {1})，約釋放 {2} MB" -f $name, $pidNum, $wsBefore)
      }
    }
  } catch [System.Management.Automation.ItemNotFoundException] {
    $r.ok = $true
    $r.reason = 'already-exited'
  } catch {
    $r.reason = 'failed'
    $r.error = $_.Exception.Message
  }
  $results += $r
}

Send-Result @{ ok = $true; items = @($results) }
