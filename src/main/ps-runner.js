'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const PS_DIR = path.join(__dirname, '..', 'ps');
const RESULT_MARK = '##RESULT##';
const LOG_MARK = '##LOG##';
const MAX_BUFFER = 16 * 1024 * 1024;

function getPowerShellPath() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

const scriptCache = new Map();

function loadScript(name) {
  if (!/^[a-z-]+$/.test(name)) throw new Error('invalid script name: ' + name);
  if (!scriptCache.has(name)) {
    const common = fs.readFileSync(path.join(PS_DIR, 'common.ps1'), 'utf8');
    const body = fs.readFileSync(path.join(PS_DIR, name + '.ps1'), 'utf8');
    scriptCache.set(name, common + '\n' + body);
  }
  return scriptCache.get(name);
}

/**
 * 以 -EncodedCommand 執行 PowerShell 腳本；參數透過環境變數 RC_SPEC 以 JSON 傳入，
 * 避免任何字串拼接進命令列造成注入。
 */
function runScript(name, spec, options = {}) {
  const { onLog = null, timeoutMs = 240000, env: envOverrides = null } = options;

  return new Promise((resolve) => {
    let script;
    try {
      script = loadScript(name);
    } catch (err) {
      resolve({ ok: false, runnerError: true, error: err.message });
      return;
    }

    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const env = { ...process.env, ...(envOverrides || {}), RC_SPEC: JSON.stringify(spec ?? {}) };

    let child;
    try {
      child = spawn(
        getPowerShellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (err) {
      resolve({ ok: false, runnerError: true, error: 'spawn failed: ' + err.message });
      return;
    }

    let stdout = '';
    let stderr = '';
    let resultLine = null;
    let finished = false;

    const finish = (payload) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(payload);
    };

    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ ok: false, runnerError: true, error: 'timeout' });
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_BUFFER) stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_BUFFER) stderr += chunk;
    });

    child.on('error', (err) => {
      finish({ ok: false, runnerError: true, error: 'spawn error: ' + err.message });
    });

    child.on('close', (code) => {
      if (finished) return;
      const lines = stdout.split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith(LOG_MARK)) {
          try {
            const entry = JSON.parse(line.slice(LOG_MARK.length));
            if (onLog && entry && typeof entry.msg === 'string') {
              onLog({ level: entry.level || 'info', msg: entry.msg, source: name });
            }
          } catch { /* ignore malformed log line */ }
        } else if (line.startsWith(RESULT_MARK)) {
          resultLine = line.slice(RESULT_MARK.length);
        }
      }

      if (!resultLine) {
        const tail = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join('\n');
        finish({
          ok: false,
          runnerError: true,
          error: tail || ('script produced no result (exit code ' + code + ')'),
        });
        return;
      }

      try {
        finish(JSON.parse(resultLine));
      } catch (err) {
        finish({ ok: false, runnerError: true, error: 'invalid result JSON: ' + err.message });
      }
    });
  });
}

module.exports = { runScript };
