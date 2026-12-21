'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { quotePs, buildRelaunchCommand, relaunchAsAdmin } = require('../src/main/elevate');

test('quotePs：包成單引號並將內部單引號加倍', () => {
  assert.equal(quotePs(String.raw`C:\a b\c.exe`), String.raw`'C:\a b\c.exe'`);
  assert.equal(quotePs("it's"), "'it''s'");
  assert.equal(quotePs("a'b'c"), "'a''b''c'");
});

test('buildRelaunchCommand：封裝模式不帶 ArgumentList，開發模式帶入 app 路徑', () => {
  const packaged = buildRelaunchCommand(String.raw`C:\App\ReleaseCache.exe`);
  assert.ok(packaged.startsWith(String.raw`$ErrorActionPreference = 'Stop'; try { Start-Process -FilePath 'C:\App\ReleaseCache.exe'`), packaged);
  assert.ok(packaged.includes('-Verb RunAs -ErrorAction Stop'), packaged);
  assert.ok(packaged.endsWith('} catch { exit 3 }'), packaged);
  assert.ok(!packaged.includes('-ArgumentList'), packaged);

  const dev = buildRelaunchCommand(String.raw`C:\node_modules\electron\dist\electron.exe`, [String.raw`D:\my app`]);
  assert.ok(dev.includes(String.raw`-ArgumentList 'D:\my app'`), dev);
  assert.ok(dev.includes(String.raw`-FilePath 'C:\node_modules\electron\dist\electron.exe'`), dev);
});

test('buildRelaunchCommand：UAC 取消時以非 0 結束碼回報', () => {
  const cmd = buildRelaunchCommand(String.raw`C:\App\ReleaseCache.exe`);
  assert.ok(cmd.includes('-ErrorAction Stop'), cmd);
  assert.ok(cmd.includes('catch { exit 3 }'), cmd);
});

test('relaunchAsAdmin：不得使用 detached（detached 會讓 Start-Process -Verb RunAs 靜默失敗）', () => {
  let captured = null;
  const fakeSpawn = (file, args, options) => {
    captured = { file, args, options };
    return { on: () => {} };
  };
  const res = relaunchAsAdmin({ exe: String.raw`C:\App\ReleaseCache.exe`, spawnImpl: fakeSpawn });
  assert.ok(captured);
  assert.equal(captured.options.detached, false);
  assert.ok(captured.args.includes('-Command'));
  assert.ok(res.cmd.includes('Start-Process'));
});

test('relaunchAsAdmin：spawn 失敗時透過 onError 回報', () => {
  const handlers = {};
  const fakeSpawn = () => ({
    on: (event, cb) => { handlers[event] = cb; },
  });
  let got = null;
  relaunchAsAdmin({
    exe: String.raw`C:\App\ReleaseCache.exe`,
    spawnImpl: fakeSpawn,
    onError: (err) => { got = err; },
  });
  assert.equal(typeof handlers.error, 'function');
  handlers.error(new Error('spawn EACCES'));
  assert.ok(got);
  assert.equal(got.message, 'spawn EACCES');
});
