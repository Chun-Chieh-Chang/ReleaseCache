'use strict';

/**
 * ReleaseCache CLI：用 PowerShell／命令列操作與桌面版相同的功能。
 * 直接重用 src/main 的 policy / actions / manifest / logger，不另外複製安全規則。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, spawnSync } = require('node:child_process');
const actions = require('../src/main/actions');
const policy = require('../src/main/policy');
const { AuditLogger } = require('../src/main/logger');
const { writeManifest } = require('../src/main/manifest');
const { startUiServer } = require('./ui-server');
const pkg = require('../package.json');

const APP_NAME = 'ReleaseCache';
const VERSION = pkg.version || '0.0.0';

// 在 PowerShell 管線中（例如 | Select-Object -First 5）提早關閉輸出時，不要以 EPIPE 失敗。
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
  });
}

const RISK_LABEL = { safe: '安全', caution: '注意', advanced: '進階', low: '低風險', medium: '中風險' };
const CATEGORY_LABEL = { scan: '掃描', clean: '清理', memory: '記憶體', standby: '待命清單', process: '程序', app: '應用' };

class UsageError extends Error {}

/* ------------------------------------------------------------------ *
 * 參數解析
 * ------------------------------------------------------------------ */

const BOOL_OPTIONS = ['json', 'yes', 'preview', 'trim', 'dryrun', 'includeforeground', 'lowrisk', 'path', 'noopen', 'admin', 'help', 'version'];
const LIST_OPTIONS = ['ids', 'pids'];
const VALUE_OPTIONS = ['tail', 'minws', 'port'];

function normKey(key) {
  const lower = String(key).replace(/^[-/]+/, '').toLowerCase();
  const aliases = {
    id: 'ids',
    pid: 'pids',
    'min-ws-mb': 'minws',
    minwsmb: 'minws',
    'dry-run': 'dryrun',
    'low-risk': 'lowrisk',
    'include-foreground': 'includeforeground',
    'no-open': 'noopen',
    'no-browser': 'noopen',
    nobrowser: 'noopen',
    y: 'yes',
    h: 'help',
    '?': 'help',
    v: 'version',
    n: 'tail',
    out: 'export',
  };
  return aliases[lower] || lower;
}

function parseArgs(argv) {
  const options = {
    json: false,
    yes: false,
    preview: false,
    trim: false,
    dryrun: false,
    includeforeground: false,
    lowrisk: false,
    path: false,
    noopen: false,
    admin: false,
    help: false,
    version: false,
    ids: [],
    pids: [],
    tail: null,
    minws: null,
    port: null,
    export: null,
    exportRequested: false,
  };
  const positionals = [];
  const tokens = (argv || []).map(String);
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === '--') {
      i++;
      while (i < tokens.length) positionals.push(tokens[i++]);
      break;
    }
    if (tok.startsWith('-') && tok !== '-') {
      let name = tok;
      let inline = null;
      const eq = tok.indexOf('=');
      if (eq > 0) {
        name = tok.slice(0, eq);
        inline = tok.slice(eq + 1);
      }
      const key = normKey(name);

      if (LIST_OPTIONS.includes(key)) {
        const values = [];
        if (inline !== null) values.push(...inline.split(','));
        i++;
        while (i < tokens.length && !tokens[i].startsWith('-')) {
          values.push(...tokens[i].split(','));
          i++;
        }
        const clean = values.map((s) => s.trim()).filter(Boolean);
        if (!clean.length) throw new UsageError(`選項 ${name} 需要至少一個值`);
        options[key].push(...clean);
        continue;
      }

      if (VALUE_OPTIONS.includes(key)) {
        let value = inline;
        if (value === null) {
          i++;
          if (i >= tokens.length || tokens[i].startsWith('-')) throw new UsageError(`選項 ${name} 需要一個值`);
          value = tokens[i];
        }
        i++;
        if (key === 'tail') {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 1) throw new UsageError('選項 -Tail 需要正整數');
          options.tail = n;
        } else if (key === 'port') {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 0 || n > 65535) throw new UsageError('選項 -Port 需要 0–65535 的整數（0 表示自動選擇）');
          options.port = n;
        } else {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 0 || n > 100000) throw new UsageError('選項 -MinWsMB 需要 0 以上的整數');
          options.minws = n;
        }
        continue;
      }

      if (key === 'export') {
        options.exportRequested = true;
        if (inline !== null && inline !== '') {
          options.export = inline;
          i++;
          continue;
        }
        i++;
        if (i < tokens.length && !tokens[i].startsWith('-')) {
          options.export = tokens[i];
          i++;
        }
        continue;
      }

      if (BOOL_OPTIONS.includes(key)) {
        let value = true;
        if (inline !== null) {
          const lower = inline.toLowerCase();
          if (['false', '0', 'no'].includes(lower)) value = false;
          else if (!['true', '1', 'yes'].includes(lower)) throw new UsageError(`選項 ${name} 的值無效：${inline}`);
        }
        options[key] = value;
        i++;
        continue;
      }

      throw new UsageError(`未知選項：${tok}`);
    }

    positionals.push(tok);
    i++;
  }

  let command = positionals.shift() || null;
  if (options.help && !command) command = 'help';
  if (options.version && !command) command = 'version';
  if (positionals.length) throw new UsageError(`無法辨識的參數：${positionals.join(' ')}`);
  return { command, options };
}

function rejectUnsupported(command, options, allowed) {
  const allowedSet = new Set(allowed);
  for (const key of ['json', 'yes', 'preview', 'trim', 'dryrun', 'includeforeground', 'lowrisk', 'path', 'noopen', 'admin']) {
    if (options[key] && !allowedSet.has(key)) throw new UsageError(`${command} 不支援選項 -${key}`);
  }
  if (options.ids.length && !allowedSet.has('ids')) throw new UsageError(`${command} 不支援選項 -Ids`);
  if (options.pids.length && !allowedSet.has('pids')) throw new UsageError(`${command} 不支援選項 -Pids`);
  if (options.exportRequested && !allowedSet.has('export')) throw new UsageError(`${command} 不支援選項 -Export`);
  if (options.tail !== null && !allowedSet.has('tail')) throw new UsageError(`${command} 不支援選項 -Tail`);
  if (options.minws !== null && !allowedSet.has('minws')) throw new UsageError(`${command} 不支援選項 -MinWsMB`);
  if (options.port !== null && !allowedSet.has('port')) throw new UsageError(`${command} 不支援選項 -Port`);
}

/* ------------------------------------------------------------------ *
 * 純邏輯（可單元測試）
 * ------------------------------------------------------------------ */

function oneKeyTargetIds(scan) {
  if (!scan) return [];
  return (scan.targets || [])
    .filter((t) => t.kind === 'clean' && !t.disabledReason && (t.risk === 'safe' || t.id === 'winTemp'))
    .map((t) => t.id);
}

function validateRequestedCleanIds(ids) {
  const byId = new Map(policy.buildCacheTargets().map((t) => [t.id, t]));
  const problems = [];
  for (const id of ids || []) {
    const t = byId.get(String(id));
    if (!t) problems.push({ id: String(id), reason: 'unknown-target' });
    else if (t.kind === 'standby') problems.push({ id: String(id), reason: 'standby-is-separate-action' });
  }
  return problems;
}

function buildCleanPreview(scan, ids) {
  const unique = [...new Set((ids || []).map(String))];
  const allowed = [];
  const rejected = [];
  const scanTargets = (scan && scan.targets) || [];
  for (const id of unique) {
    const st = scanTargets.find((t) => t.id === id);
    if (!st) {
      rejected.push({ id, reason: 'unknown-target' });
      continue;
    }
    if (st.kind === 'standby') {
      rejected.push({ id, reason: 'standby-is-separate-action' });
      continue;
    }
    if (st.disabledReason) {
      rejected.push({ id, reason: st.disabledReason });
      continue;
    }
    allowed.push(st);
  }
  return { allowed, rejected };
}

function selectProcessesForKill(scan, { pids = [], lowrisk = false } = {}) {
  if (lowrisk && pids.length) throw new UsageError('kill 的 -Pids 與 -LowRisk 只能擇一使用');
  if (!lowrisk && !pids.length) throw new UsageError('kill 需要 -Pids <PID,...> 或 -LowRisk');

  const processes = (scan && scan.processes) || [];
  if (lowrisk) {
    return { selected: processes.filter((p) => p.risk === 'low') };
  }

  const wanted = [];
  for (const raw of pids) {
    if (!/^\d+$/.test(String(raw))) throw new UsageError(`無效的 PID：${raw}`);
    const pid = Number(raw);
    if (pid <= 4) throw new UsageError(`PID ${pid} 不可終止`);
    if (!wanted.includes(pid)) wanted.push(pid);
  }
  if (wanted.length > 50) throw new UsageError('一次最多終止 50 個程序');

  const selected = [];
  const rejected = [];
  for (const pid of wanted) {
    const p = processes.find((x) => x.pid === pid);
    if (p) selected.push(p);
    else rejected.push({ pid, reason: 'not-a-candidate' });
  }
  if (rejected.length) return { selected, rejected, error: 'not-a-candidate' };
  return { selected };
}

/* ------------------------------------------------------------------ *
 * 格式化與輸出
 * ------------------------------------------------------------------ */

function writeLine(text = '') {
  process.stdout.write(String(text) + '\n');
}

function writeErr(text = '') {
  process.stderr.write(String(text) + '\n');
}

function printJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return '0 MB';
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB';
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.round(b / 1024)) + ' KB';
}

function fmtMB(mb) {
  if (mb === null || mb === undefined || Number.isNaN(Number(mb))) return '—';
  const n = Number(mb);
  if (n >= 1024) return (n / 1024).toFixed(2) + ' GB';
  return Math.round(n) + ' MB';
}

function fmtUptime(min) {
  if (min === null || min === undefined) return '—';
  if (min < 1) return '不到 1 分鐘';
  if (min < 60) return min + ' 分鐘';
  const hours = Math.floor(min / 60);
  const m = min % 60;
  if (hours < 24) return hours + ' 小時 ' + m + ' 分';
  const days = Math.floor(hours / 24);
  return days + ' 天 ' + (hours % 24) + ' 小時';
}

function formatLocalTime(iso) {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function cleanReasonText(reason) {
  if (reason === 'unknown-target') return '未知目標代號';
  if (reason === 'standby-is-separate-action') return '待命清單請使用 standby 指令';
  return String(reason);
}

function trimErrorText(error) {
  if (error === 'cannot-detect-foreground') return '無法列舉可見視窗，為安全起見取消本次修剪';
  return String(error || '未知錯誤');
}

function printWarnings(warnings) {
  if (!warnings || !warnings.length) return;
  writeLine('請注意：');
  for (const w of warnings) writeLine('  ! ' + w);
}

/* ------------------------------------------------------------------ *
 * 日誌與程序呼叫
 * ------------------------------------------------------------------ */

function resolveLogDir() {
  if (process.env.RC_LOG_DIR) return path.resolve(process.env.RC_LOG_DIR);
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, APP_NAME, 'logs');
}

function createContext(options, { withLogger = true } = {}) {
  const ctx = { json: !!options.json, logDir: resolveLogDir(), logger: null };
  if (withLogger) {
    try {
      ctx.logger = new AuditLogger(ctx.logDir);
    } catch {
      ctx.logger = null;
    }
  }
  return ctx;
}

function emit(ctx, level, category, message, meta = null) {
  if (ctx.logger) ctx.logger.log(level, category, message, meta);
  if (!ctx.json) writeLine(message);
  else if (level === 'warn' || level === 'error') writeErr(message);
}

function psLogSink(category, ctx, { audit = true, echo = true } = {}) {
  return (e) => {
    const level = ['info', 'warn', 'error', 'success'].includes(e.level) ? e.level : 'info';
    const msg = String(e.msg || '');
    if (audit && ctx.logger) ctx.logger.log(level, category, msg);
    if (!echo) return;
    if (ctx.json) {
      if (level === 'warn' || level === 'error') writeErr(msg);
    } else {
      writeLine('  · ' + msg);
    }
  };
}

function isElevated() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const exe = fs.existsSync(candidate) ? candidate : 'powershell.exe';
  const script = "try { $p = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent(); if ($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'true' } else { 'false' } } catch { 'false' }";
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  return String(r.stdout || '').trim().toLowerCase() === 'true';
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function confirmOrAbort(ctx, options, prompt) {
  if (options.yes) return { ok: true };
  if (!process.stdin.isTTY) {
    const msg = '需要互動確認，但目前不是互動式終端；請加上 -Yes 以明確確認，或使用 -Preview 只預覽。';
    if (ctx.logger) ctx.logger.log('error', 'app', msg);
    if (ctx.json) printJson({ ok: false, error: 'confirmation-required', message: msg });
    else writeErr(msg);
    return { ok: false, exitCode: 1 };
  }
  const answer = await ask(prompt + ' [y/N] ');
  if (/^(y|yes)$/i.test(answer.trim())) return { ok: true };
  if (ctx.json) printJson({ ok: false, canceled: true });
  else writeLine('已取消，未執行任何動作。');
  return { ok: false, exitCode: 0 };
}

/* ------------------------------------------------------------------ *
 * scan
 * ------------------------------------------------------------------ */

function logScanSummary(state, ctx) {
  const mode = state.elevated ? '管理員模式' : '標準使用者模式';
  const avail = state.memory ? state.memory.availMB : '?';
  emit(ctx, 'info', 'scan', `掃描完成（${mode}）：可用記憶體 ${avail} MB，候選背景程序 ${(state.processes || []).length} 個`);
}

function printScan(state) {
  writeLine(`ReleaseCache 掃描結果（${formatLocalTime(new Date(state.scannedAt))}）`);
  writeLine(`模式：${state.elevated ? '管理員模式' : '標準使用者模式'}`);
  const m = state.memory;
  if (m) {
    writeLine(`記憶體：可用 ${fmtMB(m.availMB)} / 總計 ${fmtMB(m.totalMB)}（使用 ${m.usedPct}%）｜待命快取 ${fmtMB(m.standbyMB)}｜已認可 ${fmtMB(m.commitUsedMB)} / ${fmtMB(m.commitLimitMB)}`);
  } else {
    writeLine('記憶體：無法取得');
  }
  if (state.volumes && state.volumes.length) {
    writeLine('磁碟：');
    for (const v of state.volumes) {
      writeLine(`  ${v.drive} 可用 ${v.freeGB} GB / 總計 ${v.totalGB} GB${v.fs ? '（' + v.fs + '）' : ''}`);
    }
  }
  writeLine('快取目標：');
  for (const t of state.targets || []) {
    let status = '';
    if (t.disabledReason) status = `（停用：${t.disabledReason}）`;
    else if (!t.exists) status = '（不存在）';
    const virtual = t.id === 'dns' || t.id === 'standby';
    const size = virtual ? '不佔空間' : fmtBytes(t.bytes);
    const files = virtual ? '' : `（${t.files} 檔）`;
    writeLine(`  [${RISK_LABEL[t.risk] || t.risk}] ${t.id} — ${t.label}：${size}${files}${status}`);
  }
  const procs = state.processes || [];
  writeLine(`背景程序候選（共 ${procs.length} 個，預設不勾選；可用 kill 指令指定 PID）：`);
  if (!procs.length) writeLine('  （無）');
  for (const p of procs) {
    const up = p.uptimeMin !== null && p.uptimeMin !== undefined ? `，已執行 ${fmtUptime(p.uptimeMin)}` : '';
    writeLine(`  PID ${p.pid}  ${p.name}  ${fmtMB(p.wsMB)}  [${RISK_LABEL[p.risk] || p.risk}]${up} — ${p.note || ''}`);
    writeLine(`      ${p.exe}`);
  }
  writeLine(`瀏覽器執行中：${state.running && state.running.length ? state.running.join('、') : '無'}`);
  if (state.errors && state.errors.length) {
    writeLine('掃描警告：');
    for (const e of state.errors) writeLine('  ! ' + e);
  }
}

async function runScan(options, ctx) {
  const state = await actions.scan({ appName: APP_NAME, onLog: psLogSink('scan', ctx) });
  logScanSummary(state, ctx);
  if (ctx.json) {
    printJson({ ok: true, state });
  } else {
    printScan(state);
  }
  return 0;
}

/* ------------------------------------------------------------------ *
 * clean / onekey 共用
 * ------------------------------------------------------------------ */

function printCleanPreview(allowed, rejected) {
  writeLine('清理預覽：');
  for (const t of allowed) {
    const size = t.id === 'dns' ? '不佔空間' : `${fmtBytes(t.bytes)}（${t.files} 檔）`;
    writeLine(`  [${RISK_LABEL[t.risk] || t.risk}] ${t.id} — ${t.label}：${size}`);
  }
  for (const r of rejected) {
    writeLine(`  [拒絕] ${r.id}：${cleanReasonText(r.reason)}`);
  }
}

async function executeClean(ids, state, ctx) {
  const labelOf = (id) => {
    const t = actions.findTarget(id);
    return t ? t.label : id;
  };
  emit(ctx, 'info', 'clean', `開始清理：${ids.map(labelOf).join('、') || '（無）'}`);
  const res = await actions.clean(ids, { elevated: !!state.elevated, onLog: psLogSink('clean', ctx) });
  let manifestPath = null;

  if (res.ok) {
    const mb = (res.totalFreedBytes / 1048576).toFixed(1);
    emit(ctx, 'success', 'clean', `清理完成：刪除 ${res.totalDeleted} 個檔案，釋放 ${mb} MB`);
    for (const it of res.items || []) {
      if (!it.ok) emit(ctx, 'warn', 'clean', `${it.label}：部分項目未完成 ${(it.errors || []).join('; ')}`);
    }
    try {
      manifestPath = writeManifest(path.join(ctx.logDir, 'manifests'), res, {
        app: APP_NAME,
        version: VERSION,
        elevated: !!state.elevated,
      });
      emit(ctx, 'info', 'clean', `清理清單已儲存：${manifestPath}`);
    } catch (err) {
      emit(ctx, 'warn', 'clean', `無法儲存清理清單：${err && err.message ? err.message : err}`);
    }
    for (const it of res.items || []) delete it.paths;
    res.manifestPath = manifestPath;
    if ((res.items || []).some((it) => it.id === 'browserCache' && it.ok)) {
      emit(ctx, 'info', 'clean', '瀏覽器快取已清理；請重新開啟瀏覽器（首次載入網站會稍慢）');
    }
  } else {
    const detail = res.blockers && res.blockers.length ? `（執行中的瀏覽器：${res.blockers.join('、')}）` : '';
    emit(ctx, 'error', 'clean', `清理未執行：${res.error || 'unknown'}${detail}`);
  }
  return res;
}

function printCleanResult(res) {
  if (!res.ok) {
    if (res.rejected && res.rejected.length) {
      for (const r of res.rejected) writeLine(`  拒絕 ${r.id}：${cleanReasonText(r.reason)}`);
    }
    return;
  }
  for (const it of res.items || []) {
    if (it.id === 'dns') {
      writeLine(`  · ${it.label}：${it.ok ? '已清空' : '失敗'}${(it.errors || []).length ? '（' + it.errors.join('; ') + '）' : ''}`);
      continue;
    }
    const extra = [];
    if (it.skippedLocked) extra.push(`略過鎖定 ${it.skippedLocked}`);
    if (it.skippedRecent) extra.push(`保留最近修改 ${it.skippedRecent}`);
    if (it.skippedOther) extra.push(`其他略過 ${it.skippedOther}`);
    if (it.violations && it.violations.length) extra.push(`違規路徑 ${it.violations.length}`);
    writeLine(`  · ${it.label}：${fmtBytes(it.freedBytes)}，刪除 ${it.deleted} 個檔案${extra.length ? '（' + extra.join('、') + '）' : ''}${it.ok ? '' : ' [未完成]'}`);
  }
}

async function runClean(options, ctx) {
  if (!options.ids.length) throw new UsageError('clean 需要 -Ids <目標代號,...>');
  const bad = validateRequestedCleanIds(options.ids);
  if (bad.length) {
    const msg = '清理目標無效：' + bad.map((b) => `${b.id}（${cleanReasonText(b.reason)}）`).join('、');
    if (ctx.logger) ctx.logger.log('error', 'clean', `清理未執行：${msg}`);
    if (ctx.json) printJson({ ok: false, error: 'no-valid-targets', rejected: bad });
    else writeErr(msg);
    return 1;
  }

  const state = await actions.scan({ appName: APP_NAME, onLog: psLogSink('scan', ctx) });
  logScanSummary(state, ctx);
  const { allowed, rejected } = buildCleanPreview(state, options.ids);
  if (!allowed.length) {
    const detail = rejected.length ? '（' + rejected.map((r) => `${r.id}：${cleanReasonText(r.reason)}`).join('、') + '）' : '';
    const msg = '清理未執行：沒有可用的目標' + detail;
    if (ctx.logger) ctx.logger.log('error', 'clean', msg);
    if (ctx.json) printJson({ ok: false, error: 'no-valid-targets', rejected });
    else writeErr(msg);
    return 1;
  }

  const warnings = [];
  for (const t of allowed) {
    if (t.risk !== 'safe' && t.note) warnings.push(`${t.label}：${t.note}`);
  }

  if (ctx.json) {
    if (options.preview) {
      printJson({ ok: true, preview: true, targetIds: allowed.map((t) => t.id), targets: allowed, rejected, warnings, elevated: !!state.elevated });
      return 0;
    }
  } else {
    printCleanPreview(allowed, rejected);
    printWarnings(warnings);
    if (options.preview) {
      writeLine('（預覽模式：未執行任何清理）');
      return 0;
    }
  }

  const conf = await confirmOrAbort(ctx, options, `確認清理以上 ${allowed.length} 個項目？`);
  if (!conf.ok) return conf.exitCode;

  const res = await executeClean(allowed.map((t) => t.id), state, ctx);
  if (ctx.json) printJson(res);
  else printCleanResult(res);
  return res.ok ? 0 : 1;
}

async function runOneKey(options, ctx) {
  const state = await actions.scan({ appName: APP_NAME, onLog: psLogSink('scan', ctx) });
  logScanSummary(state, ctx);
  const ids = oneKeyTargetIds(state);
  const targets = ids.map((id) => state.targets.find((t) => t.id === id)).filter(Boolean);
  const warnings = [];
  for (const t of targets) {
    if (t.risk !== 'safe' && t.note) warnings.push(`${t.label}：${t.note}`);
  }
  if (options.trim) {
    warnings.push('記憶體修剪：可用記憶體數字會上升，但被移出的頁面之後要從分頁檔讀回，可能造成短暫卡頓與磁碟讀取增加；有可見視窗的程序（含前景應用程式與瀏覽器）會自動跳過，只修剪背景程序。');
  }
  const bytes = targets.reduce((s, t) => s + (t.bytes || 0), 0);
  const summary = `將處理 ${targets.length} 個快取項目${options.trim ? '並修剪記憶體' : ''}，預估可釋放 ${fmtBytes(bytes)}。`;

  if (ctx.json) {
    if (options.preview) {
      printJson({ ok: true, preview: true, targetIds: ids, targets, trim: !!options.trim, warnings, elevated: !!state.elevated });
      return 0;
    }
  } else {
    writeLine(`一鍵安全釋放預覽：${summary}`);
    if (!targets.length) writeLine('  （沒有可用的安全快取目標）');
    for (const t of targets) {
      const size = t.id === 'dns' ? '不佔空間' : `${fmtBytes(t.bytes)}（${t.files} 檔）`;
      writeLine(`  [${RISK_LABEL[t.risk] || t.risk}] ${t.id} — ${t.label}：${size}`);
    }
    if (options.trim) writeLine('  + 記憶體工作集修剪（僅背景程序，跳過有可見視窗的程序）');
    printWarnings(warnings);
    if (options.preview) {
      writeLine('（預覽模式：未執行任何動作）');
      return 0;
    }
  }

  if (!targets.length && !options.trim) {
    if (ctx.json) printJson({ ok: true, targetIds: [], message: '沒有可用的安全快取目標' });
    else writeLine('沒有可用的安全快取目標，未執行任何動作。');
    return 0;
  }

  const prompt = options.trim && targets.length
    ? '確認執行一鍵安全釋放（含記憶體修剪）？'
    : options.trim
      ? '確認執行記憶體修剪？'
      : '確認執行一鍵安全釋放？';
  const conf = await confirmOrAbort(ctx, options, prompt);
  if (!conf.ok) return conf.exitCode;

  let cleanRes = null;
  if (targets.length) cleanRes = await executeClean(ids, state, ctx);
  let trimRes = null;
  if (options.trim) trimRes = await executeTrim({ skipForeground: true, minWsMB: 30, dryRun: false }, ctx);

  const ok = (cleanRes ? cleanRes.ok : true) && (trimRes ? trimRes.ok : true);
  if (ctx.json) {
    printJson({ ok, clean: cleanRes, trim: trimRes });
  } else {
    if (cleanRes) printCleanResult(cleanRes);
    if (trimRes) printTrimResult(trimRes);
  }
  return ok ? 0 : 1;
}

/* ------------------------------------------------------------------ *
 * trim
 * ------------------------------------------------------------------ */

async function executeTrim(trimOpts, ctx) {
  const { skipForeground = true, minWsMB = 30, dryRun = false } = trimOpts;
  if (!dryRun) {
    emit(ctx, 'info', 'memory', `開始修剪使用者程序工作集（EmptyWorkingSet，${skipForeground ? '僅背景程序' : '含前景程序'}）`);
  }
  const res = await actions.trimMemory({
    appName: APP_NAME,
    onLog: psLogSink('memory', ctx, { audit: !dryRun }),
    skipForeground,
    minWsMB,
    dryRun,
  });
  if (dryRun) return res;
  if (res.ok) {
    const skippedFg = res.skippedForegroundCount || 0;
    emit(ctx, 'success', 'memory', `記憶體修剪完成：${res.trimmedCount} 個程序，工作集 ${res.wsBeforeMB} MB → ${res.wsAfterMB} MB${skippedFg ? `（已跳過 ${skippedFg} 個有前景視窗的程序）` : ''}`);
  } else {
    emit(ctx, 'error', 'memory', `記憶體修剪失敗：${trimErrorText(res.error)}`);
  }
  return res;
}

function printTrimPreview(preview, { skipForeground, minWsMB }) {
  writeLine(`記憶體修剪預覽（工作集 ≥ ${minWsMB} MB，${skipForeground ? '僅背景程序，跳過有可見視窗的程序' : '包含有可見視窗的程序'}）：`);
  const cands = preview.candidates || [];
  if (!cands.length) {
    writeLine('  （沒有符合條件的背景程序）');
  } else {
    const sum = cands.reduce((s, p) => s + (p.wsMB || 0), 0);
    writeLine(`  將修剪 ${preview.candidateCount} 個程序，工作集合計 ${fmtMB(sum)}：`);
    for (const p of cands.slice(0, 30)) writeLine(`    PID ${p.pid}  ${p.name}  ${fmtMB(p.wsMB)}`);
    if (cands.length > 30) writeLine(`    …另有 ${cands.length - 30} 個`);
  }
  if (skipForeground) writeLine(`  跳過有可見視窗的程序：${preview.skippedForegroundCount || 0} 個`);
  if (preview.before) writeLine(`  目前可用記憶體：${fmtMB(preview.before.availMB)}；待命快取：${fmtMB(preview.before.standbyMB)}`);
}

function printTrimResult(res) {
  if (!res.ok) return;
  if (res.before && res.after) {
    writeLine(`  可用記憶體：${fmtMB(res.before.availMB)} → ${fmtMB(res.after.availMB)}；待命快取：${fmtMB(res.before.standbyMB)} → ${fmtMB(res.after.standbyMB)}`);
  }
  const trimmed = res.trimmed || [];
  for (const t of trimmed.slice(0, 15)) writeLine(`    PID ${t.pid}  ${t.name}  ${fmtMB(t.beforeMB)} → ${fmtMB(t.afterMB)}`);
  if (trimmed.length > 15) writeLine(`    …另有 ${trimmed.length - 15} 個`);
  if (res.failed) writeLine(`  失敗：${res.failed} 個`);
}

async function runTrim(options, ctx) {
  const skipForeground = !options.includeforeground;
  const minWsMB = options.minws === null ? 30 : options.minws;
  const preview = await actions.trimMemory({
    appName: APP_NAME,
    onLog: psLogSink('memory', ctx, { audit: false, echo: false }),
    skipForeground,
    minWsMB,
    dryRun: true,
  });
  if (!preview.ok) {
    const msg = '記憶體修剪預覽失敗：' + trimErrorText(preview.error);
    if (ctx.logger) ctx.logger.log('error', 'memory', msg);
    if (ctx.json) printJson(preview);
    else writeErr(msg);
    return 1;
  }

  const cands = preview.candidates || [];
  const warnings = [
    '可用記憶體數字會上升，但被移出的頁面之後需要從分頁檔讀回，可能造成短暫卡頓與磁碟讀取增加。',
    '有可見視窗的程序（包含瀏覽器、通訊軟體、編輯器）會自動跳過；背景程序仍可能在您使用其功能時短暫受影響。',
    '這不是持續的效能優化：Windows 本身就會依需求管理記憶體，建議只在記憶體吃緊時使用。',
  ];
  if (!skipForeground) {
    warnings.unshift('你已指定 -IncludeForeground：有可見視窗的程序（包含前景應用程式）也會被修剪，可能造成正在操作的程式明顯卡頓。');
  }

  if (ctx.json) {
    if (options.preview || options.dryrun) {
      printJson({ ...preview, warnings });
      return 0;
    }
  } else {
    printTrimPreview(preview, { skipForeground, minWsMB });
    printWarnings(warnings);
    if (options.preview || options.dryrun) {
      writeLine('（預覽模式：未執行任何修剪）');
      return 0;
    }
  }

  if (!cands.length) {
    if (ctx.json) printJson({ ...preview, warnings, executed: false });
    else writeLine('沒有符合條件的背景程序，未執行任何修剪。');
    return 0;
  }

  const conf = await confirmOrAbort(ctx, options, `確認修剪以上 ${cands.length} 個背景程序的工作集？`);
  if (!conf.ok) return conf.exitCode;

  const res = await executeTrim({ skipForeground, minWsMB, dryRun: false }, ctx);
  if (ctx.json) printJson(res);
  else printTrimResult(res);
  return res.ok ? 0 : 1;
}

/* ------------------------------------------------------------------ *
 * standby
 * ------------------------------------------------------------------ */

function printStandbyResult(res) {
  if (res.ok) {
    writeLine(`  ntStatus：${res.ntStatus || '—'}；系統檔案快取重設：${res.cacheFlushed ? '是' : '否'}`);
    if (res.before && res.after) {
      writeLine(`  可用記憶體：${fmtMB(res.before.availMB)} → ${fmtMB(res.after.availMB)}；待命快取：${fmtMB(res.before.standbyMB)} → ${fmtMB(res.after.standbyMB)}`);
    }
  } else if (res.reason === 'not-elevated') {
    writeLine('需要管理員權限：請使用 -Admin 重新啟動。');
  } else {
    writeLine('清空待命清單失敗：' + (res.error || res.ntStatus || res.reason || '未知錯誤'));
  }
}

async function runStandby(options, ctx) {
  const warnings = [
    '待命清單是有用的磁碟快取：清空後「可用記憶體」數字會上升，但接下來開啟程式與檔案可能變慢。',
    '不建議在記憶體充足時使用；若目前正在執行大量磁碟工作，請避免同時操作。',
  ];

  if (options.preview) {
    if (ctx.json) {
      printJson({ ok: true, preview: true, requiresAdmin: true, warnings });
    } else {
      writeLine('待命清單與系統檔案快取清理預覽：');
      writeLine('  將呼叫 NtSetSystemInformation(MemoryPurgeStandbyList) 清空待命清單，並重設系統檔案快取大小。');
      writeLine('  需要管理員權限。');
      printWarnings(warnings);
      writeLine('（預覽模式：未執行任何動作）');
    }
    return 0;
  }

  if (!isElevated()) {
    const msg = '清空待命清單需要管理員權限；請以管理員開啟 PowerShell，或在指令加上 -Admin 重新啟動（會出現 UAC 提示）。';
    if (ctx.logger) ctx.logger.log('warn', 'standby', '待命清單清理需要管理員權限，已取消');
    if (ctx.json) printJson({ ok: false, reason: 'not-elevated', error: 'not-elevated' });
    else writeErr(msg);
    return 1;
  }

  if (!ctx.json) {
    writeLine('待命清單與系統檔案快取清理：');
    writeLine('  將呼叫 NtSetSystemInformation(MemoryPurgeStandbyList) 清空待命清單，並重設系統檔案快取大小。');
    printWarnings(warnings);
  }

  const conf = await confirmOrAbort(ctx, options, '確認清空待命清單與系統檔案快取？');
  if (!conf.ok) return conf.exitCode;

  emit(ctx, 'info', 'standby', '開始清空待命清單與系統檔案快取');
  const res = await actions.purgeStandby({ onLog: psLogSink('standby', ctx) });
  if (res.ok) {
    const b = res.before ? res.before.standbyMB : '?';
    const a = res.after ? res.after.standbyMB : '?';
    emit(ctx, 'success', 'standby', `待命清單已清空：${b} MB → ${a} MB`);
  } else if (res.reason === 'not-elevated') {
    emit(ctx, 'warn', 'standby', '待命清單清理需要管理員權限，已取消');
  } else {
    emit(ctx, 'error', 'standby', `待命清單清理失敗：${res.error || res.ntStatus || res.reason || 'unknown'}`);
  }
  if (ctx.json) printJson(res);
  else printStandbyResult(res);
  return res.ok ? 0 : 1;
}

/* ------------------------------------------------------------------ *
 * kill
 * ------------------------------------------------------------------ */

function pickProcessFields(p) {
  return {
    pid: p.pid,
    name: p.name,
    exe: p.exe,
    started: p.started || null,
    wsMB: p.wsMB,
    uptimeMin: p.uptimeMin,
    risk: p.risk,
    note: p.note,
  };
}

function printKillResult(res) {
  if (!res.ok) return;
  for (const it of res.items || []) {
    if (it.ok) {
      const method = it.method === 'close-window' ? '正常關閉' : it.method === 'force-kill' ? '強制結束' : (it.reason || '已結束');
      writeLine(`  · ${it.name} (PID ${it.pid})：${method}，約 ${fmtMB(it.freedMB || 0)}`);
    } else {
      writeLine(`  ! ${it.name} (PID ${it.pid})：未關閉（${it.reason}${it.error ? '：' + it.error : ''}）`);
    }
  }
}

async function runKill(options, ctx) {
  if (options.lowrisk && options.pids.length) throw new UsageError('kill 的 -Pids 與 -LowRisk 只能擇一使用');
  if (!options.lowrisk && !options.pids.length) throw new UsageError('kill 需要 -Pids <PID,...> 或 -LowRisk');
  if (!options.lowrisk) {
    for (const raw of options.pids) {
      if (!/^\d+$/.test(raw)) throw new UsageError(`無效的 PID：${raw}`);
      const pid = Number(raw);
      if (pid <= 4) throw new UsageError(`PID ${pid} 不可終止`);
    }
  }

  const state = await actions.scan({ appName: APP_NAME, onLog: psLogSink('scan', ctx) });
  logScanSummary(state, ctx);
  const sel = selectProcessesForKill(state, options);
  if (sel.error) {
    const msg = '程序不在可關閉候選清單中（可能受保護、非使用者安裝、有前景視窗，或工作集低於 30 MB）：' + sel.rejected.map((r) => `PID ${r.pid}`).join('、');
    if (ctx.logger) ctx.logger.log('error', 'process', `關閉程序未執行：${msg}`);
    if (ctx.json) printJson({ ok: false, error: sel.error, rejected: sel.rejected });
    else writeErr(msg);
    return 1;
  }

  const selected = sel.selected;
  if (!selected.length) {
    if (ctx.json) printJson({ ok: true, selected: [], message: options.lowrisk ? '沒有低風險候選程序' : '沒有符合條件的程序' });
    else writeLine(options.lowrisk ? '沒有低風險的候選程序。' : '沒有符合條件的程序。');
    return 0;
  }

  const warnings = [
    '正常關閉會給程式機會儲存資料；但若 2.5 秒內未結束仍會強制終止，未儲存的內容可能遺失。',
    '若程式正在同步、下載、燒錄或備份，這些工作中斷後可能需要在程式內重新啟動。',
    '被終止的程式不會自動重新啟動；若它是常駐工具，相關功能（快捷鍵、通知、桌面效果等）會停止直到你再次開啟它。',
    '終止前會再次驗證 PID、名稱、路徑與啟動時間；身分不符或落在保護清單的程序會被拒絕。',
  ];

  if (ctx.json) {
    if (options.preview) {
      printJson({ ok: true, preview: true, targets: selected.map(pickProcessFields), warnings });
      return 0;
    }
  } else {
    const totalWs = selected.reduce((s, p) => s + (p.wsMB || 0), 0);
    writeLine(`關閉程序預覽：共 ${selected.length} 個，工作集合計 ${fmtMB(totalWs)}`);
    for (const p of selected) {
      writeLine(`  PID ${p.pid}  ${p.name}  ${fmtMB(p.wsMB)}  [${RISK_LABEL[p.risk] || p.risk}] — ${p.note || ''}`);
      writeLine(`      ${p.exe}`);
    }
    printWarnings(warnings);
    if (options.preview) {
      writeLine('（預覽模式：未執行任何動作）');
      return 0;
    }
  }

  const conf = await confirmOrAbort(ctx, options, `確認關閉以上 ${selected.length} 個背景程序？`);
  if (!conf.ok) return conf.exitCode;

  const names = selected.map((p) => `${p.name}(${p.pid})`).join('、');
  emit(ctx, 'warn', 'process', `要求關閉背景程序：${names || '（無）'}`);
  const targets = selected.map((p) => ({ pid: p.pid, name: p.name, exe: p.exe, started: p.started || null }));
  const res = await actions.killProcesses(targets, { appName: APP_NAME, onLog: psLogSink('process', ctx) });
  if (res.ok) {
    const items = res.items || [];
    const okCount = items.filter((i) => i.ok).length;
    const graceful = items.filter((i) => i.ok && i.method === 'close-window').length;
    emit(ctx, okCount ? 'success' : 'warn', 'process', `背景程序處理完成：成功 ${okCount} / ${items.length}${graceful ? `（其中 ${graceful} 個正常關閉）` : ''}`);
    for (const it of items) {
      if (!it.ok) emit(ctx, 'warn', 'process', `${it.name} (PID ${it.pid}) 未關閉：${it.reason}`);
    }
  } else {
    emit(ctx, 'error', 'process', `關閉程序未執行：${res.error || 'unknown'}`);
  }
  if (ctx.json) printJson(res);
  else printKillResult(res);
  return res.ok ? 0 : 1;
}

/* ------------------------------------------------------------------ *
 * logs
 * ------------------------------------------------------------------ */

function runLogs(options, ctx) {
  const logDir = ctx.logDir;
  if (options.path) {
    if (ctx.json) printJson({ ok: true, logDir });
    else writeLine(logDir);
    return 0;
  }

  const day = new Date().toISOString().slice(0, 10);
  const todayFile = path.join(logDir, `audit-${day}.log`);

  if (options.exportRequested) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
    let target = options.export;
    if (!target) {
      target = path.join(os.homedir(), 'Documents', `ReleaseCache-audit-${stamp}.log`);
    } else {
      target = path.resolve(target);
      try {
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
          target = path.join(target, `ReleaseCache-audit-${stamp}.log`);
        }
      } catch { /* ignore */ }
    }

    let content = '';
    let fromFile = false;
    try {
      if (fs.existsSync(todayFile)) {
        content = fs.readFileSync(todayFile, 'utf8');
        fromFile = true;
      }
    } catch { /* ignore */ }

    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    } catch (err) {
      const msg = '匯出審計日誌失敗：' + (err && err.message ? err.message : err);
      if (ctx.json) printJson({ ok: false, error: msg });
      else writeErr(msg);
      return 1;
    }

    try {
      const logger = new AuditLogger(logDir);
      logger.log('info', 'app', `審計日誌已匯出：${target}`);
    } catch { /* ignore */ }

    if (ctx.json) printJson({ ok: true, filePath: target });
    else writeLine(`審計日誌已匯出：${target}${fromFile ? '' : '（今日尚無紀錄，已匯出空檔案）'}`);
    return 0;
  }

  let entries = [];
  if (fs.existsSync(todayFile)) {
    const lines = fs.readFileSync(todayFile, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line));
      } catch { /* 忽略格式錯誤的行 */ }
    }
  }
  const tail = options.tail === null ? 20 : options.tail;
  const recent = entries.slice(-tail);

  if (ctx.json) {
    printJson({ ok: true, logDir, file: todayFile, total: entries.length, entries: recent });
    return 0;
  }
  writeLine(`日誌資料夾：${logDir}`);
  writeLine(`今日日誌：${todayFile}${fs.existsSync(todayFile) ? '' : '（尚無紀錄）'}`);
  if (!recent.length) return 0;
  writeLine(`最近 ${recent.length} / ${entries.length} 筆：`);
  for (const e of recent) {
    const t = formatLocalTime(e.time);
    const lvl = String(e.level || 'info').toUpperCase();
    const cat = CATEGORY_LABEL[e.category] || e.category || '';
    writeLine(`  [${t}] [${lvl}] [${cat}] ${e.message}`);
  }
  return 0;
}

/* ------------------------------------------------------------------ *
 * ui（本機瀏覽器介面）
 * ------------------------------------------------------------------ */

function openInBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
  } catch { /* ignore */ }
}

async function runUi(options, ctx) {
  if (options.admin) {
    writeErr('錯誤：-Admin 需透過 PowerShell 命令檔處理 UAC；請執行 .\\cli\\rc.ps1 ui -Admin（或 .\\cli\\rc.ps1 -Admin ui）。');
    return 2;
  }
  const port = options.port === null ? 0 : options.port;
  let started;
  try {
    started = await startUiServer({ logDir: ctx.logDir, port });
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      writeErr(`錯誤：連接埠 ${port} 已被使用，請改用其他 -Port，或省略 -Port 由系統自動選擇。`);
    } else {
      writeErr('錯誤：無法啟動本機介面：' + (err && err.message ? err.message : err));
    }
    return 1;
  }
  writeLine(`ReleaseCache 本機介面已啟動：${started.url}`);
  writeLine('此網址包含一次性存取權杖，僅限本機使用；按 Ctrl+C 結束（關閉此視窗即停止服務）。');
  if (!options.noopen) {
    openInBrowser(started.url);
    writeLine('已嘗試以預設瀏覽器開啟；若沒有自動開啟，請複製上方網址到瀏覽器。');
  }
  await new Promise((resolve) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      started.close().then(resolve, resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    started.server.once('close', resolve);
  });
  return 0;
}

/* ------------------------------------------------------------------ *
 * 說明
 * ------------------------------------------------------------------ */

function printHelp() {
  writeLine(`ReleaseCache CLI ${VERSION} — 用 PowerShell 指令操作 ReleaseCache

用法：
  powershell -ExecutionPolicy Bypass -File .\\cli\\rc.ps1 <指令> [選項]
  .\\cli\\rc.ps1 <指令> [選項]

指令：
  ui                  開啟本機瀏覽器操作介面（不需 Electron 或 ReleaseCache.exe）
  scan                掃描記憶體、磁碟、快取目標與可關閉的背景程序
  onekey              一鍵安全釋放（安全快取；-Trim 可同時修剪記憶體）
  clean -Ids <清單>   清理指定快取目標（只接受 policy 定義的代號）
  trim                修剪背景程序工作集（先預覽，確認後執行）
  standby             清空待命清單與系統檔案快取（需管理員）
  kill                關閉背景程序（-Pids <PID,...> 或 -LowRisk）
  logs                顯示今日審計日誌（-Tail N、-Export [檔案]、-Path）
  help / version

常用選項：
  -Ids <清單>         目標代號，以逗號或空格分隔（見 scan 的 target id）
  -Pids <清單>        程序 PID，以逗號或空格分隔
  -LowRisk            kill 時只選取低風險候選程序
  -Trim               onekey 時同時修剪記憶體工作集
  -Preview            只顯示預覽，不執行任何動作（trim 用 -DryRun）
  -Yes                略過互動確認（仍會先顯示預覽；非互動環境必須加）
  -IncludeForeground  trim 時包含有可見視窗的程序（風險較高）
  -MinWsMB <N>        trim 的最小工作集門檻（預設 30 MB）
  -Json               輸出 JSON 到 stdout（PS 日誌改到 stderr）
  -Admin              以管理員身分重新啟動（會出現 UAC；可放在指令前後）
  -Port <N>           ui 使用的本機連接埠（預設 0＝自動選擇；佔用時會報錯）
  -NoOpen             ui 只啟動本機伺服器，不開啟瀏覽器
  -Tail <N>           logs 顯示最近 N 筆（預設 20）
  -Export [檔案]      logs 匯出今日日誌（未指定檔案時存到文件資料夾）

範例：
  .\\cli\\rc.ps1 ui
  .\\cli\\rc.ps1 ui -Port 43100
  .\\cli\\rc.ps1 ui -NoOpen
  .\\cli\\rc.ps1 -Admin ui
  .\\cli\\rc.ps1 scan
  .\\cli\\rc.ps1 onekey -Preview
  .\\cli\\rc.ps1 onekey -Yes
  .\\cli\\rc.ps1 clean -Ids userTemp,dns -Preview
  .\\cli\\rc.ps1 clean -Ids browserCache -Yes
  .\\cli\\rc.ps1 trim -DryRun
  .\\cli\\rc.ps1 trim -Yes
  .\\cli\\rc.ps1 kill -LowRisk -Preview
  .\\cli\\rc.ps1 kill -Pids 1234,5678
  .\\cli\\rc.ps1 -Admin onekey -Yes
  .\\cli\\rc.ps1 -Admin standby -Yes
  .\\cli\\rc.ps1 logs -Tail 50
  .\\cli\\rc.ps1 logs -Export .\\ReleaseCache-audit.log

本機瀏覽器介面（ui）：
  * 只監聽 127.0.0.1，每次啟動產生一次性存取權杖，並檢查 Host 與 Origin，
    防範本機其他程式或網頁跨站呼叫；API 需同時帶 Cookie 與 X-RC-Token 標頭。
  * 所有動作仍與 GUI 共用 src/main 的 policy／actions／manifest／logger，
    安全規則完全一致；操作結果寫入相同的審計日誌與 manifest。
  * 介面的「以管理員重新啟動」按鈕在瀏覽器版無法直接提權，會提示改用
    .\\cli\\rc.ps1 ui -Admin（會出現 UAC）。
  * 若介面開在 Chrome 等瀏覽器，該瀏覽器執行中時「瀏覽器快取」項目會被
    依政策停用（與 GUI 行為一致）；要清理瀏覽器快取，請先關閉瀏覽器，
    或改用 clean -Ids browserCache。
  * 結束：在 PowerShell 視窗按 Ctrl+C，或關閉該視窗；服務只存活於執行期間。

安全：
  * 清理只接受 policy.js 定義的目標代號，不接受任意路徑。
  * 破壞性動作一律先顯示預覽並要求確認；-Yes 只略過確認，不會略過預覽與安全檢查。
  * 非互動環境（管線／排程）未加 -Yes 時會拒絕執行。
  * 所有動作寫入 %APPDATA%\\ReleaseCache\\logs\\audit-YYYY-MM-DD.log；
    清理另寫入 logs\\manifests\\manifest-*.json。
  * 需要 Node.js（與 npm install / npm run pack 相同）。`);
}

/* ------------------------------------------------------------------ *
 * 主程式
 * ------------------------------------------------------------------ */

async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      writeErr('錯誤：' + err.message);
      writeErr('執行 help 查看用法。');
      return 2;
    }
    throw err;
  }

  const { command, options } = parsed;
  const cmd = command ? String(command).toLowerCase() : 'help';

  if (cmd === 'help' || options.help) {
    printHelp();
    return 0;
  }
  if (cmd === 'version' || options.version) {
    writeLine(`ReleaseCache CLI ${VERSION}`);
    return 0;
  }

  try {
    if (cmd === 'ui') {
      rejectUnsupported(cmd, options, ['port', 'noopen', 'admin']);
      return await runUi(options, createContext(options, { withLogger: false }));
    }
    if (cmd === 'scan') {
      rejectUnsupported(cmd, options, ['json']);
      return await runScan(options, createContext(options));
    }
    if (cmd === 'onekey') {
      rejectUnsupported(cmd, options, ['json', 'yes', 'preview', 'trim']);
      return await runOneKey(options, createContext(options));
    }
    if (cmd === 'clean') {
      rejectUnsupported(cmd, options, ['json', 'yes', 'preview', 'ids']);
      return await runClean(options, createContext(options));
    }
    if (cmd === 'trim') {
      rejectUnsupported(cmd, options, ['json', 'yes', 'preview', 'dryrun', 'includeforeground', 'minws']);
      return await runTrim(options, createContext(options));
    }
    if (cmd === 'standby') {
      rejectUnsupported(cmd, options, ['json', 'yes', 'preview']);
      return await runStandby(options, createContext(options));
    }
    if (cmd === 'kill') {
      rejectUnsupported(cmd, options, ['json', 'yes', 'preview', 'pids', 'lowrisk']);
      return await runKill(options, createContext(options));
    }
    if (cmd === 'logs') {
      rejectUnsupported(cmd, options, ['json', 'tail', 'export', 'path']);
      return runLogs(options, createContext(options, { withLogger: false }));
    }
    throw new UsageError(`未知指令：${command}`);
  } catch (err) {
    if (err instanceof UsageError) {
      writeErr('錯誤：' + err.message);
      writeErr('執行 help 查看用法。');
      return 2;
    }
    writeErr('錯誤：' + (err && err.message ? err.message : err));
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    writeErr('錯誤：' + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  });
}

module.exports = {
  UsageError,
  parseArgs,
  oneKeyTargetIds,
  validateRequestedCleanIds,
  buildCleanPreview,
  selectProcessesForKill,
  fmtBytes,
  fmtMB,
  main,
  runUi,
  openInBrowser,
};
