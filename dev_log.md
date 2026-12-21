# ReleaseCache — 開發日誌（dev_log）

> 格式：每個條目含日期、目標、改動、驗證。原始碼事實以 GitHub 為準。

## 2026-12-21

### 目標 1：PowerShell CLI（`cli/rc.ps1`＋`cli/rc.js`）
- 改動：
  - 新增 `cli/rc.js`：指令 `scan`／`onekey`／`clean -Ids`／`trim`／`standby`／`kill -Pids｜-LowRisk`／`logs -Tail｜-Export｜-Path`／`help`／`version`；重用 `src/main` 的 `policy.js`、`actions.js`、`manifest.js`、`logger.js`。
  - 新增 `cli/rc.ps1`：UTF-8 BOM；攤平 `$args`；`-Admin` 以 `Start-Process -Verb RunAs -Wait` 提權重啟；尋找 `node.exe` 執行 `rc.js` 並回傳結束碼。
  - 安全：破壞性動作先預覽再確認；非 TTY 未加 `-Yes` fail-closed；`-Json` 純 JSON（PS 日誌走 stderr）；審計日誌與 manifest 與 GUI 同路徑（`RC_LOG_DIR` 可覆寫）。
  - 新增 `test/cli.test.js`（9 項）；README 增 CLI 章節。
- 驗證：`npm test` 40/40；非破壞性實測 `help`／`version`／`scan`（含 `-Json`）／`onekey -Preview`／`clean -Ids browserCache -Preview`（Chrome 執行中正確拒絕）／`trim -DryRun`／`standby -Preview`／`standby`（非管理員回報需管理員）／`logs -Tail`；未知目標、未知選項、非互動未加 `-Yes` 皆正確拒絕。
- 提交：`633c211`。

### 目標 2：瀏覽器版本機操作介面（`cli/ui-server.js`＋`ui` 指令）
- 背景：使用者要「一個 PowerShell 指令可以開啟操作介面，避開執行檔被 SentinelOne 阻擋」；確認採用瀏覽器版本機介面（只用 `node.exe`，不需 Electron／封裝 exe），並保留既有 CLI 指令。
- 改動：
  - 新增 `cli/ui-server.js`：Node `http` 伺服器（僅 `127.0.0.1`），提供 `src/renderer` 的 HTML/CSS/JS＋注入 `window.rc` shim（`/__rc/shim.js`），API `/api/*`（scan/clean/trim-memory/purge-standby/kill/get-log/export-log/open-log-dir/app-info）＋ SSE `/api/events`；隨機 token＋Cookie＋`X-RC-Token` 雙重提交、Host/Origin 檢查；審計日誌與 manifest 同 GUI 一致。
  - `cli/rc.js` 新增 `ui` 指令（`-Port`／`-NoOpen`／`-Admin` 提示）與 `openInBrowser`；help 文案更新。
  - renderer 端：伺服器端把 index.html 的 CSP `connect-src 'none'` 換成 `'self'` 並注入 shim（不改 repo 原始檔案，Electron 版不受影響）。
  - 新增 `test/ui-server.test.js`（14 項，含 HTTP 端點實測）；README 增「本機瀏覽器介面」章節、專案結構、驗證紀錄、已知限制。
- 驗證：
  - `npm test` **54/54**（31 既有＋9 CLI＋14 ui）。
  - 端點實測（暫存 `RC_LOG_DIR`）：`GET /` 無 Cookie 403、帶 `?token=` 302＋Set-Cookie、帶 Cookie 200（HTML 含 shim、`connect-src 'self'`）；`/api/scan` 回 `ok:true`（targets 7、elevated false）；`/api/clean ['bogus']` 回 `no-valid-targets`；`/api/kill []` 回 `empty-target-list`；`/api/app-info` 回 `mode:browser`；無 auth 403；SSE 200 `text/event-stream`。
  - `rc.js ui -Admin` 直接執行回 2 並提示改用 `rc.ps1`；`ui -NoOpen -Port 0` 從 stdout 取得 URL 並通過 403/200/302 驗證。
- 提交：`a57b659`（遠端 `main` 一致）。

### 其他事項
- 依授權清理：`D:\Self-developed_Apps\G3\ReleaseCache`、`%TEMP%\opencode\rc-repo-build`、`rc-recovery-bundle`、`rc-extract-asar.js`、`rc-p1-test.txt`、`%TEMP%\rc-*`、`%APPDATA%\ReleaseCache`（舊）全數刪除並驗證 11 個目標不存在。
- 本 clone（`%TEMP%\opencode\rc-cli`）保留為工作副本；`%APPDATA%\ReleaseCache\logs` 在 CLI 驗證時重新建立（正常審計日誌，未擅自刪除）。

## 2026-12-20 以前（摘要，詳見 README 驗證紀錄）

- P0-1／P0-2／P0-3：瀏覽器快取即時複查（fail-closed）、管理員模式實測與 UAC 重啟修復（`detached` 不可用）、測試補齊。
- P1：瀏覽器快取擴充 Brave/Opera/Vivaldi；記憶體修剪跳過有可見視窗程序（`skippedForeground`）；kill 先正常關閉（`close-window`）再強制；清理 manifest（實際刪除路徑，上限 5000）；可攜式建置（`electron-builder --dir`）；README 更新。commit `f8fa69a`。
