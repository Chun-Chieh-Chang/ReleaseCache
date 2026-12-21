'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { runScript } = require('./ps-runner');
const policy = require('./policy');

const execFileAsync = promisify(execFile);

const SELF_NAMES = ['releasecache', 'electron'];

let scanCache = { at: 0, state: null };

/**
 * 即時查詢目前執行中的映像名稱（小寫，含 .exe）。
 * 回傳 null 代表查詢失敗，呼叫端必須採「失敗即拒絕」策略。
 */
async function listRunningImages() {
  try {
    const { stdout } = await execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const set = new Set();
    for (const line of String(stdout).split(/\r?\n/)) {
      if (!line.trim()) continue;
      const match = line.match(/^"((?:[^"]|"")*)"/);
      if (match) set.add(match[1].toLowerCase());
    }
    return set;
  } catch {
    return null;
  }
}

function selfNamesFor(appName) {
  const names = new Set(SELF_NAMES);
  if (appName) names.add(String(appName).toLowerCase());
  return [...names];
}

function describeTarget(t, scanInfo, elevated, running) {
  let disabledReason = null;
  if (t.requiresAdmin && !elevated) {
    disabledReason = '需要管理員權限';
  } else if (t.blockedByProcesses) {
    const blockers = t.blockedByProcesses.filter((b) => running.has(b.toLowerCase()));
    if (blockers.length) {
      disabledReason = '請先關閉：' + blockers.map((b) => b.replace(/\.exe$/i, '')).join('、');
    }
  }

  const isVirtual = t.kind === 'dnscache' || t.kind === 'standby';
  return {
    id: t.id,
    label: t.label,
    description: t.description,
    risk: t.risk,
    requiresAdmin: !!t.requiresAdmin,
    defaultOn: !!t.defaultOn,
    note: t.note,
    kind: t.kind === 'standby' ? 'standby' : 'clean',
    bytes: scanInfo ? scanInfo.bytes : 0,
    files: scanInfo ? scanInfo.files : 0,
    exists: scanInfo ? scanInfo.exists : isVirtual,
    disabledReason,
  };
}

async function scan({ appName = 'ReleaseCache', onLog = null } = {}) {
  const targets = policy.buildCacheTargets();
  const targetSpecs = targets
    .filter((t) => t.paths.length && (t.kind === 'dir' || t.kind === 'glob'))
    .map((t) => ({
      id: t.id,
      kind: t.kind,
      paths: t.paths,
    }));

  const raw = await runScript(
    'scan',
    {
      targets: targetSpecs,
      processPolicy: policy.buildProcessPolicy(process.pid, selfNamesFor(appName)),
      watchProcesses: policy.BROWSER_PROCESSES,
    },
    { onLog, timeoutMs: 120000 }
  );
  if (raw.runnerError) throw new Error(raw.error || 'scan failed');

  const elevated = !!raw.elevated;
  const running = new Set((raw.running || []).map((s) => String(s).toLowerCase()));
  const scanMap = new Map((raw.targets || []).map((t) => [t.id, t]));

  const outTargets = targets.map((t) => describeTarget(t, scanMap.get(t.id), elevated, running));

  const now = Date.now();
  const processes = (raw.processes || [])
    .map((p) => {
      const cls = policy.classifyProcess(p.name, p.exe);
      if (!cls) return null;
      const startedMs = p.started ? Date.parse(p.started) : NaN;
      return {
        pid: p.pid,
        name: p.name,
        exe: p.exe,
        wsMB: p.wsMB,
        started: p.started || null,
        uptimeMin: Number.isFinite(startedMs) ? Math.max(0, Math.round((now - startedMs) / 60000)) : null,
        risk: cls.risk,
        note: cls.note,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.wsMB - a.wsMB);

  const state = {
    scannedAt: now,
    elevated,
    memory: raw.memory || null,
    volumes: raw.volumes || [],
    targets: outTargets,
    processes,
    running: [...running],
    errors: raw.errors || [],
  };

  scanCache = { at: now, state };
  return state;
}

function getCachedState() {
  return scanCache.state;
}

function findTarget(id) {
  return policy.buildCacheTargets().find((t) => t.id === id) || null;
}

function buildCleanSpec(ids) {
  const unique = [...new Set((ids || []).map((s) => String(s)))];
  const items = [];
  const allowedRoots = new Set();
  const skipped = [];

  for (const id of unique) {
    const t = findTarget(id);
    if (!t) { skipped.push({ id, reason: 'unknown-target' }); continue; }
    if (t.kind === 'standby') { skipped.push({ id, reason: 'not-a-clean-target' }); continue; }

    if (t.kind === 'dnscache') {
      items.push({ id: t.id, kind: 'dnscache', paths: [] });
      continue;
    }

    if (t.kind === 'glob') {
      const paths = t.paths.filter((p) => p);
      for (const p of paths) allowedRoots.add(path.dirname(p));
      if (paths.length) items.push({ id: t.id, kind: 'glob', paths });
      else skipped.push({ id, reason: 'no-paths' });
      continue;
    }

    const paths = t.paths.filter((p) => p);
    for (const p of paths) allowedRoots.add(p);
    if (paths.length) items.push({ id: t.id, kind: 'dir', paths });
    else skipped.push({ id, reason: 'no-paths' });
  }

  return { items, allowedRoots: [...allowedRoots], skipped };
}

/**
 * 清理指定的快取目標。ids 只接受 policy 內定義的目標代號，不接受任何路徑。
 */
async function clean(ids, { elevated, onLog = null } = {}) {
  const targets = policy.buildCacheTargets();
  const requested = [...new Set((ids || []).map((s) => String(s)))];
  const allowed = [];
  const rejected = [];

  // 掃描快取可能已過期（例如掃描後才開啟 Chrome），因此清理前即時複查執行中的程序。
  const needsLiveCheck = requested.some((id) => {
    const t = targets.find((x) => x.id === id);
    return t && t.blockedByProcesses;
  });
  const runningNow = needsLiveCheck ? await listRunningImages() : new Set();
  if (needsLiveCheck && runningNow === null) {
    return { ok: false, error: 'cannot-verify-browser-state', blockers: [], rejected: [] };
  }

  for (const id of requested) {
    const t = targets.find((x) => x.id === id);
    if (!t) { rejected.push({ id, reason: 'unknown-target' }); continue; }
    if (t.kind === 'standby') { rejected.push({ id, reason: 'standby-is-separate-action' }); continue; }
    if (t.requiresAdmin && !elevated) { rejected.push({ id, reason: 'requires-admin' }); continue; }
    if (t.blockedByProcesses) {
      const blockers = t.blockedByProcesses.filter((b) => runningNow.has(b.toLowerCase()));
      if (blockers.length) { rejected.push({ id, reason: 'blocked-by-running', blockers }); continue; }
    }
    allowed.push(t);
  }

  if (!allowed.length) {
    const blockedRejections = rejected.filter((r) => r.reason === 'blocked-by-running');
    const blockers = [...new Set(blockedRejections.flatMap((r) => r.blockers))];
    return {
      ok: false,
      error: blockedRejections.length ? 'blocked-by-running' : 'no-valid-targets',
      blockers,
      rejected,
    };
  }

  const spec = buildCleanSpec(allowed.map((t) => t.id));
  const raw = await runScript('clean', { ...spec, skipRecentMinutes: 10 }, { onLog, timeoutMs: 300000 });

  if (raw.runnerError) {
    return { ok: false, error: raw.error, rejected };
  }

  const items = (raw.items || []).map((r) => {
    const t = allowed.find((x) => x.id === r.id);
    return {
      id: r.id,
      label: t ? t.label : r.id,
      ok: r.ok !== false,
      freedBytes: r.freedBytes || 0,
      deleted: r.deleted || 0,
      skippedLocked: r.skippedLocked || 0,
      skippedRecent: r.skippedRecent || 0,
      skippedOther: r.skippedOther || 0,
      violations: r.violations || [],
      errors: r.errors || [],
      paths: Array.isArray(r.paths) ? r.paths : [],
      pathsTruncated: !!r.pathsTruncated,
    };
  });

  return {
    ok: true,
    items,
    rejected,
    totalFreedBytes: raw.totalFreedBytes || 0,
    totalDeleted: raw.totalDeleted || 0,
  };
}

async function trimMemory({ appName = 'ReleaseCache', onLog = null, skipForeground = true, minWsMB = 30, dryRun = false } = {}) {
  const raw = await runScript(
    'trim',
    {
      processPolicy: policy.buildProcessPolicy(process.pid, selfNamesFor(appName)),
      minWsMB,
      skipForeground: skipForeground !== false,
      dryRun: !!dryRun,
    },
    { onLog, timeoutMs: 120000 }
  );
  if (raw.runnerError) return { ok: false, error: raw.error };
  return raw;
}

async function purgeStandby({ onLog = null } = {}) {
  const raw = await runScript('standby', {}, { onLog, timeoutMs: 60000 });
  if (raw.runnerError) return { ok: false, error: raw.error };
  return raw;
}

/**
 * 終止背景程序：renderer 傳來的清單只作為「意圖」，實際 PID/名稱/路徑/啟動時間
 * 會在 PowerShell 端重新驗證並再次套用保護政策。
 */
async function killProcesses(list, { appName = 'ReleaseCache', onLog = null } = {}) {
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: 'empty-target-list' };
  }
  if (list.length > 50) {
    return { ok: false, error: 'too-many-targets' };
  }

  const sanitized = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const pid = Number(item.pid);
    const name = String(item.name ?? '').slice(0, 200);
    const exe = String(item.exe ?? '').slice(0, 1024);
    const started = item.started ? String(item.started).slice(0, 64) : null;
    if (!Number.isInteger(pid) || pid <= 4 || !name || !exe) continue;
    sanitized.push({ pid, name, exe, started });
  }
  if (!sanitized.length) return { ok: false, error: 'no-valid-targets' };

  const raw = await runScript(
    'kill',
    {
      targets: sanitized,
      processPolicy: policy.buildProcessPolicy(process.pid, selfNamesFor(appName)),
    },
    { onLog, timeoutMs: 150000 }
  );
  if (raw.runnerError) return { ok: false, error: raw.error };
  return raw;
}

module.exports = {
  scan,
  clean,
  trimMemory,
  purgeStandby,
  killProcesses,
  getCachedState,
  findTarget,
  listRunningImages,
};
