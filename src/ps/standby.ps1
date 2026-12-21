# 清空待命清單（Standby List）與系統檔案快取，需管理員權限
if (-not (Test-IsElevated)) {
  Send-Result @{ ok = $false; reason = 'not-elevated' }
  exit 0
}

$before = $null
$after = $null
try { $before = Get-MemorySnapshot } catch { }

try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class MemPurge {
  [StructLayout(LayoutKind.Sequential, Pack = 1)]
  public struct LUID_AND_ATTRIBUTES { public long Luid; public int Attributes; }

  [StructLayout(LayoutKind.Sequential, Pack = 1)]
  public struct TOKEN_PRIVILEGES { public int Count; public LUID_AND_ATTRIBUTES Priv; }

  [DllImport("ntdll.dll")] public static extern int NtSetSystemInformation(int infoClass, ref int info, int length);
  [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern bool LookupPrivilegeValue(string system, string name, out long luid);
  [DllImport("advapi32.dll", SetLastError = true)] public static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES newState, int length, IntPtr prev, IntPtr retLen);
  [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetSystemFileCacheSize(IntPtr minCache, IntPtr maxCache, uint flags);

  public static bool EnablePrivilege(string name) {
    IntPtr token;
    if (!OpenProcessToken(GetCurrentProcess(), 0x0020 | 0x0008, out token)) { return false; }
    try {
      long luid;
      if (!LookupPrivilegeValue(null, name, out luid)) { return false; }
      TOKEN_PRIVILEGES tp = new TOKEN_PRIVILEGES();
      tp.Count = 1;
      tp.Priv.Luid = luid;
      tp.Priv.Attributes = 0x00000002; // SE_PRIVILEGE_ENABLED
      if (!AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero)) { return false; }
      return Marshal.GetLastWin32Error() == 0;
    } finally { CloseHandle(token); }
  }

  public static int PurgeStandby(bool lowPriorityOnly) {
    int cmd = lowPriorityOnly ? 5 : 4;
    // SystemMemoryListInformation = 0x50
    return NtSetSystemInformation(0x50, ref cmd, 4);
  }

  public static bool FlushSystemFileCache() {
    // (SIZE_T)-1 代表「清空並重設為預設」
    return SetSystemFileCacheSize(new IntPtr(-1), new IntPtr(-1), 0);
  }
}
"@

  $priv1 = [MemPurge]::EnablePrivilege('SeProfileSingleProcessPrivilege')
  $priv2 = [MemPurge]::EnablePrivilege('SeIncreaseQuotaPrivilege')
  Send-Log -Message ("權限啟用：SeProfileSingleProcess={0}, SeIncreaseQuota={1}" -f $priv1, $priv2)

  $ntStatus = [MemPurge]::PurgeStandby($false)
  Send-Log -Message ("NtSetSystemInformation(PurgeStandbyList) 回傳 0x{0:X8}" -f $ntStatus)
  $cacheFlushed = $false
  try { $cacheFlushed = [MemPurge]::FlushSystemFileCache() } catch { }
  Send-Log -Message ("系統檔案快取重設：{0}" -f $cacheFlushed)

  Start-Sleep -Milliseconds 400
  try { $after = Get-MemorySnapshot } catch { }

  Send-Result @{
    ok           = ($ntStatus -eq 0)
    ntStatus     = ('0x{0:X8}' -f $ntStatus)
    cacheFlushed = $cacheFlushed
    before       = $before
    after        = $after
  }
} catch {
  Send-Result @{ ok = $false; reason = 'exception'; error = $_.Exception.Message; before = $before; after = $after }
}
