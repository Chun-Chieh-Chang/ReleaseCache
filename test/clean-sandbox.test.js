'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runScript } = require('../src/main/ps-runner');

function mkTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(file, size, mtime) {
  fs.writeFileSync(file, Buffer.alloc(size, 1));
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

function rmTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
}

test('clean：刪除舊檔案、保留最近修改、不跟隨 junction', async () => {
  const root = mkTemp('rc-clean-');
  const outside = mkTemp('rc-outside-');
  const link = path.join(root, 'link');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  try {
    writeFile(path.join(root, 'old1.tmp'), 100 * 1024, old);
    writeFile(path.join(root, 'old2.tmp'), 50 * 1024, old);
    fs.mkdirSync(path.join(root, 'sub'));
    writeFile(path.join(root, 'sub', 'old3.tmp'), 25 * 1024, old);
    writeFile(path.join(root, 'recent.tmp'), 10 * 1024, null);
    writeFile(path.join(outside, 'keep.txt'), 4096, old);
    fs.symlinkSync(outside, link, 'junction');

    const res = await runScript('clean', {
      items: [{ id: 'sandbox', kind: 'dir', paths: [root] }],
      allowedRoots: [root],
      skipRecentMinutes: 10,
    });

    assert.equal(res.ok, true);
    const item = res.items[0];
    assert.equal(item.deleted, 3);
    assert.equal(item.skippedRecent, 1);
    assert.equal(item.violations.length, 0);
    const deletedNames = item.paths.map((p) => path.basename(p)).sort();
    assert.deepEqual(deletedNames, ['old1.tmp', 'old2.tmp', 'old3.tmp'], '應回報實際刪除的路徑清單');
    assert.equal(item.pathsTruncated, false);
    assert.equal(fs.existsSync(path.join(root, 'old1.tmp')), false);
    assert.equal(fs.existsSync(path.join(root, 'sub', 'old3.tmp')), false);
    assert.equal(fs.existsSync(path.join(root, 'recent.tmp')), true, '最近修改的檔案必須保留');
    assert.equal(fs.existsSync(path.join(outside, 'keep.txt')), true, 'junction 指向的目錄不可被刪除');
  } finally {
    try { fs.unlinkSync(link); } catch { /* ignore */ }
    rmTemp(root);
    rmTemp(outside);
  }
});

test('clean：allowlist 以外的路徑必須被拒絕且不刪除任何檔案', async () => {
  const root = mkTemp('rc-clean-');
  const outside = mkTemp('rc-outside-');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  try {
    writeFile(path.join(outside, 'keep.txt'), 4096, old);

    const res = await runScript('clean', {
      items: [{ id: 'evil', kind: 'dir', paths: [outside] }],
      allowedRoots: [root],
      skipRecentMinutes: 0,
    });

    const item = res.items[0];
    assert.equal(item.ok, false);
    assert.equal(item.deleted, 0);
    assert.equal(item.violations.length, 1);
    assert.equal(fs.existsSync(path.join(outside, 'keep.txt')), true);
  } finally {
    rmTemp(root);
    rmTemp(outside);
  }
});

test('clean：禁止根目錄（例如 LOCALAPPDATA 本身）必須被拒絕', async () => {
  const sandbox = mkTemp('rc-forbidden-');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  try {
    writeFile(path.join(sandbox, 'keep.txt'), 4096, old);

    // 透過子程序環境變數把沙盒當成 LOCALAPPDATA，測試禁止根目錄規則（絕不觸碰真實目錄）
    const res = await runScript('clean', {
      items: [{ id: 'evil', kind: 'dir', paths: [sandbox] }],
      allowedRoots: [sandbox],
      skipRecentMinutes: 0,
    }, { env: { LOCALAPPDATA: sandbox } });

    const item = res.items[0];
    assert.equal(item.ok, false);
    assert.equal(item.deleted, 0);
    assert.ok(item.violations.length >= 1);
    assert.equal(fs.existsSync(path.join(sandbox, 'keep.txt')), true);
  } finally {
    rmTemp(sandbox);
  }
});

test('clean：glob 只比對單層目錄且只刪除符合樣式的檔案', async () => {
  const root = mkTemp('rc-glob-');
  try {
    writeFile(path.join(root, 'thumbcache_1.db'), 2048, null);
    writeFile(path.join(root, 'other.db'), 2048, null);
    fs.mkdirSync(path.join(root, 'nested'));
    writeFile(path.join(root, 'nested', 'thumbcache_2.db'), 2048, null);

    const res = await runScript('clean', {
      items: [{ id: 'thumbs', kind: 'glob', paths: [path.join(root, 'thumbcache_*.db')] }],
      allowedRoots: [root],
      skipRecentMinutes: 0,
    });

    const item = res.items[0];
    assert.equal(item.ok, true);
    assert.equal(item.deleted, 1);
    assert.equal(fs.existsSync(path.join(root, 'thumbcache_1.db')), false);
    assert.equal(fs.existsSync(path.join(root, 'other.db')), true);
    assert.equal(fs.existsSync(path.join(root, 'nested', 'thumbcache_2.db')), true, 'glob 不可遞迴');
  } finally {
    rmTemp(root);
  }
});
