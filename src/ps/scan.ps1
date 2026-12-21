# 掃描：記憶體、磁碟、快取目標大小、可考慮關閉的背景程序
$out = @{
  elevated  = (Test-IsElevated)
  memory    = $null
  volumes   = @()
  targets   = @()
  processes = @()
  running   = @()
  errors    = @()
}

try { $out.memory = Get-MemorySnapshot } catch { $out.errors += ('memory: ' + $_.Exception.Message) }

try {
  $vols = @()
  foreach ($d in (Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction SilentlyContinue)) {
    if (-not $d.Size) { continue }
    $vols += @{
      drive   = [string]$d.DeviceID
      label   = [string]$d.VolumeName
      fs      = [string]$d.FileSystem
      totalGB = [math]::Round([double]$d.Size / 1GB, 1)
      freeGB  = [math]::Round([double]$d.FreeSpace / 1GB, 1)
    }
  }
  $out.volumes = @($vols)
} catch { $out.errors += ('volumes: ' + $_.Exception.Message) }

# 快取目標大小
try {
  $targets = @()
  foreach ($t in @($script:Spec.targets)) {
    if (-not $t) { continue }
    $bytes = [long]0
    $files = 0
    $anyExists = $false
    $kind = 'dir'
    if ($t.kind) { $kind = [string]$t.kind }
    foreach ($p in @($t.paths)) {
      if (-not $p) { continue }
      if ($kind -eq 'glob') {
        $leaf = Split-Path -Leaf ([string]$p)
        $dir = Split-Path -Parent ([string]$p)
        try {
          if ([System.IO.Directory]::Exists($dir)) {
            $anyExists = $true
            foreach ($fi in ([System.IO.DirectoryInfo]::new($dir)).EnumerateFiles($leaf)) {
              $files++
              try { $bytes += $fi.Length } catch { }
            }
          }
        } catch { }
        continue
      }
      $st = Get-TreeStats -Root $p
      if ($st.exists) { $anyExists = $true }
      $bytes += [long]$st.bytes
      $files += [int]$st.files
    }
    $targets += @{ id = [string]$t.id; exists = $anyExists; bytes = $bytes; files = $files }
  }
  $out.targets = @($targets)
} catch { $out.errors += ('targets: ' + $_.Exception.Message) }

# 背景程序候選（只列出「使用者安裝、目前沒有前景視窗、不在保護清單」的程序）
try {
  $policy = $script:Spec.processPolicy
  if ($policy) {
    $deny = @{}
    foreach ($n in @($policy.denyNames)) { $deny[$n.ToLowerInvariant()] = $true }
    $patterns = @($policy.denyPatterns | ForEach-Object { $_.ToLowerInvariant() })
    $allowedRoots = @($policy.allowedRoots)
    $selfNames = @($policy.selfNames | ForEach-Object { $_.ToLowerInvariant() })
    $selfPid = [int]$policy.selfPid
    $minWs = [int]$policy.minWsMB
    $mySession = (Get-Process -Id $PID).SessionId

    $list = @()
    foreach ($p in (Get-Process -ErrorAction SilentlyContinue)) {
      try {
        if ($p.Id -eq $selfPid) { continue }
        if ($p.Id -le 4) { continue }
        if ($p.SessionId -ne $mySession) { continue }
        $wsMB = [math]::Round($p.WorkingSet64 / 1MB, 1)
        if ($wsMB -lt $minWs) { continue }
        try { if ($p.MainWindowHandle -ne [IntPtr]::Zero) { continue } } catch { }
        $exe = $null
        try { $exe = $p.Path } catch { continue }
        if ([string]::IsNullOrWhiteSpace($exe)) { continue }
        $name = $p.ProcessName.ToLowerInvariant()
        if ($selfNames -contains $name) { continue }
        if ($deny.ContainsKey($name)) { continue }
        $blocked = $false
        foreach ($pat in $patterns) { if ($name -like $pat) { $blocked = $true; break } }
        if ($blocked) { continue }
        if (-not (Test-PathUnderRoots -FullPath $exe -Roots $allowedRoots)) { continue }
        $started = $null
        try { $started = $p.StartTime.ToUniversalTime().ToString('o') } catch { }
        $list += @{
          pid     = [int]$p.Id
          name    = [string]$p.ProcessName
          exe     = [string]$exe
          wsMB    = [double]$wsMB
          started = $started
        }
      } catch { }
    }
    $out.processes = @($list | Sort-Object { $_.wsMB } -Descending)
  }
} catch { $out.errors += ('processes: ' + $_.Exception.Message) }

# 監看指定程序是否正在執行（例如瀏覽器，用來決定能否清理其快取）
try {
  foreach ($wn in @($script:Spec.watchProcesses)) {
    if (-not $wn) { continue }
    $base = [System.IO.Path]::GetFileNameWithoutExtension([string]$wn)
    $found = @(Get-Process -Name $base -ErrorAction SilentlyContinue)
    if ($found.Count -gt 0) { $out.running += [string]$wn }
  }
} catch { }

Send-Result $out
