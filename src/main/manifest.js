'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 清理 manifest：記錄本次清理實際刪除的路徑，供事後追查（不做還原）。
 * 只保存清理結果，不包含任何可執行或還原邏輯。
 */
function buildManifest(result, { app = 'ReleaseCache', version = '', elevated = false } = {}) {
  return {
    createdAt: new Date().toISOString(),
    app,
    version: String(version || ''),
    elevated: !!elevated,
    totalFreedBytes: result.totalFreedBytes || 0,
    totalDeleted: result.totalDeleted || 0,
    targets: (result.items || []).map((it) => ({
      id: it.id,
      label: it.label,
      ok: it.ok !== false,
      freedBytes: it.freedBytes || 0,
      deleted: it.deleted || 0,
      skippedLocked: it.skippedLocked || 0,
      skippedRecent: it.skippedRecent || 0,
      skippedOther: it.skippedOther || 0,
      pathsTruncated: !!it.pathsTruncated,
      paths: Array.isArray(it.paths) ? it.paths : [],
    })),
    rejected: Array.isArray(result.rejected) ? result.rejected : [],
  };
}

/** 寫入 <dir>/manifest-<timestamp>.json，回傳寫入的完整路徑 */
function writeManifest(dir, result, meta = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let file = path.join(dir, `manifest-${stamp}.json`);
  let n = 1;
  while (fs.existsSync(file)) {
    file = path.join(dir, `manifest-${stamp}-${n}.json`);
    n++;
  }
  const manifest = buildManifest(result, meta);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf8');
  return file;
}

module.exports = { buildManifest, writeManifest };
