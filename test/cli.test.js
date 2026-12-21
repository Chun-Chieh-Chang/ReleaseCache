'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cli = require('../cli/rc.js');

const cliPath = path.join(__dirname, '..', 'cli', 'rc.js');
const wrapperPath = path.join(__dirname, '..', 'cli', 'rc.ps1');

function mkTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
}

test('CLI 參數解析：清單選項、旗標、別名與錯誤', () => {
  const a = cli.parseArgs(['clean', '-Ids', 'userTemp,dns', '-Yes', '-Json']);
  assert.equal(a.command, 'clean');
  assert.deepEqual(a.options.ids, ['userTemp', 'dns']);
  assert.equal(a.options.yes, true);
  assert.equal(a.options.json, true);

  const b = cli.parseArgs(['clean', '--ids=userTemp', 'browserCache', '--preview']);
  assert.deepEqual(b.options.ids, ['userTemp', 'browserCache']);
  assert.equal(b.options.preview, true);

  const c = cli.parseArgs(['trim', '-DryRun', '-MinWsMB', '0', '-IncludeForeground']);
  assert.equal(c.options.dryrun, true);
  assert.equal(c.options.minws, 0);
  assert.equal(c.options.includeforeground, true);

  const d = cli.parseArgs(['kill', '-Pids', '123', '456', '-LowRisk']);
  assert.deepEqual(d.options.pids, ['123', '456']);
  assert.equal(d.options.lowrisk, true);

  const e = cli.parseArgs(['logs', '-Tail', '50', '-Export', 'C:\\tmp\\a.log']);
  assert.equal(e.options.tail, 50);
  assert.equal(e.options.export, 'C:\\tmp\\a.log');
  assert.equal(e.options.exportRequested, true);

  const f = cli.parseArgs(['logs', '-Export']);
  assert.equal(f.options.exportRequested, true);
  assert.equal(f.options.export, null);

  assert.throws(() => cli.parseArgs(['scan', '-Bogus']), /未知選項/);
  assert.throws(() => cli.parseArgs(['clean', '-Ids']), /需要至少一個值/);
  assert.throws(() => cli.parseArgs(['logs', '-Tail', '0']), /正整數/);
  assert.throws(() => cli.parseArgs(['trim', '--minws=-1']), /0 以上/);
});

test('oneKeyTargetIds：與 GUI 一致，只含安全目標與啟用中的 Windows 暫存檔', () => {
  const scan = {
    targets: [
      { id: 'userTemp', kind: 'clean', risk: 'safe', disabledReason: null },
      { id: 'dns', kind: 'clean', risk: 'safe', disabledReason: null },
      { id: 'thumbnails', kind: 'clean', risk: 'safe', disabledReason: null },
      { id: 'winTemp', kind: 'clean', risk: 'caution', disabledReason: null },
      { id: 'browserCache', kind: 'clean', risk: 'caution', disabledReason: null },
      { id: 'windowsUpdate', kind: 'clean', risk: 'advanced', disabledReason: null },
      { id: 'standby', kind: 'standby', risk: 'advanced', disabledReason: null },
      { id: 'disabledSafe', kind: 'clean', risk: 'safe', disabledReason: '請先關閉：chrome' },
      { id: 'winTempDisabled', kind: 'clean', risk: 'caution', disabledReason: '需要管理員權限' },
    ],
  };
  assert.deepEqual(cli.oneKeyTargetIds(scan), ['userTemp', 'dns', 'thumbnails', 'winTemp']);
});

test('clean：目標代號先經 policy 驗證，預覽排除停用目標', () => {
  assert.deepEqual(cli.validateRequestedCleanIds(['userTemp', 'dns']), []);
  assert.deepEqual(cli.validateRequestedCleanIds(['bogus', 'standby']), [
    { id: 'bogus', reason: 'unknown-target' },
    { id: 'standby', reason: 'standby-is-separate-action' },
  ]);

  const scan = {
    targets: [
      { id: 'userTemp', kind: 'clean', risk: 'safe', disabledReason: null },
      { id: 'dns', kind: 'clean', risk: 'safe', disabledReason: null },
      { id: 'winTemp', kind: 'clean', risk: 'caution', disabledReason: '需要管理員權限' },
      { id: 'browserCache', kind: 'clean', risk: 'caution', disabledReason: '請先關閉：chrome' },
    ],
  };
  const preview = cli.buildCleanPreview(scan, ['userTemp', 'winTemp', 'browserCache', 'dns']);
  assert.deepEqual(preview.allowed.map((t) => t.id), ['userTemp', 'dns']);
  assert.deepEqual(preview.rejected, [
    { id: 'winTemp', reason: '需要管理員權限' },
    { id: 'browserCache', reason: '請先關閉：chrome' },
  ]);
});

test('kill：只接受掃描候選清單中的 PID，-LowRisk 只選低風險', () => {
  const scan = {
    processes: [
      { pid: 100, name: 'FooUpdater', exe: 'C:\\Program Files\\Foo\\FooUpdater.exe', started: '2026-12-21T00:00:00.000Z', wsMB: 50, risk: 'low' },
      { pid: 200, name: 'SomeApp', exe: 'C:\\Program Files\\SomeApp\\SomeApp.exe', started: '2026-12-21T00:00:00.000Z', wsMB: 80, risk: 'medium' },
    ],
  };
  const low = cli.selectProcessesForKill(scan, { pids: [], lowrisk: true });
  assert.deepEqual(low.selected.map((p) => p.pid), [100]);

  const byPid = cli.selectProcessesForKill(scan, { pids: ['200'], lowrisk: false });
  assert.deepEqual(byPid.selected.map((p) => p.pid), [200]);

  const rejected = cli.selectProcessesForKill(scan, { pids: ['200', '999'], lowrisk: false });
  assert.equal(rejected.error, 'not-a-candidate');
  assert.deepEqual(rejected.rejected, [{ pid: 999, reason: 'not-a-candidate' }]);

  assert.throws(() => cli.selectProcessesForKill(scan, { pids: ['200'], lowrisk: true }), /擇一/);
  assert.throws(() => cli.selectProcessesForKill(scan, { pids: ['abc'], lowrisk: false }), /PID/);
  assert.throws(() => cli.selectProcessesForKill(scan, { pids: ['4'], lowrisk: false }), /不可終止/);
});

test('CLI：help 與 version 可直接執行', () => {
  const help = spawnSync(process.execPath, [cliPath, 'help'], { encoding: 'utf8', windowsHide: true });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /ReleaseCache CLI/);
  assert.match(help.stdout, /-Admin/);

  const ver = spawnSync(process.execPath, [cliPath, 'version'], { encoding: 'utf8', windowsHide: true });
  assert.equal(ver.status, 0);
  assert.match(ver.stdout, /ReleaseCache CLI \d+\.\d+\.\d+/);
});

test('CLI：未知清理目標在掃描前即拒絕，不執行清理也不寫 manifest', () => {
  const dir = mkTemp('rc-cli-log-');
  try {
    const r = spawnSync(process.execPath, [cliPath, 'clean', '-Ids', 'bogus'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      env: { ...process.env, RC_LOG_DIR: dir },
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /未知目標/);
    assert.equal(fs.existsSync(path.join(dir, 'manifests')), false);
  } finally {
    rmTemp(dir);
  }
});

test('CLI：非互動環境未加 -Yes 時拒絕執行清理（fail-closed）', () => {
  const dir = mkTemp('rc-cli-log-');
  try {
    const r = spawnSync(process.execPath, [cliPath, 'clean', '-Ids', 'userTemp'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 90000,
      env: { ...process.env, RC_LOG_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /-Yes/);
    assert.equal(fs.existsSync(path.join(dir, 'manifests')), false, '不得執行清理或寫入 manifest');
  } finally {
    rmTemp(dir);
  }
});

test('CLI：logs -Export 匯出今日日誌，-Path 顯示日誌資料夾', () => {
  const dir = mkTemp('rc-cli-log-');
  const out = path.join(dir, 'exported.log');
  try {
    const day = new Date().toISOString().slice(0, 10);
    const line = JSON.stringify({ id: 1, time: new Date().toISOString(), level: 'info', category: 'scan', message: 'test-entry' });
    fs.writeFileSync(path.join(dir, `audit-${day}.log`), line + '\n', 'utf8');

    const r = spawnSync(process.execPath, [cliPath, 'logs', '-Export', out, '-Json'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      env: { ...process.env, RC_LOG_DIR: dir },
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.filePath, out);
    assert.match(fs.readFileSync(out, 'utf8'), /test-entry/);

    const p = spawnSync(process.execPath, [cliPath, 'logs', '-Path'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      env: { ...process.env, RC_LOG_DIR: dir },
    });
    assert.equal(p.status, 0, p.stderr || p.stdout);
    assert.equal(p.stdout.trim(), dir);
  } finally {
    rmTemp(dir);
  }
});

test('PowerShell 命令檔：rc.ps1 help 可載入並顯示用法', () => {
  const psRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(psRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const ps = fs.existsSync(candidate) ? candidate : 'powershell.exe';
  const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapperPath, 'help'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /ReleaseCache CLI/);
  assert.match(r.stdout, /onekey/);
});
