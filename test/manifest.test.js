'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildManifest, writeManifest } = require('../src/main/manifest');

const sampleResult = {
  totalFreedBytes: 123456,
  totalDeleted: 2,
  items: [
    {
      id: 'userTemp',
      label: '使用者暫存檔',
      ok: true,
      freedBytes: 123456,
      deleted: 2,
      skippedLocked: 1,
      skippedRecent: 3,
      skippedOther: 0,
      pathsTruncated: false,
      paths: ['C:\\Temp\\a.tmp', 'C:\\Temp\\b.tmp'],
      errors: [],
      violations: [],
    },
  ],
  rejected: [{ id: 'winTemp', reason: 'requires-admin' }],
};

test('manifest：buildManifest 保留實際刪除路徑與統計，不包含非預期欄位', () => {
  const m = buildManifest(sampleResult, { app: 'ReleaseCache', version: '1.0.0', elevated: true });
  assert.equal(m.app, 'ReleaseCache');
  assert.equal(m.version, '1.0.0');
  assert.equal(m.elevated, true);
  assert.equal(m.totalFreedBytes, 123456);
  assert.equal(m.totalDeleted, 2);
  assert.equal(m.targets.length, 1);
  assert.deepEqual(m.targets[0].paths, ['C:\\Temp\\a.tmp', 'C:\\Temp\\b.tmp']);
  assert.equal(m.targets[0].skippedLocked, 1);
  assert.equal(m.targets[0].skippedRecent, 3);
  assert.equal(m.targets[0].errors, undefined, '不應帶入 errors 等非清單欄位');
  assert.deepEqual(m.rejected, [{ id: 'winTemp', reason: 'requires-admin' }]);
  assert.ok(!Number.isNaN(Date.parse(m.createdAt)));
});

test('manifest：writeManifest 寫入 JSON 檔，連續呼叫不覆蓋', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-manifest-'));
  try {
    const outDir = path.join(dir, 'manifests');
    const f1 = writeManifest(outDir, sampleResult, { app: 'ReleaseCache', version: '1.0.0' });
    const f2 = writeManifest(outDir, sampleResult, { app: 'ReleaseCache', version: '1.0.0' });
    assert.notEqual(f1, f2);
    assert.ok(fs.existsSync(f1));
    assert.ok(fs.existsSync(f2));
    const parsed = JSON.parse(fs.readFileSync(f1, 'utf8'));
    assert.equal(parsed.totalDeleted, 2);
    assert.deepEqual(parsed.targets[0].paths, ['C:\\Temp\\a.tmp', 'C:\\Temp\\b.tmp']);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
