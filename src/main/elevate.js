'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

/** PowerShell 單引號字串跳脫（單引號內以兩個單引號表示） */
function quotePs(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

/**
 * 組出以管理員身分重新啟動的 PowerShell 命令。
 * UAC 被取消或啟動失敗時以非 0 結束碼回報，呼叫端才能區分「已啟動」與「已取消」。
 */
function buildRelaunchCommand(exe, args = []) {
  let start = `Start-Process -FilePath ${quotePs(exe)}`;
  if (args.length) start += ` -ArgumentList ${args.map(quotePs).join(',')}`;
  start += ' -Verb RunAs -ErrorAction Stop';
  return `$ErrorActionPreference = 'Stop'; try { ${start} } catch { exit 3 }`;
}

/**
 * 透過 PowerShell 的 Start-Process -Verb RunAs 重新啟動（會出現 UAC 提示）。
 * 回傳 { cmd, child }；child 在 UAC 有結果（同意或取消）後才會結束。
 *
 * 注意：不可使用 detached: true。實測（Windows 11 / PowerShell 5.1）detached 的
 * PowerShell 執行 Start-Process -Verb RunAs 會靜默失敗：exit code 0、不顯示 UAC、
 * 也不啟動目標程式。因此由呼叫端保持存活直到 child 結束，再決定關閉或恢復。
 */
function relaunchAsAdmin({ exe, args = [], onError = null, spawnImpl = spawn } = {}) {
  const ps = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const cmd = buildRelaunchCommand(exe, args);
  const child = spawnImpl(fs.existsSync(ps) ? ps : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    detached: false,
    windowsHide: true,
    stdio: 'ignore',
  });
  if (typeof child.on === 'function') {
    child.on('error', (err) => { if (onError) onError(err); });
  }
  return { cmd, child };
}

module.exports = { quotePs, buildRelaunchCommand, relaunchAsAdmin };
