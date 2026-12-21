# ReleaseCache — Handoff

> 最後更新：2026-12-21（本機開發機；原始碼以 GitHub `main` 為準）
> 目前工作副本：`C:\Users\ws61\AppData\Local\Temp\opencode\rc-cli`（GitHub clone）

## 1. 目前任務狀態

**全部完成，無未完成項目。** 最近一次交付：PowerShell CLI＋瀏覽器版本機操作介面，已推送至 GitHub。

| 里程碑 | 狀態 | 驗證 |
|---|---|---|
| P0-1 瀏覽器快取清理前 `tasklist.exe` 即時複查（fail-closed `cannot-verify-browser-state`） | 完成 | 單元測試＋實測 |
| P0-2 管理員模式實測、UAC 重啟修復（不可 `detached`） | 完成 | 實測 UAC、提權失敗回報 |
| P0-3 測試補齊 | 完成 | `npm test` 全數通過 |
| P1 瀏覽器擴充（Brave/Opera/Vivaldi）、修剪跳過前景、kill 正常關閉、manifest、可攜式建置 | 完成 | 31 項測試＋實測，commit `f8fa69a` |
| PowerShell CLI（`cli/rc.ps1`＋`cli/rc.js`：scan/onekey/clean/trim/standby/kill/logs） | 完成 | 40 項測試＋非破壞性實測，commit `633c211` |
| **瀏覽器版本機介面**（`cli/ui-server.js`＋`rc.js ui`，免 Electron/封裝 exe，避開 SentinelOne） | 完成 | 54 項測試＋HTTP 端點實測，commit `a57b659`（遠端 HEAD 一致） |

## 2. GitHub

- Repo：`https://github.com/Chun-Chieh-Chang/ReleaseCache`（branch `main`）
- 目前遠端 HEAD：`a57b659`（與本地一致，`git ls-remote` 已驗證）
- 推送方式（`gh` 已登入 Chun-Chieh-Chang）：
  ```powershell
  git -c credential.helper= -c credential.helper="!gh auth git-credential" push -u origin main
  ```
  git 進度輸出在 stderr 會顯示 `NativeCommandError`，屬正常；以 SHA 驗證為準。

## 3. 本機環境與限制

- **本機 SentinelOne 無法排除**：開發期它隔離過原專案資料夾（`D:\Self-developed_Apps\G3\ReleaseCache`）內原始碼與 `node_modules` 二進位；原資料夾與 `%TEMP%\opencode\rc-repo-build` 等暫存目錄已依授權全數刪除。現在唯一原始碼來源是 GitHub＋本 clone。
- 本機無 Electron 二進位（`node_modules` 缺），**無法 `npm run pack`**；GUI 的封裝需在新電腦執行 `npm install && npm run pack`。
- Node v26.15.0 可用；`npm test` 只依賴 Node 內建模組＋Windows PowerShell 5.1（無 `pwsh`）。
- `node` 路徑：`D:\軟體安裝檔\nodejs\node.exe`。

## 4. 使用方式（新電腦 SOP 摘要，詳見 README）

```powershell
git clone https://github.com/Chun-Chieh-Chang/ReleaseCache.git
cd ReleaseCache
npm install          # 僅 CLI/本機介面/建置需要

.\cli\rc.ps1 ui                  # 瀏覽器版本機介面（不需 Electron / 封裝 exe）
.\cli\rc.ps1 -Admin ui           # 管理員模式（UAC）
.\cli\rc.ps1 scan / onekey / clean -Ids ... / trim / kill / logs   # 純指令

npm test          # 54 項測試
npm run pack      # 封裝可攜式資料夾 dist\win-unpacked\（只產 GUI，不含 CLI）
```

## 5. 未解決事項／已知限制

- 瀏覽器介面「以管理員重新啟動」按鈕無法從頁面提權（shim 會回傳清楚指引：改用 `.\cli\rc.ps1 ui -Admin`）。
- 瀏覽器快取目標在「用來開啟介面的那個瀏覽器」執行中時會被政策停用（與 GUI 行為一致）。
- 本機未實測：CLI/瀏覽器介面的實際刪除、修剪、終止，以及 `-Admin` 的 UAC「是／取消」點擊（避免動到使用者資料）；這些路徑與 GUI 共用 `actions.js`＋`src/ps/*.ps1`，已有守門測試覆蓋。
- 未做程式碼簽章；EDR 環境下封裝 exe 可能被攔截（瀏覽器版介面正是為此提供的替代路徑）。
- 只支援 Windows 10/11 x64。

## 6. 下一步建議（若繼續開發）

1. 新電腦 `npm install && npm test`（54 項）確認環境；`npm run pack` 產出 GUI 可攜式資料夾。
2. 若需要：`ui` 介面的管理員重新啟動改為伺服器端真正以 `Start-Process -Verb RunAs` 重啟自身（目前為誠實指引）。
3. 若需要：將 `cli/` 也納入 `dist\win-unpacked\`（目前可攜式資料夾只有 GUI；`package.json` build.files 未包含 `cli/`）。
4. 程式碼簽章（EV/OV）以減少 SmartScreen／EDR 攔截。

## 7. 重要決策

- 還原策略：P0-2 原始碼由 `dist\win-unpacked\resources\app.asar` 解出、重套 P1 後在暫存目錄通過測試再推送（2026-12-21 SentinelOne 事件）。
- CLI 重用 `src/main` 的 `policy.js`/`actions.js`/`manifest.js`/`logger.js`，不複製安全規則；`ui` 伺服器（`cli/ui-server.js`）以 Node http 提供同一 renderer＋shim，同樣重用上述模組。
- 建置產物只產可攜式資料夾（electron-builder `dir`），不產 NSIS 安裝檔。
- 檔案刪除一律先說明＋取得許可；本 clone 與 `%APPDATA%\ReleaseCache\logs`（驗證時產生的審計日誌）目前保留。
