'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const policy = require('../src/main/policy');

test('快取目標：id 唯一、欄位齊全、路徑為絕對路徑', () => {
  const targets = policy.buildCacheTargets();
  const ids = targets.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);

  for (const t of targets) {
    assert.ok(['safe', 'caution', 'advanced'].includes(t.risk), t.id);
    assert.equal(typeof t.requiresAdmin, 'boolean', t.id);
    assert.equal(typeof t.defaultOn, 'boolean', t.id);
    assert.ok(typeof t.note === 'string' && t.note.length > 0, t.id);
    if (t.kind !== 'dnscache' && t.kind !== 'standby') {
      assert.ok(t.paths.length > 0, t.id + ' 必須有路徑');
      for (const p of t.paths) assert.ok(path.isAbsolute(p), p);
    }
  }
});

test('快取目標：進階項目預設不勾選且需要管理員', () => {
  const targets = policy.buildCacheTargets();
  for (const t of targets) {
    if (t.risk === 'advanced') {
      assert.equal(t.defaultOn, false, t.id);
      assert.equal(t.requiresAdmin, true, t.id);
    }
  }
});

test('瀏覽器快取：只落在支援瀏覽器的快取目錄內，且涵蓋 Brave / Opera / Vivaldi', () => {
  const t = policy.buildCacheTargets().find((x) => x.id === 'browserCache');
  assert.ok(t, 'browserCache 必須存在');
  const allowedRoots = [
    'google\\chrome\\user data',
    'microsoft\\edge\\user data',
    'mozilla\\firefox\\profiles',
    'bravesoftware\\brave-browser\\user data',
    'vivaldi\\user data',
    'opera software\\opera stable',
    'opera software\\opera gx stable',
  ];
  for (const p of t.paths) {
    const lower = p.toLowerCase();
    assert.ok(allowedRoots.some((r) => lower.includes(r)), p);
    assert.ok(/(\\cache(\\|$)|\\code cache|\\gpucache|\\cache2)/i.test(p), p);
    assert.ok(!/cookie|login data|bookmarks|passwords/i.test(p), p);
  }
  for (const proc of ['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe']) {
    assert.ok(t.blockedByProcesses.includes(proc), proc);
  }
  assert.match(t.label, /Brave/);
  assert.match(t.label, /Opera/);
  assert.match(t.label, /Vivaldi/);
});

test('瀏覽器快取：collectChromiumCacheDirsInProfile 只收集快取目錄，不碰 Cookie 等資料', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-browser-'));
  try {
    for (const rel of ['Cache/Cache_Data', 'Cache', 'Code Cache', 'GPUCache', 'Local Storage', 'IndexedDB']) {
      fs.mkdirSync(path.join(root, ...rel.split('/')), { recursive: true });
    }
    fs.writeFileSync(path.join(root, 'Cookies'), 'x');
    fs.writeFileSync(path.join(root, 'Login Data'), 'x');
    fs.writeFileSync(path.join(root, 'Bookmarks'), 'x');

    const dirs = policy.collectChromiumCacheDirsInProfile(root).map((d) => path.relative(root, d).replace(/\\/g, '/')).sort();
    assert.deepEqual(dirs, ['Cache', 'Cache/Cache_Data', 'Code Cache', 'GPUCache']);

    // 建立 Chromium 風格的 User Data，確認只抓 Default / Profile N 等設定檔
    const userData = path.join(root, 'User Data');
    fs.mkdirSync(path.join(userData, 'Default', 'Cache'), { recursive: true });
    fs.mkdirSync(path.join(userData, 'Profile 1', 'Code Cache'), { recursive: true });
    fs.mkdirSync(path.join(userData, 'Crashpad'), { recursive: true });
    const all = policy.collectChromiumCacheDirs(userData).map((d) => path.relative(userData, d).replace(/\\/g, '/')).sort();
    assert.deepEqual(all, ['Default/Cache', 'Profile 1/Code Cache']);
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('程序政策：允許根目錄存在且不含暫存或下載目錄', () => {
  const p = policy.buildProcessPolicy(1, ['releasecache']);
  assert.ok(p.allowedRoots.length > 0);
  for (const r of p.allowedRoots) {
    assert.ok(!/\\Temp$/i.test(r), r);
    assert.ok(!/\\Downloads$/i.test(r), r);
    assert.ok(!/\\Windows$/i.test(r), r);
  }
  assert.equal(p.selfPid, 1);
  assert.ok(p.selfNames.includes('releasecache'));
  assert.equal(p.minWsMB, 30);
  assert.ok(Array.isArray(p.systemRoots) && p.systemRoots.length > 0, 'systemRoots 應包含 SystemRoot / windir');
});

test('程序政策：拒絕清單全為小寫且無重複', () => {
  const names = policy.DENY_NAMES;
  for (const n of names) assert.equal(n, n.toLowerCase(), n);
  assert.equal(new Set(names).size, names.length, '拒絕清單不應有重複項目');
  for (const p of policy.DENY_PATTERNS) assert.equal(p, p.toLowerCase(), p);
  for (const key of ['system', 'lsass', 'csrss', 'winlogon', 'svchost', 'msmpeng', 'chrome', 'onedrive', 'python', 'msiexec']) {
    assert.ok(names.includes(key), key + ' 必須在保護清單中');
  }
});

test('classifyProcess：WindowsApps、Temp、Downloads 一律不列入候選', () => {
  assert.equal(policy.classifyProcess('app', 'C:\\Program Files\\WindowsApps\\a\\app.exe'), null);
  assert.equal(policy.classifyProcess('app', 'C:\\Users\\u\\AppData\\Local\\Temp\\app.exe'), null);
  assert.equal(policy.classifyProcess('app', 'C:\\Users\\u\\Downloads\\app.exe'), null);
  assert.equal(policy.classifyProcess('app', 'C:\\Windows\\System32\\app.exe'), null);
});

test('classifyProcess：更新輔助類為低風險、媒體播放器為中風險', () => {
  const low = policy.classifyProcess('FooUpdater', 'C:\\Program Files\\Foo\\FooUpdater.exe');
  assert.equal(low.risk, 'low');

  const media = policy.classifyProcess('Spotify', 'C:\\Users\\u\\AppData\\Roaming\\Spotify\\Spotify.exe');
  assert.equal(media.risk, 'medium');
  assert.match(media.note, /播放/);

  const unknown = policy.classifyProcess('SomeApp', 'C:\\Program Files\\SomeApp\\SomeApp.exe');
  assert.equal(unknown.risk, 'medium');
});
