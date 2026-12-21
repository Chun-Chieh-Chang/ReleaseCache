'use strict';

/* ============================================================
 * ReleaseCache renderer
 * 所有文字都以 textContent 寫入，不組 HTML 字串。
 * ============================================================ */

const $ = (id) => document.getElementById(id);

const state = {
  scan: null,
  selectedTargets: new Set(),
  selectedProcs: new Set(),
  firstScanDone: false,
  busy: false,
  modal: null,
  lastFocus: null,
};

/* ----------------------------- 工具 ----------------------------- */

function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in node && k !== 'list' && k !== 'form' && typeof v !== 'string') node[k] = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) { appendChildren(node, c); continue; }
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

function fmtBytes(b) {
  if (!b || b <= 0) return '0 MB';
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB';
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.round(b / 1024)) + ' KB';
}

function fmtMB(mb) {
  if (mb === null || mb === undefined || Number.isNaN(mb)) return '—';
  if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
  return Math.round(mb) + ' MB';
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

function fmtTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString('zh-TW', { hour12: false });
  } catch { return ''; }
}

const RISK_LABEL = { safe: '安全', caution: '注意', advanced: '進階', low: '低風險', medium: '中風險' };
const CATEGORY_LABEL = { scan: '掃描', clean: '清理', memory: '記憶體', standby: '待命清單', process: '程序', app: '應用' };

function riskBadge(risk) {
  const cls = risk === 'low' ? 'safe' : risk === 'medium' ? 'caution' : risk;
  return h('span', { class: 'badge badge-' + cls }, RISK_LABEL[risk] || risk);
}

function toast(message, type = 'info', ms = 4200) {
  const node = h('div', { class: 'toast ' + type, role: 'status' }, message);
  $('toast-root').append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity .25s ease';
    setTimeout(() => node.remove(), 260);
  }, ms);
}

/* ----------------------------- 忙碌狀態 ----------------------------- */

function setBusy(busy) {
  state.busy = busy;
  $('busy-bar').hidden = !busy;
  document.body.setAttribute('aria-busy', busy ? 'true' : 'false');
  syncButtons();
}

/* ----------------------------- 掃描 ----------------------------- */

async function doScan({ silent = false } = {}) {
  if (state.busy) return;
  setBusy(true);
  try {
    const res = await window.rc.scan();
    if (!res || !res.ok) {
      if (!silent) toast('掃描失敗：' + ((res && res.error) || '未知錯誤'), 'error');
      return;
    }
    applyScan(res.state);
  } catch (err) {
    toast('掃描失敗：' + (err && err.message ? err.message : err), 'error');
  } finally {
    setBusy(false);
  }
}

function applyScan(scan) {
  state.scan = scan;

  const validTargetIds = new Set(scan.targets.filter((t) => t.kind === 'clean' && !t.disabledReason).map((t) => t.id));
  if (!state.firstScanDone) {
    state.selectedTargets = new Set(scan.targets.filter((t) => t.defaultOn && validTargetIds.has(t.id)).map((t) => t.id));
    state.firstScanDone = true;
  } else {
    for (const id of [...state.selectedTargets]) {
      if (!validTargetIds.has(id)) state.selectedTargets.delete(id);
    }
  }

  const validProcKeys = new Set(scan.processes.map((p) => p.pid + '|' + (p.started || '')));
  for (const key of [...state.selectedProcs]) {
    if (!validProcKeys.has(key)) state.selectedProcs.delete(key);
  }

  renderAll();
}

/* ----------------------------- 標頭 / 記憶體 ----------------------------- */

function renderHeader() {
  const scan = state.scan;
  const badge = $('elevation-badge');
  const adminBtn = $('btn-admin');
  if (!scan) {
    badge.textContent = '檢查權限中…';
    badge.className = 'pill pill-neutral';
    adminBtn.hidden = true;
    return;
  }
  if (scan.elevated) {
    badge.textContent = '管理員模式';
    badge.className = 'pill pill-ok';
    adminBtn.hidden = true;
  } else {
    badge.textContent = '標準使用者模式';
    badge.className = 'pill pill-warn';
    adminBtn.hidden = false;
  }
}

function renderMemory() {
  const scan = state.scan;
  const mem = scan && scan.memory;
  if (!mem) {
    $('mem-avail').textContent = '—';
    $('mem-sub').textContent = '無法取得記憶體資訊';
    return;
  }
  const total = mem.totalMB || 0;
  const free = mem.availMB || 0;
  const standby = mem.standbyMB || 0;
  const used = Math.max(0, total - free - standby);

  const headline = free >= 1024 ? (free / 1024).toFixed(1) : String(Math.round(free));
  $('mem-avail').textContent = headline;
  const unitEl = document.querySelector('.mem-avail-unit');
  if (unitEl) unitEl.textContent = free >= 1024 ? 'GB 可用' : 'MB 可用';

  const pct = (v) => Math.max(0, Math.min(100, (v / total) * 100)).toFixed(2) + '%';
  $('mem-bar-used').style.width = pct(used);
  $('mem-bar-standby').style.width = pct(standby);
  $('mem-bar-free').style.width = pct(free);

  $('mem-used').textContent = fmtMB(used);
  $('mem-standby').textContent = fmtMB(standby);
  $('mem-free').textContent = fmtMB(free);
  $('mem-total').textContent = fmtMB(total);
  $('mem-commit').textContent = fmtMB(mem.commitUsedMB) + ' / ' + fmtMB(mem.commitLimitMB);

  const sysVol = (scan.volumes || []).find((v) => String(v.drive).toUpperCase().startsWith('C:')) || (scan.volumes || [])[0];
  $('mem-volume').textContent = sysVol ? sysVol.drive + ' 可用 ' + sysVol.freeGB + ' GB / ' + sysVol.totalGB + ' GB' : '—';

  const usedPct = total > 0 ? Math.round((used / total) * 100) : 0;
  $('mem-sub').textContent = `使用中 ${usedPct}% · 閒置 ${fmtMB(free)} · 待命快取 ${fmtMB(standby)}`;
}

/* ----------------------------- 一鍵卡 ----------------------------- */

function renderOneKey() {
  const scan = state.scan;
  const btn = $('btn-onekey');
  const wintempLi = $('onekey-wintemp');
  if (!scan) { btn.disabled = true; return; }

  wintempLi.classList.toggle('muted', !scan.elevated);
  wintempLi.textContent = scan.elevated
    ? 'Windows 暫存檔（管理員模式已啟用）'
    : 'Windows 暫存檔（需管理員，本次略過）';

  const ids = oneKeyTargetIds();
  let bytes = 0;
  let files = 0;
  for (const t of scan.targets) {
    if (ids.includes(t.id)) { bytes += t.bytes || 0; files += t.files || 0; }
  }
  const parts = [`預估可釋放 ${fmtBytes(bytes)}（${files} 個檔案）`];
  if ($('opt-trim').checked) parts.push('＋ 記憶體工作集修剪');
  parts.push('執行前會顯示預覽清單。');
  $('onekey-summary').textContent = parts.join(' ');
}

function oneKeyTargetIds() {
  const scan = state.scan;
  if (!scan) return [];
  return scan.targets
    .filter((t) => t.kind === 'clean' && !t.disabledReason && (t.risk === 'safe' || t.id === 'winTemp'))
    .map((t) => t.id);
}

/* ----------------------------- 快取卡 ----------------------------- */

function renderCache() {
  const scan = state.scan;
  const list = $('cache-list');
  list.replaceChildren();
  if (!scan) return;

  for (const t of scan.targets) {
    const disabled = !!t.disabledReason;
    const isStandby = t.kind === 'standby';

    let control;
    if (isStandby) {
      control = h('span', { class: 'badge badge-advanced', 'aria-hidden': 'true' }, '進階');
    } else {
      control = h('input', {
        type: 'checkbox',
        checked: state.selectedTargets.has(t.id),
        disabled: disabled || state.busy,
        'aria-label': '選取 ' + t.label,
        onchange: (e) => {
          if (e.target.checked) state.selectedTargets.add(t.id);
          else state.selectedTargets.delete(t.id);
          syncCacheSelection();
        },
      });
    }

    const badges = [riskBadge(t.risk)];
    if (t.requiresAdmin) badges.push(h('span', { class: 'badge badge-admin' }, '需管理員'));

    const main = h('div', { class: 'target-main' },
      h('div', { class: 'target-title' }, h('strong', null, t.label), badges),
      h('div', { class: 'target-desc' }, t.description),
      h('div', { class: 'target-note ' + t.risk }, t.note)
    );

    let side;
    if (isStandby) {
      side = h('div', { class: 'target-side' },
        disabled
          ? h('div', { class: 'target-blocked' }, t.disabledReason)
          : h('button', {
              class: 'btn btn-secondary btn-sm',
              type: 'button',
              disabled: state.busy,
              onclick: doStandby,
            }, '清空待命清單')
      );
    } else {
      side = h('div', { class: 'target-side' },
        h('div', { class: 'target-size' }, fmtBytes(t.bytes)),
        h('div', { class: 'target-files' }, t.kind === 'dnscache' ? '不佔磁碟空間' : (t.files || 0) + ' 個檔案'),
        disabled ? h('div', { class: 'target-blocked' }, t.disabledReason) : null
      );
    }

    const row = h('li', {
      class: 'target' + (disabled ? ' disabled' : ''),
      dataset: { id: t.id },
    }, control, main, side);
    list.append(row);
  }

  syncCacheSelection();
}

function syncCacheSelection() {
  const scan = state.scan;
  if (!scan) return;

  let bytes = 0;
  let count = 0;
  for (const t of scan.targets) {
    if (t.kind !== 'clean') continue;
    const row = $('cache-list').querySelector(`li[data-id="${t.id}"]`);
    const on = state.selectedTargets.has(t.id) && !t.disabledReason;
    if (row) row.classList.toggle('selected', on);
    if (on) { count++; bytes += t.bytes || 0; }
  }
  $('cache-selected').textContent = String(count);
  $('cache-total').textContent = fmtBytes(bytes);
  $('btn-clean').disabled = state.busy || count === 0;
  $('btn-clean').textContent = count > 0 ? `清理所選項目（${count}）` : '清理所選項目';
  syncButtons();
}

/* ----------------------------- 背景程序卡 ----------------------------- */

function procKey(p) { return p.pid + '|' + (p.started || ''); }

function renderProcesses() {
  const scan = state.scan;
  const body = $('proc-body');
  body.replaceChildren();
  if (!scan) return;

  const procs = scan.processes || [];
  $('proc-empty').hidden = procs.length > 0;
  document.querySelector('.table-wrap').classList.toggle('has-empty', procs.length === 0);
  document.querySelector('.proc-table').style.display = procs.length === 0 ? 'none' : '';

  for (const p of procs) {
    const key = procKey(p);
    const checked = state.selectedProcs.has(key);
    const tr = h('tr', { class: checked ? 'selected' : '', dataset: { key } },
      h('td', { class: 'col-check' },
        h('input', {
          type: 'checkbox',
          class: 'proc-check',
          checked,
          disabled: state.busy,
          'aria-label': '選取 ' + p.name,
          onchange: (e) => {
            if (e.target.checked) state.selectedProcs.add(key);
            else state.selectedProcs.delete(key);
            tr.classList.toggle('selected', e.target.checked);
            syncProcSelection();
          },
        })
      ),
      h('td', null,
        h('div', { class: 'proc-name' }, h('span', { title: p.name }, p.name)),
        h('div', { class: 'proc-path', title: p.exe }, p.exe)
      ),
      h('td', { class: 'col-num' }, fmtMB(p.wsMB)),
      h('td', { class: 'col-num' }, fmtUptime(p.uptimeMin)),
      h('td', { class: 'col-risk' }, riskBadge(p.risk)),
      h('td', { class: 'col-note' }, h('div', { class: 'cell-note' }, p.note))
    );
    body.append(tr);
  }
  syncProcSelection();
}

function selectedProcessList() {
  const scan = state.scan;
  if (!scan) return [];
  return (scan.processes || []).filter((p) => state.selectedProcs.has(procKey(p)));
}

function syncProcSelection() {
  const list = selectedProcessList();
  const bytes = list.reduce((s, p) => s + (p.wsMB || 0) * 1048576, 0);
  $('proc-selected').textContent = `已選 ${list.length} 個，約 ${fmtBytes(bytes)}`;
  const killBtn = $('btn-kill');
  killBtn.disabled = state.busy || list.length === 0;
  killBtn.textContent = list.length ? `關閉勾選的程序（${list.length}）` : '關閉勾選的程序';

  const lowCount = (state.scan && state.scan.processes || []).filter((p) => p.risk === 'low').length;
  $('btn-lowonly').disabled = state.busy || lowCount === 0;
  $('btn-lowonly').textContent = lowCount ? `只勾選低風險（${lowCount}）` : '沒有低風險項目';
  syncButtons();
}

/* ----------------------------- 按鈕同步 ----------------------------- */

function syncButtons() {
  const scan = state.scan;
  const busy = state.busy;
  $('btn-scan').disabled = busy;
  $('btn-admin').disabled = busy;
  $('btn-trim').disabled = busy || !scan || !scan.memory;
  $('btn-onekey').disabled = busy || !scan;
  $('btn-proc-refresh').disabled = busy;
  $('btn-export').disabled = busy;
  $('btn-open-log').disabled = busy;

  const anySelectedClean = scan && [...state.selectedTargets].some((id) => {
    const t = scan.targets.find((x) => x.id === id);
    return t && t.kind === 'clean' && !t.disabledReason;
  });
  $('btn-clean').disabled = busy || !anySelectedClean;
  $('btn-kill').disabled = busy || state.selectedProcs.size === 0;

  for (const cb of document.querySelectorAll('.target input[type="checkbox"]')) {
    const row = cb.closest('li[data-id]');
    const t = row && scan ? scan.targets.find((x) => x.id === row.dataset.id) : null;
    cb.disabled = busy || !t || !!t.disabledReason;
  }
  for (const cb of document.querySelectorAll('.proc-check')) {
    cb.disabled = busy;
  }
  for (const b of document.querySelectorAll('#cache-list button')) {
    b.disabled = busy;
  }
}

function renderAll() {
  renderHeader();
  renderMemory();
  renderOneKey();
  renderCache();
  renderProcesses();
  syncButtons();
}

/* ----------------------------- 日誌 ----------------------------- */

function appendLog(entry) {
  const list = $('log-list');
  const empty = list.querySelector('.log-empty');
  if (empty) empty.remove();

  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const li = h('li', { class: 'level-' + (entry.level || 'info') },
    h('span', { class: 'log-time' }, fmtTime(entry.time)),
    h('span', { class: 'log-cat' }, CATEGORY_LABEL[entry.category] || entry.category || ''),
    h('span', { class: 'log-msg' }, entry.message || '')
  );
  list.append(li);
  while (list.children.length > 300) list.firstElementChild.remove();
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function renderLogEmpty() {
  const list = $('log-list');
  if (!list.children.length) {
    list.append(h('li', { class: 'log-empty' }, '目前沒有紀錄。'));
  }
}

/* ----------------------------- 確認對話框 ----------------------------- */

function openConfirm(opts) {
  const root = $('modal-root');
  state.lastFocus = document.activeElement;
  state.modal = opts;

  $('modal-title').textContent = opts.title;
  $('modal-summary').textContent = opts.summary || '';

  const itemsEl = $('modal-items');
  itemsEl.replaceChildren();
  for (const it of opts.items || []) {
    itemsEl.append(h('li', { class: 'modal-item' },
      h('div', { class: 'modal-item-main' },
        h('strong', null, it.label),
        it.detail ? h('span', null, it.detail) : null
      ),
      h('div', { class: 'modal-item-side' },
        it.badge || null,
        it.side ? h('span', null, it.side) : null
      )
    ));
  }
  itemsEl.hidden = !(opts.items && opts.items.length);

  const warningsEl = $('modal-warnings');
  warningsEl.replaceChildren();
  warningsEl.classList.toggle('danger', !!opts.danger);
  if (opts.warnings && opts.warnings.length) {
    warningsEl.hidden = false;
    warningsEl.append(h('strong', null, opts.danger ? '請確認你了解以下風險' : '請注意'));
    const ul = h('ul', null);
    for (const w of opts.warnings) ul.append(h('li', null, w));
    warningsEl.append(ul);
  } else {
    warningsEl.hidden = true;
  }

  const ackWrap = $('modal-ack-wrap');
  const ack = $('modal-ack');
  const confirmBtn = $('modal-confirm');
  ack.checked = false;
  ackWrap.hidden = !opts.requireAck;
  confirmBtn.textContent = opts.confirmLabel || '確認執行';
  confirmBtn.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
  confirmBtn.disabled = !!opts.requireAck;

  root.hidden = false;
  (opts.requireAck ? ack : confirmBtn).focus();
}

function closeModal() {
  $('modal-root').hidden = true;
  state.modal = null;
  if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
    try { state.lastFocus.focus(); } catch { /* ignore */ }
  }
}

async function confirmModal() {
  const modal = state.modal;
  if (!modal) return;
  closeModal();
  if (typeof modal.onConfirm === 'function') {
    await modal.onConfirm();
  }
}

/* ----------------------------- 動作：清理 ----------------------------- */

const CLEAN_ERRORS = {
  'no-valid-targets': '沒有可執行的項目（可能需要管理員權限，或瀏覽器仍在執行）',
  'blocked-by-running': '請先完全關閉指定的瀏覽器',
  'cannot-verify-browser-state': '無法確認瀏覽器是否已關閉，為安全起見已取消；請重新掃描後再試',
  'busy': '另一個動作正在執行中，請稍候',
  'invalid-ids': '無效的請求',
};

function cleanItemsFor(ids) {
  const scan = state.scan;
  return ids.map((id) => scan.targets.find((t) => t.id === id)).filter(Boolean);
}

function confirmClean(ids, extraTrim = false) {
  const targets = cleanItemsFor(ids);
  if (!targets.length && !extraTrim) { toast('沒有可清理的項目', 'warn'); return; }

  const items = targets.map((t) => ({
    label: t.label,
    detail: t.kind === 'dnscache' ? '清空系統 DNS 解析快取（不刪除檔案）' : t.description,
    side: t.kind === 'dnscache' ? '不佔空間' : fmtBytes(t.bytes),
    badge: riskBadge(t.risk),
  }));
  if (extraTrim) {
    items.push({
      label: '修剪記憶體工作集',
      detail: '對工作集 ≥ 30 MB 的背景程序呼叫 EmptyWorkingSet；有可見視窗的程序會自動跳過',
      side: '—',
      badge: riskBadge('caution'),
    });
  }

  const warnings = [];
  for (const t of targets) {
    if (t.risk !== 'safe' && t.note) warnings.push(t.label + '：' + t.note);
  }
  if (extraTrim) {
    warnings.push('記憶體修剪：可用記憶體數字會上升，但被移出的頁面之後要從分頁檔讀回，可能造成短暫卡頓與磁碟讀取增加；有可見視窗的程序（含前景應用程式與瀏覽器）會自動跳過，只修剪背景程序。');
  }
  const requireAck = warnings.length > 0;
  const bytes = targets.reduce((s, t) => s + (t.bytes || 0), 0);

  openConfirm({
    title: extraTrim && targets.length ? '確認：一鍵安全釋放' : extraTrim ? '確認：修剪記憶體' : '確認：清理快取',
    summary: `將處理 ${targets.length} 個快取項目${extraTrim ? '並修剪記憶體' : ''}，預估可釋放 ${fmtBytes(bytes)}。鎖定中與最近修改的檔案會自動略過，不會被強制刪除。`,
    items,
    warnings,
    danger: false,
    requireAck,
    confirmLabel: '確認執行',
    onConfirm: async () => {
      if (targets.length) await runClean(ids);
      if (extraTrim) await runTrim();
    },
  });
}

async function runClean(ids) {
  setBusy(true);
  try {
    const res = await window.rc.clean(ids);
    if (res && res.ok) {
      const parts = (res.items || []).map((it) => {
        if (it.id === 'dns') return 'DNS 已清空';
        const extra = [];
        if (it.skippedLocked) extra.push(`略過鎖定 ${it.skippedLocked}`);
        if (it.skippedRecent) extra.push(`保留最近修改 ${it.skippedRecent}`);
        return `${it.label}：${fmtBytes(it.freedBytes)}${extra.length ? '（' + extra.join('、') + '）' : ''}`;
      });
      toast(`清理完成：釋放 ${fmtBytes(res.totalFreedBytes)}，刪除 ${res.totalDeleted} 個檔案。${parts.join('；')}${res.manifestPath ? '（清理清單已存於日誌資料夾）' : ''}`, 'success', 6500);
    } else {
      let reason = CLEAN_ERRORS[res && res.error] || (res && res.error) || '未知錯誤';
      if (res && res.error === 'blocked-by-running' && Array.isArray(res.blockers) && res.blockers.length) {
        reason += '：' + res.blockers.map((b) => b.replace(/\.exe$/i, '')).join('、');
      }
      toast('清理未執行：' + reason, 'error', 5500);
    }
  } catch (err) {
    toast('清理失敗：' + (err && err.message ? err.message : err), 'error');
  } finally {
    setBusy(false);
  }
  await doScan({ silent: true });
}

/* ----------------------------- 動作：記憶體修剪 ----------------------------- */

function confirmTrim() {
  openConfirm({
    title: '確認：手動修剪記憶體',
    summary: '將對目前工作階段中工作集 ≥ 30 MB 的背景程序呼叫 EmptyWorkingSet，把工作集頁面移到分頁檔；有可見視窗的程序（含前景應用程式與瀏覽器）會自動跳過。',
    items: [{
      label: '修剪背景程序工作集',
      detail: '系統程序、安全軟體、服務、ReleaseCache 自身與有可見視窗的程序不會被處理',
      side: '—',
      badge: riskBadge('caution'),
    }],
    warnings: [
      '可用記憶體數字會上升，但被移出的頁面之後需要從分頁檔讀回，可能造成短暫卡頓與磁碟讀取增加。',
      '有可見視窗的程序（包含瀏覽器、通訊軟體、編輯器）會自動跳過；背景程序仍可能在您使用其功能時短暫受影響。',
      '這不是持續的效能優化：Windows 本身就會依需求管理記憶體，建議只在記憶體吃緊時使用。',
    ],
    danger: false,
    requireAck: true,
    confirmLabel: '確認修剪',
    onConfirm: runTrim,
  });
}

async function runTrim() {
  setBusy(true);
  try {
    const res = await window.rc.trimMemory();
    if (res && res.ok) {
      const avail = res.after && res.before
        ? `可用記憶體 ${fmtMB(res.before.availMB)} → ${fmtMB(res.after.availMB)}。`
        : '';
      const skippedFg = res.skippedForegroundCount ? `（已跳過 ${res.skippedForegroundCount} 個有可見視窗的程序）` : '';
      toast(`記憶體修剪完成：${res.trimmedCount} 個背景程序，工作集合計 ${fmtMB(res.wsBeforeMB)} → ${fmtMB(res.wsAfterMB)}。${avail}${skippedFg}`, 'success', 6500);
    } else {
      toast('記憶體修剪失敗：' + ((res && res.error) || '未知錯誤'), 'error');
    }
  } catch (err) {
    toast('記憶體修剪失敗：' + (err && err.message ? err.message : err), 'error');
  } finally {
    setBusy(false);
  }
  await doScan({ silent: true });
}

/* ----------------------------- 動作：待命清單 ----------------------------- */

function doStandby() {
  if (!state.scan || state.busy) return;
  if (!state.scan.elevated) { toast('清空待命清單需要管理員權限，請先以管理員重新啟動', 'warn'); return; }
  openConfirm({
    title: '確認：清空待命清單與系統檔案快取',
    summary: '將呼叫 NtSetSystemInformation(MemoryPurgeStandbyList) 清空待命清單，並重設系統檔案快取大小。',
    items: [{
      label: '待命清單（Standby List）＋系統檔案快取',
      detail: '需要管理員權限；Windows 會在需要時重新建立快取',
      side: '—',
      badge: riskBadge('advanced'),
    }],
    warnings: [
      '待命清單是有用的磁碟快取：清空後「可用記憶體」數字會上升，但接下來開啟程式與檔案可能變慢。',
      '不建議在記憶體充足時使用；若目前正在執行大量磁碟工作，請避免同時操作。',
    ],
    danger: true,
    requireAck: true,
    confirmLabel: '確認清空',
    onConfirm: runStandby,
  });
}

async function runStandby() {
  setBusy(true);
  try {
    const res = await window.rc.purgeStandby();
    if (res && res.ok) {
      const b = res.before ? fmtMB(res.before.standbyMB) : '—';
      const a = res.after ? fmtMB(res.after.standbyMB) : '—';
      toast(`待命清單已清空：${b} → ${a}。`, 'success', 6000);
    } else if (res && res.reason === 'not-elevated') {
      toast('需要管理員權限：請先按右上角「以管理員重新啟動」', 'warn');
    } else {
      toast('清空待命清單失敗：' + ((res && (res.error || res.ntStatus || res.reason)) || '未知錯誤'), 'error', 6000);
    }
  } catch (err) {
    toast('清空待命清單失敗：' + (err && err.message ? err.message : err), 'error');
  } finally {
    setBusy(false);
  }
  await doScan({ silent: true });
}

/* ----------------------------- 動作：終止背景程序 ----------------------------- */

function confirmKill() {
  const list = selectedProcessList();
  if (!list.length) return;
  openConfirm({
    title: `確認：關閉 ${list.length} 個背景程序`,
    summary: `將先嘗試正常關閉以下 ${list.length} 個程序（送出關閉訊息，最多等 2.5 秒），未結束才強制終止，合計工作集約 ${fmtBytes(list.reduce((s, p) => s + p.wsMB * 1048576, 0))}。`,
    items: list.map((p) => ({
      label: `${p.name}（PID ${p.pid}）`,
      detail: p.exe,
      side: fmtMB(p.wsMB),
      badge: riskBadge(p.risk),
    })),
    warnings: [
      '正常關閉會給程式機會儲存資料；但若 2.5 秒內未結束仍會強制終止，未儲存的內容可能遺失。',
      '若程式正在同步、下載、燒錄或備份，這些工作中斷後可能需要在程式內重新啟動。',
      '被終止的程式不會自動重新啟動；若它是常駐工具，相關功能（快捷鍵、通知、桌面效果等）會停止直到你再次開啟它。',
      '終止前會再次驗證 PID、名稱、路徑與啟動時間；身分不符或落在保護清單的程序會被拒絕。',
    ],
    danger: true,
    requireAck: true,
    confirmLabel: `關閉 ${list.length} 個程序`,
    onConfirm: () => runKill(list.map((p) => ({ pid: p.pid, name: p.name, exe: p.exe, started: p.started }))),
  });
}

async function runKill(targets) {
  setBusy(true);
  try {
    const res = await window.rc.killProcesses(targets);
    if (res && res.ok) {
      const items = res.items || [];
      const okItems = items.filter((i) => i.ok);
      const failItems = items.filter((i) => !i.ok);
      const freed = okItems.reduce((s, i) => s + (i.freedMB || 0), 0);
      const graceful = okItems.filter((i) => i.method === 'close-window').length;
      let msg = `已關閉 ${okItems.length} / ${items.length} 個程序${graceful ? `（其中 ${graceful} 個正常關閉）` : ''}，約釋放 ${fmtMB(freed)}。`;
      if (failItems.length) {
        msg += ' 未關閉：' + failItems.map((i) => `${i.name}（${i.reason}）`).join('、');
      }
      toast(msg, okItems.length ? 'success' : 'warn', 7000);
      state.selectedProcs.clear();
    } else {
      toast('關閉程序未執行：' + ((res && res.error) || '未知錯誤'), 'error');
    }
  } catch (err) {
    toast('關閉程序失敗：' + (err && err.message ? err.message : err), 'error');
  } finally {
    setBusy(false);
  }
  await doScan({ silent: true });
}

/* ----------------------------- 事件綁定 ----------------------------- */

function bindEvents() {
  $('btn-scan').addEventListener('click', () => doScan());
  $('btn-proc-refresh').addEventListener('click', () => doScan());
  $('btn-admin').addEventListener('click', async () => {
    if (state.busy) return;
    toast('正在以管理員身分重新啟動，請在 UAC 提示中選擇「是」…', 'info', 6000);
    try { await window.rc.relaunchAdmin(); } catch (err) {
      toast('無法重新啟動：' + (err && err.message ? err.message : err), 'error');
    }
  });

  $('btn-trim').addEventListener('click', confirmTrim);
  $('btn-onekey').addEventListener('click', () => {
    if (!state.scan || state.busy) return;
    const ids = oneKeyTargetIds();
    confirmClean(ids, $('opt-trim').checked);
  });
  $('opt-trim').addEventListener('change', renderOneKey);
  $('btn-clean').addEventListener('click', () => {
    if (!state.scan || state.busy) return;
    const ids = [...state.selectedTargets].filter((id) => {
      const t = state.scan.targets.find((x) => x.id === id);
      return t && t.kind === 'clean' && !t.disabledReason;
    });
    confirmClean(ids, false);
  });

  $('btn-lowonly').addEventListener('click', () => {
    if (!state.scan) return;
    state.selectedProcs.clear();
    for (const p of state.scan.processes || []) {
      if (p.risk === 'low') state.selectedProcs.add(procKey(p));
    }
    renderProcesses();
  });
  $('btn-kill').addEventListener('click', confirmKill);

  $('btn-export').addEventListener('click', async () => {
    try {
      const res = await window.rc.exportLog();
      if (res && res.ok) toast('審計日誌已匯出：' + res.filePath, 'success', 5000);
      else if (res && !res.canceled) toast('匯出失敗：' + (res.error || '未知錯誤'), 'error');
    } catch (err) {
      toast('匯出失敗：' + (err && err.message ? err.message : err), 'error');
    }
  });
  $('btn-open-log').addEventListener('click', async () => {
    try {
      const res = await window.rc.openLogDir();
      if (res && !res.ok) toast('無法開啟日誌資料夾：' + (res.error || ''), 'error');
    } catch (err) {
      toast('無法開啟日誌資料夾', 'error');
    }
  });

  // 對話框
  $('modal-close').addEventListener('click', closeModal);
  $('modal-cancel').addEventListener('click', closeModal);
  $('modal-confirm').addEventListener('click', confirmModal);
  $('modal-ack').addEventListener('change', (e) => {
    $('modal-confirm').disabled = !e.target.checked;
  });
  $('modal-root').addEventListener('mousedown', (e) => {
    if (e.target === $('modal-root')) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.modal) { e.preventDefault(); closeModal(); }
  });
}

/* ----------------------------- 啟動 ----------------------------- */

async function init() {
  bindEvents();

  window.rc.onLog((entry) => {
    if (entry && typeof entry.message === 'string') appendLog(entry);
  });

  try {
    const logRes = await window.rc.getLog();
    if (logRes && logRes.ok) {
      for (const e of logRes.entries || []) appendLog(e);
    }
  } catch { /* ignore */ }
  renderLogEmpty();

  try {
    const info = await window.rc.appInfo();
    if (info && info.ok) {
      $('log-sub').textContent = `完整日誌：${info.logDir}`;
    }
  } catch { /* ignore */ }

  await doScan();
}

document.addEventListener('DOMContentLoaded', init);
