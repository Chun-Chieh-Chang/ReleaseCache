'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const uiServer = require('../cli/ui-server');
const cli = require('../cli/rc.js');

function mkTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function rmTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
}

const NODE = process.execPath;
const cliPath = path.join(__dirname, '..', 'cli', 'rc.js');

/**
 * 用 node:http 直接發請求，避免 Node fetch 的 Host header 行為差異。
 * 回傳 { status, headers, body }
 */
function httpRequest(started, pathName, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const port = started.port;
    const host = '127.0.0.1:' + port;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathName,
        method,
        headers: { Host: host, ...headers },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: data,
          get: (k) => res.headers[k],
        }));
      },
    );
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

/* ------------------------------------------------------------------ *
 * 純邏輯：HTML 轉換與 shim
 * ------------------------------------------------------------------ */

test('buildIndexHtml：注入 shim 並放寬 connect-src', () => {
  const html = uiServer.buildIndexHtml();
  assert.match(html, /connect-src 'self'/);
  assert.doesNotMatch(html, /connect-src 'none'/);
  assert.match(html, /\/__rc\/shim\.js/);
  assert.match(html, /app\.js/);
  // shim 必須在 app.js 之前載入
  assert.ok(html.indexOf('/__rc/shim.js') < html.indexOf('app.js'), 'shim 必須先於 app.js');
});

test('buildShim：定義 window.rc 並包含所有 API 方法', () => {
  const shim = uiServer.buildShim();
  // 確認 window.rc 被定義（可能是 Object.defineProperty(window, 'rc', ...) 或 window.rc = ...）
  assert.ok(
    shim.includes("defineProperty(window, 'rc'") || shim.includes('window.rc = ') || shim.includes("window.rc="),
    `shim 必須定義 window.rc，實際：\n${shim.slice(-300)}`,
  );
  for (const m of ['scan', 'clean', 'trimMemory', 'purgeStandby', 'killProcesses', 'relaunchAdmin', 'getLog', 'exportLog', 'openLogDir', 'appInfo', 'onLog']) {
    assert.match(shim, new RegExp(m), `shim 缺少方法 ${m}`);
  }
  assert.match(shim, /EventSource/);
  assert.match(shim, /X-RC-Token/);
  assert.match(shim, /rc_token/);
});

/* ------------------------------------------------------------------ *
 * 伺服器行為（使用 RC_LOG_DIR 暫存目錄，不影響真實日誌）
 * ------------------------------------------------------------------ */

async function withServer(t, name, fn) {
  const dir = mkTemp(`rc-${name}-logs-`);
  const tmp = mkTemp(`rc-${name}-tmp-`);
  try {
    const started = await uiServer.startUiServer({
      logDir: dir,
      port: 0,
      documentsDir: tmp,
      openDir: () => {}, // stub，避免開 explorer
    });
    await fn(started);
    await started.close();
  } finally {
    rmTemp(dir);
    rmTemp(tmp);
  }
}

test('ui-server：GET / 無 Cookie 時 403，帶 token 時 302 並 Set-Cookie', async (t) => {
  await withServer(t, 'auth', async (started) => {
    const { port, token } = started;
    const host = '127.0.0.1:' + port;

    const r1 = await httpRequest(started, '/', {});
    assert.equal(r1.status, 403);

    const r2 = await httpRequest(started, '/?token=' + token, {});
    assert.equal(r2.status, 302);
    const setCookie = r2.get('set-cookie');
    assert.ok(Array.isArray(setCookie) || typeof setCookie === 'string', 'set-cookie 必須存在');
    const setCookieStr = Array.isArray(setCookie) ? setCookie.join('; ') : setCookie;
    assert.match(setCookieStr, /rc_token=/);
    assert.equal(r2.get('location'), '/');

    const r3 = await httpRequest(started, '/?token=wrongtoken', {});
    assert.equal(r3.status, 403);
  });
});

test('ui-server：GET / 帶 Cookie 時回 HTML，並包含 shim', async (t) => {
  await withServer(t, 'html', async (started) => {
    const r = await httpRequest(started, '/', { headers: { Cookie: 'rc_token=' + started.token } });
    assert.equal(r.status, 200);
    assert.match(r.body, /\/__rc\/shim\.js/);
    assert.match(r.body, /connect-src 'self'/);
    assert.match(r.body, /ReleaseCache/);
  });
});

test('ui-server：GET /__rc/shim.js 需要 Cookie', async (t) => {
  await withServer(t, 'shim', async (started) => {
    const rNo = await httpRequest(started, '/__rc/shim.js', {});
    assert.equal(rNo.status, 403);
    const r = await httpRequest(started, '/__rc/shim.js', { headers: { Cookie: 'rc_token=' + started.token } });
    assert.equal(r.status, 200);
    assert.match(r.get('content-type') || '', /javascript/);
    assert.match(r.body, /defineProperty\(window,\s*'rc'/);
    assert.match(r.body, /X-RC-Token/);
    assert.match(r.body, /EventSource/);
  });
});

test('ui-server：POST /api/* 需要 Cookie 與 X-RC-Token 標頭', async (t) => {
  await withServer(t, 'api-auth', async (started) => {
    const okHeaders = {
      'Content-Type': 'application/json',
      'X-RC-Token': started.token,
      'Cookie': 'rc_token=' + started.token,
    };

    // 無 token header → 403
    const r1 = await httpRequest(started, '/api/scan', { method: 'POST', headers: { ...okHeaders, 'X-RC-Token': '' } });
    assert.equal(r1.status, 403);

    // 無 cookie → 403
    const r2 = await httpRequest(started, '/api/scan', { method: 'POST', headers: { ...okHeaders, Cookie: '' } });
    assert.equal(r2.status, 403);

    // 無效 Origin → 403
    const r3 = await httpRequest(started, '/api/scan', {
      method: 'POST',
      headers: { ...okHeaders, Origin: 'http://evil.example' },
    });
    assert.equal(r3.status, 403);

    // 無效 Content-Type → 415
    const r4 = await httpRequest(started, '/api/scan', {
      method: 'POST',
      headers: { ...okHeaders, 'Content-Type': 'text/plain' },
      body: '{}',
    });
    assert.equal(r4.status, 415);

    // 正確 → 200
    const r5 = await httpRequest(started, '/api/app-info', { method: 'POST', headers: okHeaders, body: 'null' });
    assert.equal(r5.status, 200);
    const data = JSON.parse(r5.body);
    assert.equal(data.ok, true);
    assert.equal(data.mode, 'browser');
  });
});

test('ui-server：POST /api/clean 未知目標代號回 no-valid-targets', async (t) => {
  await withServer(t, 'clean', async (started) => {
    const headers = {
      'Content-Type': 'application/json',
      'X-RC-Token': started.token,
      'Cookie': 'rc_token=' + started.token,
    };
    const r = await httpRequest(started, '/api/clean', {
      method: 'POST',
      headers,
      body: JSON.stringify(['bogus']),
    });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, false);
    assert.equal(data.error, 'no-valid-targets');
    assert.equal(data.rejected.length, 1);
    assert.equal(data.rejected[0].id, 'bogus');
  });
});

test('ui-server：POST /api/kill 空清單回 empty-target-list', async (t) => {
  await withServer(t, 'kill', async (started) => {
    const headers = {
      'Content-Type': 'application/json',
      'X-RC-Token': started.token,
      'Cookie': 'rc_token=' + started.token,
    };
    const r = await httpRequest(started, '/api/kill', {
      method: 'POST',
      headers,
      body: JSON.stringify([]),
    });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, false);
    assert.equal(data.error, 'empty-target-list');
  });
});

test('ui-server：GET /api/events 回 SSE content-type，可收到 connected comment', async (t) => {
  await withServer(t, 'events', async (started) => {
    const port = started.port;
    const host = '127.0.0.1:' + port;
    const req = http.request(
      { hostname: '127.0.0.1', port, path: '/api/events', method: 'GET', headers: { Host: host, Cookie: 'rc_token=' + started.token } },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'] || '', /text\/event-stream/);
        let data = '';
        res.on('data', (c) => {
          data += c;
          if (data.includes(': connected')) {
            res.destroy(); // 收到足夠數據後主動關閉
          }
        });
        res.on('end', () => {});
        res.on('error', () => {});
        // 讀取後驗證
        setTimeout(() => {
          assert.match(data, /: connected/);
        }, 500);
      },
    );
    req.on('error', () => {});
    await new Promise((r) => setTimeout(r, 1200));
    req.destroy();
  });
});

test('ui-server：export-log 寫入 documentsDir，app-info 回傳 logDir', async (t) => {
  await withServer(t, 'export', async (started) => {
    const headers = {
      'Content-Type': 'application/json',
      'X-RC-Token': started.token,
      'Cookie': 'rc_token=' + started.token,
    };
    // 先寫入一筆日誌
    const r0 = await httpRequest(started, '/api/get-log', { method: 'POST', headers, body: 'null' });
    assert.equal(r0.status, 200);

    const r = await httpRequest(started, '/api/export-log', { method: 'POST', headers, body: 'null' });
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, true);
    assert.ok(data.filePath, 'filePath 必須非空');
    assert.ok(fs.existsSync(data.filePath), '匯出檔案必須存在');

    const r2 = await httpRequest(started, '/api/app-info', { method: 'POST', headers, body: 'null' });
    const info = JSON.parse(r2.body);
    assert.equal(info.logDir, started.logDir);
  });
});

/* ------------------------------------------------------------------ *
 * rc.js：ui 指令參數解析與行為
 * ------------------------------------------------------------------ */

test('rc.js：ui 參數解析（-Port、-NoOpen、-Admin）', () => {
  const a = cli.parseArgs(['ui', '-Port', '43100', '-NoOpen']);
  assert.equal(a.command, 'ui');
  assert.equal(a.options.port, 43100);
  assert.equal(a.options.noopen, true);
  assert.equal(a.options.admin, false);

  const b = cli.parseArgs(['ui', '-Admin']);
  assert.equal(b.options.admin, true);

  const c = cli.parseArgs(['ui', '-Port', '0']);
  assert.equal(c.options.port, 0);

  assert.throws(() => cli.parseArgs(['ui', '-Port', '70000']), /65535/);
  assert.throws(() => cli.parseArgs(['ui', '-Port', 'abc']), /65535/);
});

test('rc.js：ui -Admin 回結束碼 2，並提示改用 rc.ps1', () => {
  const dir = mkTemp('rc-ui-admin-');
  try {
    const r = spawnSync(NODE, [cliPath, 'ui', '-Admin'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      env: { ...process.env, RC_LOG_DIR: dir },
    });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /rc\.ps1/);
  } finally {
    rmTemp(dir);
  }
});

test('rc.js：ui -NoOpen 啟動後可從 stdout 取得 URL，且無 token 時 403', async () => {
  const dir = mkTemp('rc-ui-live-');
  try {
    const child = spawn(NODE, [cliPath, 'ui', '-NoOpen', '-Port', '0'], {
      env: { ...process.env, RC_LOG_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let resolved = false;

    const urlPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for URL')), 15000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (!resolved) {
          const m = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]+/);
          if (m) {
            clearTimeout(timer);
            resolved = true;
            resolve(m[0]);
          }
        }
      });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (!resolved) reject(new Error('process exited before URL, code=' + code + ' stdout=' + stdout));
      });
    });

    const fullUrl = await urlPromise;
    const port = fullUrl.match(/:(\d+)/)[1];
    const token = fullUrl.split('token=')[1];
    const http = require('node:http');
    const doRequest = (pathName, { method = 'GET', headers = {}, body = null } = {}) => {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: Number(port),
            path: pathName,
            method,
            headers: { Host: '127.0.0.1:' + port, ...headers },
          },
          (res) => {
            let d = '';
            res.on('data', (c) => { d += c; });
            res.on('end', () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
          },
        );
        req.on('error', reject);
        if (body !== null && body !== undefined) req.write(body);
        req.end();
      });
    };

    // 無 cookie → 403
    const r1 = await doRequest('/');
    assert.equal(r1.status, 403, 'no-cookie 應回 403，實際 ' + r1.status);

    // 帶 cookie → 200，HTML 包含 shim
    const r2 = await doRequest('/', { headers: { Cookie: 'rc_token=' + token } });
    assert.equal(r2.status, 200, 'with-cookie 應回 200，實際 ' + r2.status);
    assert.match(r2.body, /\/__rc\/shim\.js/);
    assert.match(r2.body, /connect-src 'self'/);

    // 帶 token → 302
    const r3 = await doRequest('/?token=' + token);
    assert.equal(r3.status, 302, 'token-redirect 應回 302，實際 ' + r3.status);

    // /__rc/shim.js 帶 cookie → 200
    const r4 = await doRequest('/__rc/shim.js', { headers: { Cookie: 'rc_token=' + token } });
    assert.equal(r4.status, 200);
    assert.match(r4.body, /defineProperty\(window,\s*'rc'/);

    // /api/scan 帶 cookie+X-RC-Token → 200，且 ok:true（實際執行掃描）
    const r5 = await doRequest('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RC-Token': token, Cookie: 'rc_token=' + token },
      body: 'null',
    });
    assert.equal(r5.status, 200, 'api/scan 應回 200，實際 ' + r5.status + ' body: ' + r5.body.slice(0, 200));
    const scanData = JSON.parse(r5.body);
    assert.equal(scanData.ok, true);
    assert.ok(Array.isArray(scanData.state && scanData.state.targets));

    child.kill();
    await new Promise((r) => child.on('exit', r));
    assert.ok(true);
  } finally {
    rmTemp(dir);
  }
});

test('rc.js：help 包含 ui 指令說明', () => {
  const r = spawnSync(NODE, [cliPath, 'help'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ui\s+開啟本機瀏覽器操作介面/);
  assert.match(r.stdout, /-NoOpen/);
  assert.match(r.stdout, /-Port/);
});
