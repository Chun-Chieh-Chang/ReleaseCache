'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 找一個 Windows 內建、有可見主視窗且可被 WM_CLOSE 正常關閉的 GUI 程式，
 * 供測試「正常關閉視窗」與「跳過有可見視窗的程序」使用。
 */
function findGuiApp() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  for (const rel of ['System32\\charmap.exe', 'System32\\winver.exe']) {
    const exe = path.join(root, rel);
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

module.exports = { findGuiApp };
