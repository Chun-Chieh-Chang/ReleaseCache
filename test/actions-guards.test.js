'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const actions = require('../src/main/actions');

test('clean：未知目標代號被拒絕，且不執行任何 PowerShell 動作', async () => {
  const res = await actions.clean(['bogus', 'C:\\Windows\\System32', '../../etc'], { elevated: true });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'no-valid-targets');
  assert.equal(res.rejected.length, 3);
  for (const r of res.rejected) assert.equal(r.reason, 'unknown-target');
});

test('clean：standby 不是清理目標（需走獨立動作）', async () => {
  const res = await actions.clean(['standby'], { elevated: true });
  assert.equal(res.ok, false);
  assert.ok(res.rejected.some((r) => r.reason === 'standby-is-separate-action'));
});

test('clean：非管理員時拒絕需要管理員的目標', async () => {
  const res = await actions.clean(['winTemp', 'windowsUpdate'], { elevated: false });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'no-valid-targets');
  const reasons = res.rejected.map((r) => r.reason);
  assert.equal(reasons.filter((r) => r === 'requires-admin').length, 2);
});

test('listRunningImages：可取得目前執行中的映像名稱', async () => {
  const set = await actions.listRunningImages();
  assert.ok(set instanceof Set, 'tasklist 查詢失敗');
  assert.ok(set.size > 0);
  assert.ok(set.has('svchost.exe'), '應包含系統服務映像');
  for (const name of set) assert.equal(name, name.toLowerCase());
});
