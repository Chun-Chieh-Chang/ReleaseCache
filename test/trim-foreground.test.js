'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { runScript } = require('../src/main/ps-runner');
const { findGuiApp } = require('../test-support/winapp');

let sandbox = null;
let guiApp = null;

function procInfo(pid) {
  const script = [
    `$p = Get-Process -Id ${Number(pid)} -ErrorAction Stop`,
    `[pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; exe = $p.Path; hasWindow = [bool]($p.MainWindowHandle -ne [IntPtr]::Zero) } | ConvertTo-Json -Compress`,
  ].join('; ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return JSON.parse(out.trim());
}

async function waitForWindow(pid) {
  for (let i = 0; i < 80; i++) {
    try {
      const data = procInfo(pid);
      if (data && data.exe && data.hasWindow) return data;
    } catch { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('視窗程序未就緒');
}

function trimPolicy() {
  return {
    denyNames: [],
    denyPatterns: [],
    selfPid: process.pid,
    selfNames: ['node'],
    minWsMB: 0,
  };
}

before(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-trim-'));
  guiApp = findGuiApp();
});

after(() => {
  try { fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
});

test('trim：skipForeground 會跳過有可見視窗的程序，dryRun 不實際修剪', async (t) => {
  if (!guiApp) { t.skip('找不到可用的內建 GUI 程式'); return; }
  const child = spawn(guiApp, [], { stdio: 'ignore' });
  try {
    await waitForWindow(child.pid);

    const res = await runScript('trim', {
      processPolicy: trimPolicy(),
      minWsMB: 0,
      skipForeground: true,
      dryRun: true,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.dryRun, true);
    assert.ok(res.skippedForeground.some((x) => x.pid === child.pid), '有可見視窗的程序應列在 skippedForeground');
    assert.ok(!res.candidates.some((x) => x.pid === child.pid), '有可見視窗的程序不應列入可修剪候選');
    assert.equal(res.skippedForegroundCount, res.skippedForeground.length);
    assert.equal(res.trimmedCount, 0);

    const all = await runScript('trim', {
      processPolicy: trimPolicy(),
      minWsMB: 0,
      skipForeground: false,
      dryRun: true,
    });
    assert.equal(all.ok, true, JSON.stringify(all));
    assert.ok(all.candidates.some((x) => x.pid === child.pid), 'skipForeground=false 時應列入候選');
    assert.equal(all.skippedForegroundCount, 0);

    // dryRun 不得實際修剪：視窗程序必須仍在執行
    await new Promise((r) => setTimeout(r, 200));
    let alive = true;
    try { process.kill(child.pid, 0); } catch { alive = false; }
    assert.equal(alive, true, 'dryRun 不可終止或影響程序');
  } finally {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
});
