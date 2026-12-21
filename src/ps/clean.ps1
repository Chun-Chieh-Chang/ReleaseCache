# 清理：只刪除 allowlist 根目錄內的檔案；不跟隨 junction/symlink；鎖定中的檔案一律略過
$allowedRoots = @($script:Spec.allowedRoots)
$skipRecentMinutes = 0
if ($null -ne $script:Spec.skipRecentMinutes) { $skipRecentMinutes = [int]$script:Spec.skipRecentMinutes }
$now = [DateTime]::UtcNow
$results = @()
$totalFreed = [long]0
$totalDeleted = 0
$maxPathsPerItem = 5000

function Add-DeletedPath {
  param($Result, [string]$FilePath)
  if ($Result.paths.Count -lt $maxPathsPerItem) {
    $Result.paths.Add($FilePath)
  } else {
    $Result.pathsTruncated = $true
  }
}

function Remove-FileSafe {
  param([string]$FilePath, [bool]$SkipRecent)
  $fi = $null
  try { $fi = [System.IO.FileInfo]::new($FilePath) } catch { return @{ status = 'error' } }
  try { if (-not $fi.Exists) { return @{ status = 'gone' } } } catch { return @{ status = 'error' } }
  if ($SkipRecent -and $skipRecentMinutes -gt 0) {
    try {
      if (($now - $fi.LastWriteTimeUtc).TotalMinutes -lt $skipRecentMinutes) { return @{ status = 'recent' } }
    } catch { }
  }
  $len = [long]0
  try { $len = [long]$fi.Length } catch { }
  try {
    if (($fi.Attributes -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {
      $fi.Attributes = [System.IO.FileAttributes]::Normal
    }
    $fi.Delete()
    return @{ status = 'deleted'; bytes = $len }
  } catch [System.UnauthorizedAccessException] {
    return @{ status = 'locked' }
  } catch [System.IO.IOException] {
    return @{ status = 'locked' }
  } catch {
    return @{ status = 'error' }
  }
}

foreach ($item in @($script:Spec.items)) {
  if (-not $item) { continue }
  $id = [string]$item.id
  $kind = [string]$item.kind
  $r = @{ id = $id; ok = $true; freedBytes = [long]0; deleted = 0; skippedLocked = 0; skippedRecent = 0; skippedOther = 0; violations = @(); errors = @(); paths = [System.Collections.Generic.List[string]]::new(); pathsTruncated = $false }

  if ($kind -eq 'dnscache') {
    try {
      Clear-DnsClientCache -ErrorAction Stop
      Send-Log -Message 'DNS 解析快取已清空'
    } catch {
      $r.ok = $false
      $r.errors += $_.Exception.Message
    }
    $results += $r
    continue
  }

  # glob：只比對「單一目錄」第一層的檔案，目錄需在 allowlist 內（不遞迴、不跟隨連結）
  if ($kind -eq 'glob') {
    foreach ($rawPath in @($item.paths)) {
      $leaf = $null
      $rawDir = $null
      try { $leaf = Split-Path -Leaf ([string]$rawPath); $rawDir = Split-Path -Parent ([string]$rawPath) } catch { continue }
      $dir = Get-NormalizedPath $rawDir
      if (-not $dir -or [string]::IsNullOrWhiteSpace($leaf)) { continue }
      if (-not (Test-PathUnderRoots -FullPath $dir -Roots $allowedRoots) -or (Test-ForbiddenRoot -FullPath $dir)) {
        $r.ok = $false
        $r.violations += [string]$rawPath
        continue
      }
      try {
        $di = [System.IO.DirectoryInfo]::new($dir)
        foreach ($fi in $di.EnumerateFiles($leaf)) {
          $res = Remove-FileSafe -FilePath $fi.FullName -SkipRecent $false
          switch ($res.status) {
            'deleted' { $r.deleted++; $r.freedBytes += [long]$res.bytes; Add-DeletedPath -Result $r -FilePath $fi.FullName }
            'locked'  { $r.skippedLocked++ }
            'recent'  { $r.skippedRecent++ }
            'error'   { $r.skippedOther++ }
          }
        }
      } catch { $r.skippedOther++ }
    }
    $totalFreed += [long]$r.freedBytes
    $totalDeleted += [int]$r.deleted
    Send-Log -Message ("{0}: 刪除 {1} 個檔案，釋放 {2} MB，略過鎖定 {3}、其他 {4}" -f $id, $r.deleted, [math]::Round($r.freedBytes / 1MB, 1), $r.skippedLocked, $r.skippedOther)
    $results += $r
    continue
  }

  foreach ($rawPath in @($item.paths)) {
    $p = Get-NormalizedPath ([string]$rawPath)
    if (-not $p) { continue }
    if (-not (Test-PathUnderRoots -FullPath $p -Roots $allowedRoots)) {
      $r.ok = $false
      $r.violations += $p
      continue
    }
    if (Test-ForbiddenRoot -FullPath $p) {
      $r.ok = $false
      $r.violations += $p
      continue
    }

    if ($kind -eq 'file') {
      $res = Remove-FileSafe -FilePath $p -SkipRecent $false
      switch ($res.status) {
        'deleted' { $r.deleted++; $r.freedBytes += [long]$res.bytes; Add-DeletedPath -Result $r -FilePath $p }
        'locked'  { $r.skippedLocked++ }
        'recent'  { $r.skippedRecent++ }
        'error'   { $r.skippedOther++ }
      }
      continue
    }

    # kind = dir：只刪除內容，保留目錄本身
    if (-not [System.IO.Directory]::Exists($p)) { continue }
    $stack = [System.Collections.Generic.Stack[string]]::new()
    $stack.Push($p)
    while ($stack.Count -gt 0) {
      $dir = $stack.Pop()
      try {
        $di = [System.IO.DirectoryInfo]::new($dir)
        foreach ($fi in $di.EnumerateFiles()) {
          $res = Remove-FileSafe -FilePath $fi.FullName -SkipRecent $true
          switch ($res.status) {
            'deleted' { $r.deleted++; $r.freedBytes += [long]$res.bytes; Add-DeletedPath -Result $r -FilePath $fi.FullName }
            'locked'  { $r.skippedLocked++ }
            'recent'  { $r.skippedRecent++ }
            'error'   { $r.skippedOther++ }
          }
        }
        foreach ($sub in $di.EnumerateDirectories()) {
          try {
            if (($sub.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            $stack.Push($sub.FullName)
          } catch { }
        }
      } catch { $r.skippedOther++ }
    }
  }

  $totalFreed += [long]$r.freedBytes
  $totalDeleted += [int]$r.deleted
  Send-Log -Message ("{0}: 刪除 {1} 個檔案，釋放 {2} MB，略過鎖定 {3}、最近修改 {4}、其他 {5}" -f $id, $r.deleted, [math]::Round($r.freedBytes / 1MB, 1), $r.skippedLocked, $r.skippedRecent, $r.skippedOther)
  $results += $r
}

Send-Result @{
  ok              = $true
  items           = @($results)
  totalFreedBytes = $totalFreed
  totalDeleted    = $totalDeleted
}
