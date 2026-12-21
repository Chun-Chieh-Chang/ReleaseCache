'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 審計日誌：所有掃描、清理、修剪、終止動作都會寫入
 * %APPDATA%\ReleaseCache\logs\audit-YYYY-MM-DD.log（JSON Lines）
 */
class AuditLogger {
  constructor(logDir) {
    this.logDir = logDir;
    this.entries = [];
    this.seq = 0;
    this.maxEntries = 600;
    try { fs.mkdirSync(this.logDir, { recursive: true }); } catch { /* ignore */ }
  }

  log(level, category, message, meta = null) {
    const entry = {
      id: ++this.seq,
      time: new Date().toISOString(),
      level,
      category,
      message: String(message ?? ''),
    };
    if (meta !== undefined && meta !== null) entry.meta = meta;

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    try {
      const day = entry.time.slice(0, 10);
      const file = path.join(this.logDir, `audit-${day}.log`);
      fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    } catch { /* 寫檔失敗不應影響主要流程 */ }

    return entry;
  }

  info(category, message, meta) { return this.log('info', category, message, meta); }
  warn(category, message, meta) { return this.log('warn', category, message, meta); }
  error(category, message, meta) { return this.log('error', category, message, meta); }
  success(category, message, meta) { return this.log('success', category, message, meta); }

  recent(limit = 200) {
    return this.entries.slice(-limit);
  }

  exportText() {
    const lines = this.entries.map((e) => {
      const meta = e.meta ? ' ' + JSON.stringify(e.meta) : '';
      return `[${e.time}] [${e.level.toUpperCase()}] [${e.category}] ${e.message}${meta}`;
    });
    return lines.join('\r\n') + (lines.length ? '\r\n' : '');
  }
}

module.exports = { AuditLogger };
