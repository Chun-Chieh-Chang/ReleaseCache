'use strict';

/**
 * ReleaseCache 本機瀏覽器介面伺服器。
 *
 * 用 Node 內建 http 模組提供與 Electron 版相同的 renderer（src/renderer），
 * 並把 preload 的 window.rc API 以 /api/* HTTP 端點 + SSE 日誌串流實作。
 * 不需要 Electron 或封裝的 ReleaseCache.exe，只需要 node.exe。
 *
 * 安全設計：
 *  - 只監聽 127.0.0.1，不開放區網。
 *  - 每次啟動產生隨機存取權杖；首次以 ?token= 開啟後轉為 SameSite=Strict Cookie，
 *    API 同時要求 Cookie 與 X-RC-Token 標頭（雙重提交），並檢查 Origin 與 Host，
 *    防止其他本機程式或網頁跨站呼叫。
 *  - 所有實際動作仍呼叫 src/main/actions.js，與 GUI 共用 policy、allowlist 與 PowerShell 端驗證。
 */

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const actions = require('../src/main/actions');
const { AuditLogger } = require('../src/main/logger');
const { writeManifest } = require('../src/main/manifest');
const pkg = require('../package.json');

const APP_NAME = 'ReleaseCache';
const VERSION = pkg.version || '0.0.0';
const RENDERER_DIR = path.join(__dirname, '..', 'src', 'renderer');
const COOKIE_NAME = 'rc_token';
const MAX_BODY_BYTES = 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/* ------------------------------------------------------------------ *
 * 靜態資源：在 index.html 注入 shim 並放寬 CSP 的 connect-src
 * ------------------------------------------------------------------ */

function buildIndexHtml() {
  let html = fs.readFileSync(path.join(RENDERER_DIR, 'index.html'), 'utf8');
  const cspBefore = "connect-src 'none'";
  const cspAfter = "connect-src 'self'";
  if (!html.includes(cspBefore)) throw new Error('renderer index.html 的 CSP 不符合預期');
  html = html.replace(cspBefore, cspAfter);
  const appTag = '<script src="app.js"></script>';
  if (!html.includes(appTag)) throw new Error('renderer index.html 找不到 app.js 標籤');
  html = html.replace(appTag, '<script src="/__rc/shim.js"></script>\n  ' + appTag);
  return html;
}

function buildShim() {
  return `'use strict';
(function () {
  function readToken() {
    var m = document.cookie.match(/(?:^|;\\s*)${COOKIE_NAME}=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }
  var token = readToken();
  async function call(path, payload) {
    var res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RC-Token': token },
      body: JSON.stringify(payload === undefined ? null : payload),
      credentials: 'same-origin',
    });
    var data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (!res.ok) {
      throw new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
    }
    return data;
  }
  var api = {
    scan: function () { return call('/api/scan'); },
    clean: function (ids) { return call('/api/clean', ids); },
    trimMemory: function (opts) { return call('/api/trim-memory', opts || {}); },
    purgeStandby: function () { return call('/api/purge-standby'); },
    killProcesses: function (targets) { return call('/api/kill', targets); },
    relaunchAdmin: function () {
      return Promise.reject(new Error('瀏覽器版無法從頁面提權；請關閉此頁，改用 .\\\\cli\\\\rc.ps1 ui -Admin 重新開啟（會出現 UAC 提示）'));
    },
    getLog: function () { return call('/api/get-log'); },
    exportLog: function () { return call('/api/export-log'); },
    openLogDir: function () { return call('/api/open-log-dir'); },
    appInfo: function () { return call('/api/app-info'); },
    onLog: function (callback) {
      var es = new EventSource('/api/events');
      es.onmessage = function (e) {
        try {
          var entry = JSON.parse(e.data);
          callback(entry);
        } catch (err) { /* ignore */ }
      };
      return function () { es.close(); };
    },
  };
  Object.defineProperty(window, 'rc', { value: Object.freeze(api), configurable: false, writable: false });
})();`;
}

/* ------------------------------------------------------------------ *
 * HTTP 工具
 * ------------------------------------------------------------------ */

function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ab.length !== bb.length || ab.length === 0) return false;
  try { return crypto.timingSafeEqual(ab, bb); } catch { return false; }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(part.slice(idx + 1).trim()); } catch { out[key] = part.slice(idx + 1).trim(); }
  }
  return out;
}

function sendText(res, status, text, extraHeaders) {
  if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  });
  res.end(text);
}

function sendJson(res, status, obj) {
  if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve(null); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('invalid-json')); }
    });
    req.on('error', reject);
  });
}

function getDocumentsDir() {
  try {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const exe = fs.existsSync(candidate) ? candidate : 'powershell.exe';
    const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('MyDocuments')"], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    });
    const dir = String(r.stdout || '').trim();
    if (dir) return dir;
  } catch { /* fall back */ }
  return path.join(os.homedir(), 'Documents');
}

function openFolder(dir) {
  if (process.platform !== 'win32') {
    const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(cmd, [dir], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return;
  }
  const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

/* ------------------------------------------------------------------ *
 * 伺服器本體
 * ------------------------------------------------------------------ */

function createUiServer({ logDir, appName = APP_NAME, version = VERSION, documentsDir = null, openDir = null } = {}) {
  if (!logDir) throw new Error('logDir is required');

  const logger = new AuditLogger(logDir);
  const token = crypto.randomBytes(24).toString('hex');
  const clients = new Set();
  let busy = false;

  function broadcast(entry) {
    const payload = 'data: ' + JSON.stringify(entry) + '\n\n';
    for (const res of [...clients]) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  }

  function logAndBroadcast(level, category, message, meta) {
    const entry = logger.log(level, category, message, meta);
    broadcast(entry);
    return entry;
  }

  function psLogSink(category) {
    return (e) => {
      const level = ['info', 'warn', 'error', 'success'].includes(e.level) ? e.level : 'info';
      logAndBroadcast(level, category, e.msg);
    };
  }

  /* ----------------------------- API 動作（與 src/main/index.js 的 IPC 一致） ----------------------------- */

  async function apiScan() {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      const state = await actions.scan({ appName, onLog: psLogSink('scan') });
      logAndBroadcast('info', 'scan', `掃描完成（${state.elevated ? '管理員模式' : '標準使用者模式'}）：可用記憶體 ${state.memory ? state.memory.availMB : '?'} MB，候選背景程序 ${state.processes.length} 個`);
      return { ok: true, state };
    } finally {
      busy = false;
    }
  }

  async function apiClean(ids) {
    if (busy) return { ok: false, error: 'busy' };
    if (!Array.isArray(ids)) return { ok: false, error: 'invalid-ids' };
    busy = true;
    try {
      const state = actions.getCachedState();
      const elevated = state ? state.elevated : false;
      const labelOf = (id) => {
        const t = actions.findTarget(id);
        return t ? t.label : id;
      };
      logAndBroadcast('info', 'clean', `開始清理：${ids.map(labelOf).join('、') || '（無）'}`);
      const res = await actions.clean(ids, { elevated, onLog: psLogSink('clean') });
      if (res.ok) {
        const mb = (res.totalFreedBytes / 1048576).toFixed(1);
        logAndBroadcast('success', 'clean', `清理完成：刪除 ${res.totalDeleted} 個檔案，釋放 ${mb} MB`);
        for (const it of res.items || []) {
          if (!it.ok) logAndBroadcast('warn', 'clean', `${it.label}：部分項目未完成 ${(it.errors || []).join('; ')}`);
        }
        try {
          res.manifestPath = writeManifest(path.join(logDir, 'manifests'), res, {
            app: appName,
            version,
            elevated: !!elevated,
          });
          logAndBroadcast('info', 'clean', `清理清單已儲存：${res.manifestPath}`);
          for (const it of res.items || []) delete it.paths;
        } catch (err) {
          logAndBroadcast('warn', 'clean', `無法儲存清理清單：${err && err.message ? err.message : err}`);
        }
        if ((res.items || []).some((it) => it.id === 'browserCache' && it.ok)) {
          logAndBroadcast('info', 'clean', '瀏覽器快取已清理；請重新開啟瀏覽器（首次載入網站會稍慢）');
        }
      } else {
        const detail = res.blockers && res.blockers.length ? `（執行中的瀏覽器：${res.blockers.join('、')}）` : '';
        logAndBroadcast('error', 'clean', `清理未執行：${res.error || 'unknown'}${detail}`);
      }
      return res;
    } finally {
      busy = false;
    }
  }

  async function apiTrimMemory(opts) {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      const skipForeground = !(opts && opts.skipForeground === false);
      const dryRun = !!(opts && opts.dryRun === true);
      if (!dryRun) {
        logAndBroadcast('info', 'memory', `開始修剪使用者程序工作集（EmptyWorkingSet，${skipForeground ? '僅背景程序' : '含前景程序'}）`);
      }
      const res = await actions.trimMemory({ appName, onLog: psLogSink('memory'), skipForeground, dryRun });
      if (!dryRun) {
        if (res.ok) {
          const skippedFg = res.skippedForegroundCount || 0;
          logAndBroadcast('success', 'memory', `記憶體修剪完成：${res.trimmedCount} 個程序，工作集 ${res.wsBeforeMB} MB → ${res.wsAfterMB} MB${skippedFg ? `（已跳過 ${skippedFg} 個有前景視窗的程序）` : ''}`);
        } else {
          logAndBroadcast('error', 'memory', `記憶體修剪失敗：${res.error || 'unknown'}`);
        }
      }
      return res;
    } finally {
      busy = false;
    }
  }

  async function apiPurgeStandby() {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      logAndBroadcast('info', 'standby', '開始清空待命清單與系統檔案快取');
      const res = await actions.purgeStandby({ onLog: psLogSink('standby') });
      if (res.ok) {
        const b = res.before ? res.before.standbyMB : null;
        const a = res.after ? res.after.standbyMB : null;
        logAndBroadcast('success', 'standby', `待命清單已清空：${b} MB → ${a} MB`);
      } else if (res.reason === 'not-elevated') {
        logAndBroadcast('warn', 'standby', '待命清單清理需要管理員權限，已取消');
      } else {
        logAndBroadcast('error', 'standby', `待命清單清理失敗：${res.error || res.ntStatus || res.reason || 'unknown'}`);
      }
      return res;
    } finally {
      busy = false;
    }
  }

  async function apiKill(targets) {
    if (busy) return { ok: false, error: 'busy' };
    if (!Array.isArray(targets)) return { ok: false, error: 'invalid-targets' };
    busy = true;
    try {
      const names = targets.map((t) => `${t && t.name ? t.name : '?'}(${t && t.pid ? t.pid : '?'})`).join('、');
      logAndBroadcast('warn', 'process', `要求關閉背景程序：${names || '（無）'}`);
      const res = await actions.killProcesses(targets, { appName, onLog: psLogSink('process') });
      if (res.ok) {
        const items = res.items || [];
        const okCount = items.filter((i) => i.ok).length;
        const graceful = items.filter((i) => i.ok && i.method === 'close-window').length;
        logAndBroadcast(okCount ? 'success' : 'warn', 'process', `背景程序處理完成：成功 ${okCount} / ${items.length}${graceful ? `（其中 ${graceful} 個正常關閉）` : ''}`);
        for (const it of items) {
          if (!it.ok) logAndBroadcast('warn', 'process', `${it.name} (PID ${it.pid}) 未關閉：${it.reason}`);
        }
      } else {
        logAndBroadcast('error', 'process', `關閉程序未執行：${res.error || 'unknown'}`);
      }
      return res;
    } finally {
      busy = false;
    }
  }

  function apiExportLog() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
    const dir = documentsDir || getDocumentsDir();
    const filePath = path.join(dir, `ReleaseCache-audit-${stamp}.log`);
    let content = logger.exportText();
    try {
      const day = new Date().toISOString().slice(0, 10);
      const dayFile = path.join(logDir, `audit-${day}.log`);
      if (fs.existsSync(dayFile)) content = fs.readFileSync(dayFile, 'utf8');
    } catch { /* fall back to session text */ }
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, content, 'utf8');
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
    logAndBroadcast('info', 'app', `審計日誌已匯出：${filePath}`);
    return { ok: true, filePath };
  }

  function apiOpenLogDir() {
    try {
      (openDir || openFolder)(logDir);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function apiAppInfo() {
    return {
      ok: true,
      version,
      electron: null,
      mode: 'browser',
      logDir,
      userData: path.dirname(logDir),
    };
  }

  async function dispatch(route, body) {
    switch (route) {
      case 'scan': return apiScan();
      case 'clean': return apiClean(body);
      case 'trim-memory': return apiTrimMemory(body);
      case 'purge-standby': return apiPurgeStandby();
      case 'kill': return apiKill(body);
      case 'relaunch-admin':
        return {
          ok: false,
          error: 'browser-mode-admin-restart',
          message: '瀏覽器版無法從頁面提權，請關閉此頁後改用 .\\cli\\rc.ps1 ui -Admin 重新開啟（會出現 UAC 提示）',
        };
      case 'get-log': return { ok: true, entries: logger.recent(300) };
      case 'export-log': return apiExportLog();
      case 'open-log-dir': return apiOpenLogDir();
      case 'app-info': return apiAppInfo();
      default: return { ok: false, error: 'not-found' };
    }
  }

  /* ----------------------------- HTTP 路由 ----------------------------- */

  function hasValidCookie(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    return safeEqual(cookies[COOKIE_NAME], token);
  }

  function currentPort() {
    const addr = server.address();
    return addr && typeof addr === 'object' ? addr.port : 0;
  }

  async function handleRequest(req, res) {
    const port = currentPort();
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
    const host = String(req.headers.host || '').toLowerCase();
    if (allowedHosts.has(host) && port !== 0) {
      // normal path — Host header matches
    } else if (host && !host.includes(':')) {
      // Node fetch sometimes sends bare "127.0.0.1" without port; treat as ok when port is 80
      if (!allowedHosts.has(host + ':' + port)) {
        sendText(res, 403, 'Forbidden host');
        return;
      }
    } else if (!allowedHosts.has(host)) {
      sendText(res, 403, 'Forbidden host');
      return;
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/') {
      const qToken = url.searchParams.get('token');
      if (qToken) {
        if (!safeEqual(qToken, token)) {
          sendText(res, 403, '存取權杖無效。請使用 PowerShell 視窗顯示的網址開啟 ReleaseCache 本機介面。');
          return;
        }
        res.writeHead(302, {
          'Set-Cookie': `${COOKIE_NAME}=${token}; SameSite=Strict; Path=/`,
          'Location': '/',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        });
        res.end();
        return;
      }
      if (!hasValidCookie(req)) {
        sendText(res, 403, '請使用 PowerShell 視窗顯示的網址開啟 ReleaseCache 本機介面。');
        return;
      }
      const html = buildIndexHtml();
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && (pathname === '/styles.css' || pathname === '/app.js' || pathname === '/__rc/shim.js')) {
      if (!hasValidCookie(req)) {
        sendText(res, 403, 'Forbidden');
        return;
      }
      if (pathname === '/__rc/shim.js') {
        res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(buildShim());
        return;
      }
      const file = pathname === '/styles.css' ? 'styles.css' : 'app.js';
      const data = fs.readFileSync(path.join(RENDERER_DIR, file));
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)],
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
      return;
    }

    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      if (!hasValidCookie(req)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      clients.add(res);
      const timer = setInterval(() => {
        try { res.write(': ping\n\n'); } catch { /* ignore */ }
      }, 25000);
      if (typeof timer.unref === 'function') timer.unref();
      const cleanup = () => {
        clearInterval(timer);
        clients.delete(res);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      if (!hasValidCookie(req)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' });
        return;
      }
      if (!safeEqual(req.headers['x-rc-token'], token)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' });
        return;
      }
      const origin = req.headers.origin;
      if (origin && !allowedHosts.has(String(origin).replace(/^http:\/\//i, '').toLowerCase())) {
        sendJson(res, 403, { ok: false, error: 'forbidden-origin' });
        return;
      }
      const ctype = String(req.headers['content-type'] || '').toLowerCase();
      if (!ctype.startsWith('application/json')) {
        sendJson(res, 415, { ok: false, error: 'unsupported-media-type' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, err.message === 'body-too-large' ? 413 : 400, { ok: false, error: err.message });
        return;
      }
      const route = pathname.slice('/api/'.length);
      let result;
      try {
        result = await dispatch(route, body);
      } catch (err) {
        logAndBroadcast('error', 'app', `本機介面 API ${pathname} 失敗：${err && err.message ? err.message : err}`);
        result = { ok: false, error: err && err.message ? err.message : String(err) };
      }
      sendJson(res, 200, result);
      return;
    }

    sendText(res, 404, 'Not Found');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      try {
        sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
      } catch { /* ignore */ }
    });
  });

  function close() {
    return new Promise((resolve) => {
      for (const res of [...clients]) {
        try { res.end(); } catch { /* ignore */ }
      }
      clients.clear();
      if (!server.listening) { resolve(); return; }
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') {
        try { server.closeAllConnections(); } catch { /* ignore */ }
      }
    });
  }

  return { server, token, logDir, logger, logAndBroadcast, close };
}

async function startUiServer({ logDir, port = 0, host = '127.0.0.1', appName = APP_NAME, version = VERSION, documentsDir = null, openDir = null } = {}) {
  const instance = createUiServer({ logDir, appName, version, documentsDir, openDir });
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    instance.server.once('error', onError);
    instance.server.listen(port, host, () => {
      instance.server.removeListener('error', onError);
      resolve();
    });
  });
  const actualPort = instance.server.address().port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;
  const url = `${baseUrl}/?token=${instance.token}`;
  instance.logAndBroadcast('info', 'app', `ReleaseCache ${version} 啟動（本機瀏覽器介面）`);
  return {
    server: instance.server,
    port: actualPort,
    baseUrl,
    url,
    token: instance.token,
    logDir,
    logger: instance.logger,
    logAndBroadcast: instance.logAndBroadcast,
    close: instance.close,
  };
}

module.exports = {
  APP_NAME,
  VERSION,
  COOKIE_NAME,
  buildIndexHtml,
  buildShim,
  createUiServer,
  startUiServer,
  getDocumentsDir,
};
