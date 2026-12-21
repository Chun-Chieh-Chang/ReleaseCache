'use strict';

const { app, BrowserWindow, ipcMain, dialog, Menu, nativeTheme, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { AuditLogger } = require('./logger');
const actions = require('./actions');
const { relaunchAsAdmin } = require('./elevate');
const { writeManifest } = require('./manifest');

const APP_NAME = 'ReleaseCache';
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.local.releasecache');

let mainWindow = null;
let logger = null;
let logDir = '';
let busy = false;

/* ----------------------------- 視窗 ----------------------------- */

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 920,
    minWidth: 1040,
    minHeight: 720,
    show: false,
    backgroundColor: dark ? '#0F172A' : '#F9FAFB',
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // 禁止導向外部網址或開啟新視窗
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

/* ----------------------------- 日誌 ----------------------------- */

function broadcastLog(entry) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.webContents.send('rc:log', entry); } catch { /* ignore */ }
}

function logAndBroadcast(level, category, message, meta) {
  const entry = logger.log(level, category, message, meta);
  broadcastLog(entry);
  return entry;
}

function psLogSink(category) {
  return (e) => {
    const level = ['info', 'warn', 'error', 'success'].includes(e.level) ? e.level : 'info';
    logAndBroadcast(level, category, e.msg);
  };
}

/* ----------------------------- 權限 ----------------------------- */

let relaunchPending = false;

function finishRelaunch(ok, detail) {
  if (!relaunchPending) return;
  relaunchPending = false;
  if (ok) {
    logAndBroadcast('success', 'app', '已以管理員身分啟動新視窗');
    app.quit();
    return;
  }
  logAndBroadcast('warn', 'app', `已取消或無法以管理員身分重新啟動${detail ? '：' + detail : ''}`);
  // 重新取得單一實例鎖；若期間已有其他實例啟動則直接結束
  if (!app.requestSingleInstanceLock()) app.quit();
}

function relaunchAsAdminAndQuit() {
  const exe = process.execPath;
  const args = app.isPackaged ? [] : [app.getAppPath()];
  relaunchPending = true;
  // 先釋放單一實例鎖，讓提權後的新實例可以取得鎖
  app.releaseSingleInstanceLock();
  let spawned;
  try {
    spawned = relaunchAsAdmin({
      exe,
      args,
      onError: (err) => finishRelaunch(false, err && err.message ? err.message : String(err)),
    });
  } catch (err) {
    finishRelaunch(false, err && err.message ? err.message : String(err));
    return;
  }
  spawned.child.once('exit', (code) => finishRelaunch(code === 0, code === 0 ? '' : `PowerShell 結束碼 ${code}`));
  const timer = setTimeout(() => finishRelaunch(false, '等待 UAC 逾時'), 120000);
  if (typeof timer.unref === 'function') timer.unref();
}

/* ----------------------------- IPC ----------------------------- */

function isTrustedSender(event) {
  try {
    const url = event.senderFrame && event.senderFrame.url ? event.senderFrame.url : '';
    return url.startsWith('file://');
  } catch { return false; }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'untrusted-sender' };
    try {
      return await fn(...args);
    } catch (err) {
      logAndBroadcast('error', 'app', `IPC ${channel} 失敗：${err && err.message ? err.message : err}`);
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

function registerIpc() {
  handle('rc:scan', async () => {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      const state = await actions.scan({ appName: APP_NAME, onLog: psLogSink('scan') });
      logAndBroadcast('info', 'scan', `掃描完成（${state.elevated ? '管理員模式' : '標準使用者模式'}）：可用記憶體 ${state.memory ? state.memory.availMB : '?'} MB，候選背景程序 ${state.processes.length} 個`);
      return { ok: true, state };
    } finally {
      busy = false;
    }
  });

  handle('rc:clean', async (ids) => {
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
        for (const it of res.items) {
          if (!it.ok) logAndBroadcast('warn', 'clean', `${it.label}：部分項目未完成 ${it.errors.join('; ')}`);
        }
        // 每次清理都輸出一份 manifest（實際刪除的路徑），存到 logs\manifests
        try {
          res.manifestPath = writeManifest(path.join(logDir, 'manifests'), res, {
            app: APP_NAME,
            version: app.getVersion(),
            elevated: !!elevated,
          });
          logAndBroadcast('info', 'clean', `清理清單已儲存：${res.manifestPath}`);
          // 路徑清單只留在 manifest 檔內，不回傳給 renderer
          for (const it of res.items) { delete it.paths; }
        } catch (err) {
          logAndBroadcast('warn', 'clean', `無法儲存清理清單：${err && err.message ? err.message : err}`);
        }
        if (res.items.some((it) => it.id === 'browserCache' && it.ok)) {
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
  });

  handle('rc:trim-memory', async (opts) => {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      // 預設只修剪沒有前景視窗的背景程序；renderer 必須明確傳 skipForeground:false 才會包含前景程序
      const skipForeground = !(opts && opts.skipForeground === false);
      logAndBroadcast('info', 'memory', `開始修剪使用者程序工作集（EmptyWorkingSet，${skipForeground ? '僅背景程序' : '含前景程序'}）`);
      const res = await actions.trimMemory({ appName: APP_NAME, onLog: psLogSink('memory'), skipForeground });
      if (res.ok) {
        const skippedFg = res.skippedForegroundCount || 0;
        logAndBroadcast('success', 'memory', `記憶體修剪完成：${res.trimmedCount} 個程序，工作集 ${res.wsBeforeMB} MB → ${res.wsAfterMB} MB${skippedFg ? `（已跳過 ${skippedFg} 個有前景視窗的程序）` : ''}`);
      } else {
        logAndBroadcast('error', 'memory', `記憶體修剪失敗：${res.error || 'unknown'}`);
      }
      return res;
    } finally {
      busy = false;
    }
  });

  handle('rc:purge-standby', async () => {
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
  });

  handle('rc:kill', async (targets) => {
    if (busy) return { ok: false, error: 'busy' };
    if (!Array.isArray(targets)) return { ok: false, error: 'invalid-targets' };
    busy = true;
    try {
      const names = targets.map((t) => `${t && t.name ? t.name : '?'}(${t && t.pid ? t.pid : '?'})`).join('、');
      logAndBroadcast('warn', 'process', `要求關閉背景程序：${names || '（無）'}`);
      const res = await actions.killProcesses(targets, { appName: APP_NAME, onLog: psLogSink('process') });
      if (res.ok) {
        const okCount = (res.items || []).filter((i) => i.ok).length;
        const graceful = (res.items || []).filter((i) => i.ok && i.method === 'close-window').length;
        logAndBroadcast(okCount ? 'success' : 'warn', 'process', `背景程序處理完成：成功 ${okCount} / ${(res.items || []).length}${graceful ? `（其中 ${graceful} 個正常關閉）` : ''}`);
        for (const it of res.items || []) {
          if (!it.ok) logAndBroadcast('warn', 'process', `${it.name} (PID ${it.pid}) 未關閉：${it.reason}`);
        }
      } else {
        logAndBroadcast('error', 'process', `關閉程序未執行：${res.error || 'unknown'}`);
      }
      return res;
    } finally {
      busy = false;
    }
  });

  handle('rc:relaunch-admin', async () => {
    if (busy) return { ok: false, error: 'busy' };
    if (relaunchPending) return { ok: false, error: 'relaunch-pending' };
    logAndBroadcast('info', 'app', '以管理員身分重新啟動（將出現 UAC 提示）');
    relaunchAsAdminAndQuit();
    return { ok: true };
  });

  handle('rc:get-log', async () => ({ ok: true, entries: logger.recent(300) }));

  handle('rc:export-log', async () => {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '匯出審計日誌',
      defaultPath: path.join(app.getPath('documents'), `ReleaseCache-audit-${stamp}.log`),
      filters: [{ name: 'Log', extensions: ['log', 'txt'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    let content = logger.exportText();
    try {
      const day = new Date().toISOString().slice(0, 10);
      const dayFile = path.join(logDir, `audit-${day}.log`);
      if (fs.existsSync(dayFile)) content = fs.readFileSync(dayFile, 'utf8');
    } catch { /* fall back to session text */ }
    fs.writeFileSync(filePath, content, 'utf8');
    logAndBroadcast('info', 'app', `審計日誌已匯出：${filePath}`);
    return { ok: true, filePath };
  });

  handle('rc:app-info', async () => ({
    ok: true,
    version: app.getVersion(),
    electron: process.versions.electron,
    logDir,
    userData: app.getPath('userData'),
  }));

  handle('rc:open-log-dir', async () => {
    const err = await shell.openPath(logDir);
    return err ? { ok: false, error: err } : { ok: true };
  });
}

/* ----------------------------- 啟動 ----------------------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    logDir = path.join(app.getPath('userData'), 'logs');
    logger = new AuditLogger(logDir);
    logger.info('app', `ReleaseCache ${app.getVersion()} 啟動`);
    if (process.env.RC_SHOT_DARK) nativeTheme.themeSource = 'dark';
    Menu.setApplicationMenu(null);
    registerIpc();
    createWindow();

    // 開發用：設定 RC_AUTOCLICK=<CSS 選擇器> 時，等該元素可用後自動點擊（可搭配 RC_AUTOCLICK_HOLD 毫秒後結束）
    if (process.env.RC_AUTOCLICK) {
      const selector = process.env.RC_AUTOCLICK;
      mainWindow.webContents.once('did-finish-load', async () => {
        try {
          const clicked = await mainWindow.webContents.executeJavaScript(`(async () => {
            const sel = ${JSON.stringify(selector)};
            for (let i = 0; i < 120; i++) {
              const el = document.querySelector(sel);
              if (el && !el.hidden && !el.disabled) { el.click(); return true; }
              await new Promise((r) => setTimeout(r, 250));
            }
            return false;
          })()`);
          console.log('RC_AUTOCLICK', selector, clicked);
        } catch (err) {
          console.error('autoclick failed', err);
        }
        const hold = Number(process.env.RC_AUTOCLICK_HOLD || 2500);
        if (hold >= 0) {
          await new Promise((r) => setTimeout(r, hold));
          app.quit();
        }
      });
    }

    // 開發用：設定 RC_SHOT=<png 路徑> 時，載入完成後擷取整頁畫面並結束
    if (process.env.RC_SHOT) {
      mainWindow.setSize(1360, 2300);
      mainWindow.webContents.once('did-finish-load', async () => {
        await new Promise((r) => setTimeout(r, Number(process.env.RC_SHOT_DELAY || 12000)));
        try {
          const y = Number(process.env.RC_SHOT_SCROLL || 0);
          if (y > 0) {
            await mainWindow.webContents.executeJavaScript(`window.scrollTo(0, ${Math.floor(y)})`);
            await new Promise((r) => setTimeout(r, 700));
          }
          const img = await mainWindow.webContents.capturePage();
          fs.writeFileSync(process.env.RC_SHOT, img.toPNG());
        } catch (err) {
          console.error('capture failed', err);
        }
        app.quit();
      });
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
