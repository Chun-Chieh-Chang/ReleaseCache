'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { runScript } = require('../src/main/ps-runner');
const { findGuiApp } = require('../test-support/winapp');

let sandbox = null;
let dummyExe = null;
let guiApp = null;
let child = null;
let info = null;
let policy = null;

function procInfo(pid) {
  const script = [
    `$p = Get-Process -Id ${Number(pid)} -ErrorAction Stop`,
    `[pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; exe = $p.Path; started = $p.StartTime.ToUniversalTime().ToString('o'); hasWindow = [bool]($p.MainWindowHandle -ne [IntPtr]::Zero) } | ConvertTo-Json -Compress`,
  ].join('; ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return JSON.parse(out.trim());
}

async function waitForInfo(pid) {
  let lastErr = null;
  for (let i = 0; i < 40; i++) {
    try {
      const data = procInfo(pid);
      if (data && data.exe) return data;
    } catch (err) { lastErr = err; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw lastErr || new Error('process did not become ready');
}

async function waitForWindow(pid) {
  let last = null;
  for (let i = 0; i < 80; i++) {
    try {
      const data = procInfo(pid);
      last = data;
      if (data && data.exe && data.hasWindow) return data;
    } catch { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('視窗程序未就緒: ' + JSON.stringify(last));
}

function rmTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
}

function kill(targets, p = policy, env = null) {
  return runScript('kill', { targets, processPolicy: p }, env ? { env } : {});
}

before(async () => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-kill-'));
  dummyExe = path.join(sandbox, 'rcping.exe');
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'ping.exe'), dummyExe);
  guiApp = findGuiApp();
  child = spawn(dummyExe, ['-n', '600', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' });
  info = await waitForInfo(child.pid);
  const system32 = path.join(process.env.SystemRoot, 'System32');
  policy = {
    denyNames: [],
    denyPatterns: [],
    allowedRoots: [sandbox, system32],
    // 正式流程由 buildProcessPolicy 帶入 SystemRoot/windir；測試傳空陣列，讓 System32 下的內建 GUI 程式可通過 system-path 檢查
    systemRoots: [],
    selfPid: process.pid,
    selfNames: ['node'],
    minWsMB: 0,
  };
});

after(() => {
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
  try { fs.unlinkSync(dummyExe); } catch { /* ignore */ }
  rmTemp(sandbox);
});

test('kill：exe 路徑不符時拒絕（避免 PID 重用誤殺）', async () => {
  const res = await kill([{
    pid: info.pid,
    name: info.name,
    exe: path.join(sandbox, 'fake.exe'),
    started: info.started,
  }]);
  assert.equal(res.items[0].ok, false);
  assert.equal(res.items[0].reason, 'identity-changed');
});

test('kill：啟動時間不符時拒絕', async () => {
  const res = await kill([{
    pid: info.pid,
    name: info.name,
    exe: dummyExe,
    started: '2020-01-01T00:00:00.0000000Z',
  }]);
  assert.equal(res.items[0].ok, false);
  assert.equal(res.items[0].reason, 'identity-changed');
});

test('kill：程序名稱不符時拒絕', async () => {
  const res = await kill([{
    pid: info.pid,
    name: 'svchost',
    exe: dummyExe,
    started: info.started,
  }]);
  assert.equal(res.items[0].ok, false);
  assert.equal(res.items[0].reason, 'identity-changed');
});

test('kill：自身程序一律受保護', async () => {
  const res = await kill([{
    pid: process.pid,
    name: path.basename(process.execPath, '.exe'),
    exe: process.execPath,
    started: null,
  }]);
  assert.equal(res.items[0].ok, false);
  assert.equal(res.items[0].reason, 'protected');
});

test('kill：allowlist 外的程序拒絕', async (t) => {
  let explorer = null;
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-Process -Name explorer -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id",
    ], { encoding: 'utf8', windowsHide: true }).trim();
    if (out) explorer = Number(out);
  } catch { /* ignore */ }
  if (!explorer) { t.skip('此環境沒有 explorer.exe'); return; }

  const data = procInfo(explorer);
  const res = await kill([{ pid: explorer, name: data.name, exe: data.exe, started: data.started }]);
  assert.equal(res.items[0].ok, false);
  assert.ok(['outside-allowed-roots', 'system-path', 'protected'].includes(res.items[0].reason), res.items[0].reason);
});

test('kill：通過所有驗證後成功終止並回報釋放量', async () => {
  const res = await kill([{
    pid: info.pid,
    name: info.name,
    exe: dummyExe,
    started: info.started,
  }]);
  const item = res.items[0];
  assert.equal(item.ok, true, JSON.stringify(item));
  assert.equal(item.reason, '');
  assert.equal(item.method, 'force-kill');
  assert.ok(item.freedMB >= 0);

  await new Promise((r) => setTimeout(r, 300));
  let alive = true;
  try { process.kill(info.pid, 0); } catch { alive = false; }
  assert.equal(alive, false, '程序應該已被終止');
});

test('kill：有可見視窗的程序先嘗試正常關閉（method=close-window）', async (t) => {
  if (!guiApp) { t.skip('找不到可用的內建 GUI 程式'); return; }
  const gchild = spawn(guiApp, [], { stdio: 'ignore' });
  try {
    const ginfo = await waitForWindow(gchild.pid);
    const res = await kill([{
      pid: ginfo.pid,
      name: ginfo.name,
      exe: guiApp,
      started: ginfo.started,
    }]);
    const item = res.items[0];
    assert.equal(item.ok, true, JSON.stringify(item));
    assert.equal(item.method, 'close-window', JSON.stringify(item));
    assert.equal(item.reason, '');

    await new Promise((r) => setTimeout(r, 300));
    let alive = true;
    try { process.kill(ginfo.pid, 0); } catch { alive = false; }
    assert.equal(alive, false, '程序應該已正常關閉');
  } finally {
    try { gchild.kill('SIGKILL'); } catch { /* ignore */ }
  }
});
