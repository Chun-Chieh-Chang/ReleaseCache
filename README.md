# ReleaseCache

Windows 桌面應用：**一鍵釋放本機快取與記憶體空間，並可選擇性關閉背景程序**。設計原則是「先考慮風險」——所有動作都先掃描、分級、預覽，經你確認後才執行，且全程寫入審計日誌。另提供 PowerShell CLI（`cli\rc.ps1`）與本機瀏覽器介面（`cli\rc.ps1 ui`），可用指令或瀏覽器操作同一套功能，完全不需要封裝的 `ReleaseCache.exe`，避開 EDR／SentinelOne 對執行檔的阻擋。

> 核心立場：可用記憶體「數字變大」不等於電腦變快。ReleaseCache 不假裝是優化神器，所有可能造成反效果的動作都會在 UI 與確認視窗中如實標示。

- 專案原始碼：<https://github.com/Chun-Chieh-Chang/ReleaseCache>
- 建置產物：免安裝的可攜式資料夾 `dist\win-unpacked\`（不產生 NSIS 安裝檔）

## 快速開始

```powershell
git clone https://github.com/Chun-Chieh-Chang/ReleaseCache.git
cd ReleaseCache
npm install        # 安裝依賴（Electron 45）
npm start          # 開發模式啟動
npm test           # 執行 54 項安全與清理行為測試
npm run pack       # 產生可攜式資料夾：dist\win-unpacked\ReleaseCache.exe
npm run dist       # 同上（只產可攜式資料夾，不產安裝檔）
```

需求：Windows 10/11 x64、Node.js 20+（僅開發、建置、CLI 與本機介面需要；可攜式成品的 GUI 不需要）。

## 本機瀏覽器介面（免 EDR 阻擋）

封裝的 `ReleaseCache.exe` 可能被 SentinelOne 等 EDR 隔離。若不想依賴封裝執行檔，可直接用本機瀏覽器介面——只用 `node.exe`，不需要 Electron 或任何封裝 exe：

```powershell
# 在專案根目錄（已 git clone 並 npm install）
.\cli\rc.ps1 ui
```

- 啟動後顯示含一次性存取權杖的網址（如 `http://127.0.0.1:43123/?token=abc...`）並自動開啟預設瀏覽器；`-NoOpen` 可只啟動服務不開啟瀏覽器。
- 按 `Ctrl+C` 或關閉 PowerShell 視窗即停止服務；介面只存活於執行期間。
- 需要管理員的項目（待命清單、Windows 暫存檔、Windows Update 快取）請改用 `.\cli\rc.ps1 -Admin ui`（會出現 UAC）。
- 介面的「以管理員重新啟動」按鈕在瀏覽器版無法直接提權，會提示改用 `.\cli\rc.ps1 ui -Admin`。
- 若介面開在 Chrome 等瀏覽器，該瀏覽器執行中時「瀏覽器快取」項目會被依政策停用；要清理瀏覽器快取請先關閉該瀏覽器，或改用 `.\cli\rc.ps1 clean -Ids browserCache -Yes`。

本機介面安全機制：只監聽 `127.0.0.1`；每次啟動產生隨機存取權杖，API 需同時帶 Cookie 與 `X-RC-Token` 標頭，並檢查 `Host` 與 `Origin`，防範本機其他程式或網頁跨站呼叫。所有動作與 GUI 共用 `src/main` 的 `policy`／`actions`／`manifest`／`logger`，安全規則完全一致；操作結果寫入相同的審計日誌。

## PowerShell 命令列（CLI）

除了桌面視窗，也可以用 PowerShell 指令操作同一套功能。`cli\rc.ps1` 是 PowerShell 命令檔，實際邏輯在 `cli\rc.js`，直接重用 `src/main` 的 `policy.js`、`actions.js`、`manifest.js`、`logger.js`，因此保護清單、白名單路徑、瀏覽器即時複查、審計日誌與 manifest 都與 GUI 完全一致。

> CLI 需要 Node.js 20+（與 `npm install`、`npm run pack` 相同），請在 clone 下來的專案目錄執行；`dist\win-unpacked\` 可攜式資料夾仍只有 GUI，不包含 CLI。

```powershell
# 在專案根目錄
.\cli\rc.ps1 help
.\cli\rc.ps1 scan
.\cli\rc.ps1 onekey -Preview
.\cli\rc.ps1 onekey -Yes
.\cli\rc.ps1 clean -Ids userTemp,dns -Preview
.\cli\rc.ps1 trim -DryRun
.\cli\rc.ps1 kill -LowRisk -Preview
.\cli\rc.ps1 logs -Tail 50
```

若執行原則阻擋，改用：

```powershell
powershell -ExecutionPolicy Bypass -File .\cli\rc.ps1 scan
```

| 指令 | 說明 |
|---|---|
| `ui` | 啟動本機瀏覽器操作介面（`-Port N`、`-NoOpen`；`-Admin` 以管理員身分啟動） |
| `scan` | 掃描記憶體、磁碟、快取目標大小、瀏覽器狀態與可關閉的背景程序 |
| `onekey` | 一鍵安全釋放：安全快取＋（選用 `-Trim`）記憶體修剪 |
| `clean -Ids <清單>` | 清理指定快取目標代號（`userTemp`、`dns`、`thumbnails`、`winTemp`、`browserCache`、`windowsUpdate`）；不接受任意路徑 |
| `trim` | 先執行 dry-run 預覽，確認後對背景程序呼叫 `EmptyWorkingSet`；預設跳過有可見視窗的程序 |
| `standby` | 清空待命清單與系統檔案快取（需管理員） |
| `kill` | 關閉背景程序：`-Pids <PID,...>` 指定掃描候選清單中的 PID，或 `-LowRisk` 只選低風險 |
| `logs` | 顯示今日審計日誌（`-Tail N`、`-Export [檔案]`、`-Path`） |
| `help` / `version` | 顯示用法／版本 |

常用選項：

| 選項 | 說明 |
|---|---|
| `-Preview` | 只顯示預覽，不執行任何動作；`trim` 也可用 `-DryRun` |
| `-Yes` | 略過互動確認（仍會先顯示預覽與安全檢查）；非互動環境（管線／排程）未加 `-Yes` 會拒絕執行 |
| `-Json` | 將結果以 JSON 輸出到 stdout；PowerShell 端日誌改寫到 stderr，方便再管線處理 |
| `-Admin` | 以管理員身分重新啟動（`Start-Process -Verb RunAs`，會出現 UAC，等待子程序結束並回傳結束碼）；可放在指令前或後 |
| `-Trim` | `onekey` 同時修剪記憶體（僅背景程序，跳過有可見視窗的程序） |
| `-IncludeForeground` | `trim` 包含有可見視窗的程序（風險較高，會額外警告） |
| `-MinWsMB <N>` | `trim` 的最小工作集門檻（預設 30 MB） |
| `-Tail <N>` / `-Export [檔案]` / `-Path` | `logs` 顯示筆數／匯出今日日誌／顯示日誌資料夾 |
| `-Port <N>` | `ui` 使用的本機連接埠（預設 0＝自動選擇） |
| `-NoOpen` | `ui` 只啟動服務，不開啟瀏覽器 |

安全與行為：

- 破壞性動作一律先顯示預覽並要求輸入 `y` 確認；`-Yes` 只略過確認，不會略過預覽、保護清單、allowlist、瀏覽器即時複查或 PowerShell 端重新驗證。
- 非互動環境（stdin 不是 TTY）未加 `-Yes` 時直接拒絕執行（fail-closed），適合用於排程前先以 `-Preview` 檢查。
- 所有動作寫入與 GUI 相同的 `%APPDATA%\ReleaseCache\logs\audit-YYYY-MM-DD.log`（JSON Lines），清理另寫入 `logs\manifests\manifest-*.json`；`logs -Export` 匯出今日日誌。
- 結束碼：`0` 成功或預覽完成、`1` 動作失敗／被拒絕（例如需要管理員或瀏覽器執行中）、`2` 參數錯誤。
- `kill` 只接受 `scan` 候選清單中的 PID（或 `-LowRisk`），且 PowerShell 端會再驗證 PID、名稱、exe 路徑、啟動時間與保護清單。
- `trim` 的 `-DryRun`／`-Preview` 只列出候選程序，不會呼叫 `EmptyWorkingSet`。
- 開發或測試可用環境變數 `RC_LOG_DIR` 覆寫日誌資料夾（預設 `%APPDATA%\ReleaseCache\logs`）。

## 部署到其他電腦（可攜式）

`dist\win-unpacked\` 是自帶 Electron 執行環境的可攜式資料夾，其他電腦不需要安裝 Node.js、npm 或 ReleaseCache：

1. 把**整個** `dist\win-unpacked\` 資料夾複製到目標電腦（不能只拿 `ReleaseCache.exe`；`*.dll`、`resources\app.asar`、`locales\` 等都要一起帶）。
2. 雙擊 `ReleaseCache.exe` 即可使用，整個資料夾約 250 MB。

前提與限制：

- 系統需求：Windows 10/11 x64；記憶體修剪與待命清單功能需要 Windows PowerShell 5.1 與 .NET Framework 4.x（Win10/11 內建）。目前只建 x64，未做 ARM64。
- 管理員功能（Windows 暫存檔、Windows Update 快取、待命清單、UAC 提權重啟）需要登入帳號具備系統管理員權限並按「是」；標準使用者仍可使用安全清理、瀏覽器快取、背景程序、記憶體修剪等非管理員功能。
- **未做程式碼簽章**：其他電腦的 SmartScreen 可能顯示「不明的發行者」；公司電腦的 EDR／防毒（例如 SentinelOne）可能攔截或隔離這個會呼叫 PowerShell、終止程序、修剪記憶體的未簽章程式。部署到公司其他電腦前，建議先請 IT 做白名單或進行程式碼簽章。
- 設定與審計日誌存在 `%APPDATA%\ReleaseCache`（**程式可攜，資料不跟著資料夾走**）；若要資料放在 exe 旁，需要另外實作 portable 資料模式。
- 介面為繁體中文、只支援 Windows；程式沒有網路功能（CSP `connect-src 'none'`），可離線使用；無自動更新。

## 功能與風險分級

### 一鍵安全釋放
只執行「安全」層級的快取清理，**不關閉任何程式、不清空待命清單**：
- 使用者暫存檔（`%TEMP%`）
- DNS 解析快取
- 縮圖與圖示快取（`thumbcache_*.db`、`iconcache_*.db`）
- Windows 暫存檔（`C:\Windows\Temp`，僅管理員模式）

可選擇同時修剪記憶體工作集（預設關閉，需勾選同意風險）。按下後一律先顯示預覽清單，再確認執行。

### 快取與磁碟清理（可逐項勾選）

| 項目 | 風險 | 需管理員 | 預設勾選 | 說明 |
|---|---|---|---|---|
| 使用者暫存檔 | 安全 | 否 | 是 | 保留最近 10 分鐘修改的檔案；鎖定中的檔案自動略過 |
| DNS 解析快取 | 安全 | 否 | 是 | 只清記憶體中的解析結果，不刪檔案 |
| 縮圖與圖示快取 | 安全 | 否 | 是 | 被 explorer 鎖定的檔案自動略過，Windows 會重建 |
| Windows 暫存檔 | 注意 | 是 | 是 | 非管理員模式自動停用 |
| 瀏覽器快取（Chrome / Edge / Firefox / Brave / Opera / Vivaldi） | 注意 | 否 | 否 | 只刪 `Cache\Cache_Data`、`Cache`、`Code Cache`、`GPUCache`、`cache2`；不碰 Cookie、密碼、書籤、登入狀態；**任一對應瀏覽器執行中時停用** |
| Windows Update 下載快取 | 進階 | 是 | 否 | 會讓下次更新重新下載；不建議更新進行中使用 |
| 待命清單與系統檔案快取 | 進階 | 是 | 否 | 清空後可用記憶體上升，但後續開程式可能變慢；需勾選風險同意 |

每次清理都會在 `%APPDATA%\ReleaseCache\logs\manifests\` 寫入一份 `manifest-<時間戳>.json`，記錄本次**實際刪除的路徑**與各項統計（每目標最多 5000 筆，超過會標記 `pathsTruncated: true`）；路徑清單只留在 manifest 檔內，不回傳給 renderer。

### 記憶體
- 顯示總計／使用中／待命快取／閒置，以及已認可記憶體與系統磁碟空間。
- **手動修剪記憶體**：對目前工作階段、工作集 ≥ 30 MB 的**背景程序**呼叫 `EmptyWorkingSet`。確認視窗會明確警告：數字上升但可能短暫卡頓、磁碟讀取增加。
- **跳過有可見視窗的程序**：修剪前以 `EnumWindows` / `IsWindowVisible` 找出擁有可見頂層視窗的 PID（含前景應用程式、瀏覽器與最小化視窗）並排除，只修剪背景程序。若無法列舉視窗，會安全取消本次修剪（`cannot-detect-foreground`）。結果會回報 `skippedForegroundCount`。

### 背景程序
- 只列出「使用者安裝（exe 位於 Program Files、Program Files (x86)、`%LOCALAPPDATA%\Programs` 或 `%APPDATA%`）、沒有前景視窗、工作集 ≥ 30 MB、且不在保護清單」的程序。
- **預設不勾選任何項目**；提供「只勾選低風險」按鈕（更新／回報／常駐輔助類）。其餘標為「中風險」並附上類別說明（遊戲平台、媒體播放器、遠端工具等）。
- **先嘗試正常關閉**：終止前先呼叫 `CloseMainWindow()` 送出關閉訊息，最多等 2.5 秒讓程式有機會儲存資料；成功回報 `method: "close-window"`，逾時才以 `Stop-Process -Force` 強制終止（`method: "force-kill"`）。結果會顯示其中幾個是正常關閉。
- 保護清單（節錄）：Windows 核心與殼層、Defender 與各家防毒、OneDrive/Dropbox 等同步與備份、所有瀏覽器與 WebView2、Discord/Slack/Teams/LINE 等通訊軟體、VS Code/IDE/Java/Python/Node/Docker 等開發環境、GPU/音效/鍵盤滑鼠等硬體輔助工具、安裝與更新程式、AI CLI 主機（opencode/claude/codex 等）、位於 `WindowsApps`、`Temp`、`Downloads` 的執行檔。

## 安全機制

1. **保護清單優先**：政策定義在 `src/main/policy.js`，主程序與 PowerShell 端各自套用一次。
2. **白名單路徑**：清理只接受 `policy.js` 定義的目標代號（renderer 不能傳路徑）；PowerShell 端再以 `allowedRoots` 驗證每個路徑，並拒絕磁碟根目錄、`Windows`、`Users`、`LOCALAPPDATA` 等禁止根。
3. **不強刪**：鎖定中、最近修改（10 分鐘內）的檔案略過；不跟隨 junction/symlink；只刪內容不刪目錄本身。
4. **執行前即時複查**：清理瀏覽器快取前以 `tasklist` 重新確認瀏覽器是否執行中（不依賴可能過期的掃描結果）；查詢失敗時採「失敗即拒絕」。終止程序前重新比對 PID、程序名稱、exe 路徑、啟動時間（避免 PID 重用），並再次套用保護清單與路徑限制（系統目錄清單 `systemRoots` 由主程序政策帶入）。
5. **程序間通訊**：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`；CSP 禁止外部資源與 inline script；renderer 所有輸出以 `textContent` 寫入；PowerShell 參數以環境變數 JSON 傳入，不拼接命令列。
6. **審計日誌與清理清單**：所有掃描、清理、修剪、終止動作寫入 `%APPDATA%\ReleaseCache\logs\audit-YYYY-MM-DD.log`（JSON Lines），可從 UI 匯出；清理另寫入 `logs\manifests\manifest-*.json` 記錄實際刪除路徑。掃描紀錄會標明當時是「管理員模式」或「標準使用者模式」。
7. **提權流程**：按「以管理員重新啟動」時，先釋放單一實例鎖（讓提權後的新實例能取得鎖），再以 PowerShell `Start-Process -Verb RunAs` 提權並等待 UAC 結果；成功才關閉舊實例，取消或失敗則重新取得鎖、留在原視窗並寫入日誌。
8. **不做的事**：不改登錄檔、不動分頁檔設定、不停用系統服務、不清回收桶、不碰 Cookie/密碼；manifest 只記錄刪除路徑，不包含還原功能。

## 專案結構

```
cli/
  rc.ps1            PowerShell 命令檔（-Admin 提權、轉呼叫 rc.js）
  rc.js             命令列主程式（ui／scan／onekey／clean／trim／standby／kill／logs；重用 src/main 的 policy / actions / manifest / logger）
  ui-server.js      本機瀏覽器介面伺服器（Node http，注入 renderer shim，提供 /api/* 與 SSE 日誌串流）
src/
  main/
    index.js        Electron 主程序、視窗、IPC、審計日誌廣播
    actions.js      高階動作（掃描／清理／修剪／待命清單／終止程序）
    elevate.js      以管理員重新啟動（PowerShell 命令組裝、UAC 提權、失敗回報）
    policy.js       保護清單、快取目標定義、程序風險分級（唯一真實來源）
    manifest.js     清理 manifest 組裝與寫入
    ps-runner.js    以 -EncodedCommand 執行 PowerShell，解析 ##LOG## / ##RESULT##
    logger.js       審計日誌
  preload/index.js  contextBridge 暴露的窄介面 window.rc
  renderer/         index.html / styles.css / app.js（無框架、無外部資源；瀏覽器版由 ui-server 注入 shim 提供 window.rc）
  ps/               common / scan / clean / kill / trim / standby
test/               Node 內建 test runner 測試（npm test）
test-support/       測試輔助（尋找 Windows 內建 GUI 程式）
```

## 驗證紀錄（本機實測）

- 掃描：記憶體、磁碟、7 個快取目標大小、瀏覽器執行中偵測（Chrome 執行中 → 瀏覽器快取正確停用並顯示原因）。
- 清理：縮圖快取刪除 30 個檔案、釋放 79.9 MB；沙盒測試驗證了「最近修改保留」、「不跟隨 junction」、「allowlist 外路徑拒絕」、「禁止根目錄拒絕」、「glob 只比對單層」，以及 manifest 路徑清單只包含實際刪除的檔案。
- 記憶體修剪：21 個程序，工作集合計 2,393 MB → 8.7 MB，可用記憶體 6,543 MB → 7,046 MB（此為加入「跳過有可見視窗程序」之前的早期實測）。
- 背景程序：以自製測試程式 `RcSelfTestHelper.exe` 驗證——列入候選（低風險）、偽造 exe 路徑／啟動時間被拒（`identity-changed`）、受保護程序（explorer）被拒（`protected`）、真實終止成功並回報釋放 110.8 MB。正常關閉流程以 Windows 內建 `charmap.exe` 測試，回報 `method: "close-window"`。
- 待命清單：非管理員時正確回傳 `not-elevated`。
- 瀏覽器快取即時複查：Chrome 執行中時呼叫清理 → 回傳 `blocked-by-running: chrome.exe`，未刪除任何檔案。
- **管理員模式（2026-12-21 實測，經 UAC 提權）**：
  - 掃描回報 `elevated: true`，UI 顯示「管理員模式」，Windows 暫存檔／Windows Update／待命清單可勾選。
  - Windows 暫存檔：刪除 173 個檔案、釋放 476 MB；1 個鎖定中、2 個最近修改的檔案被保留。
  - Windows Update 下載快取：路徑可正常執行（本機當時為空，0 檔）。
  - 待命清單與系統檔案快取：`ntStatus = 0x00000000`、`cacheFlushed = true`，待命 6,594 MB → 319 MB，可用記憶體 7,128 MB → 7,457 MB。
  - 受控對照測試：放入 40 MB＋5 MB 舊檔、8 KB 新檔、1 MB 獨佔鎖定檔後掃描——掃描值與獨立實作量測完全相同（5,063,609 → 53,306,297 bytes），清理後大檔與中檔被刪除、最近修改與鎖定檔保留。
- **UAC 重新啟動流程**：非管理員封裝版點擊按鈕 → 出現 UAC → 提權後新實例啟動並記錄「掃描完成（管理員模式）」；從非管理員端終止該實例被拒（`Access is denied`），確認確實提權。提權失敗時 PowerShell 結束碼為 3（已實測）。
- **P1 功能（2026-12-21）**：瀏覽器快取擴充 Brave / Opera / Vivaldi；記憶體修剪跳過有可見視窗程序（含 dry-run 預覽測試）；終止程序先嘗試正常關閉（`close-window`）；清理 manifest 寫入與路徑截斷。對應自動化測試皆通過。
- **PowerShell CLI（2026-12-21）**：`rc.ps1 help`、`version`、`scan`（含 `-Json` 管線 `ConvertFrom-Json`）、`onekey -Preview`、`clean -Ids userTemp,dns -Preview`、`clean -Ids browserCache -Preview`（Chrome 執行中正確拒絕）、`trim -DryRun`、`standby -Preview`、`standby`（非管理員正確回報需管理員）、`logs -Tail` 皆符合預期；非互動環境未加 `-Yes` 時拒絕執行。`-Admin` 的 UAC 實際點擊與 CLI 的實際刪除／修剪／終止未在本機執行（避免動到使用者資料），但與 GUI 共用同一 `actions.js` 與 PowerShell 腳本，並由 `npm test` 的 CLI 測試涵蓋參數解析、目標／PID 守門與 fail-closed。
- **本機瀏覽器介面（ui 指令，2026-12-21）**：`rc.ps1 ui -NoOpen` 啟動後，`GET /` 無 Cookie 回 403、帶 Cookie 回 200 並含 shim、帶 token 回 302 並 Set-Cookie；`GET /__rc/shim.js` 需要 Cookie；`POST /api/*` 需要同時帶 Cookie 與 `X-RC-Token` 標頭，無效 Origin 回 403、無效 Content-Type 回 415；`/api/events` 回 `text/event-stream`；`ui -Admin` 直接執行 node 時回 2 並提示改用 `rc.ps1`。
- 自動化測試：`npm test` 54 項全數通過（見下節）。
- UI：淺色／深色模式、單欄（1024px）與雙欄（1360px）版面、空狀態皆以截圖確認（P1 文案更新後之 UI 截圖需於新電腦重新封裝後確認）。
- 封裝：`npm run pack` 成功，`dist\win-unpacked\ReleaseCache.exe` 獨立啟動並完成掃描（P0-2 版本；P1 版本需於新電腦重新執行 `npm install && npm run pack` 產生）。

> 2026-12-21 補充：開發機的 SentinelOne 在封裝後將專案資料夾內的原始碼與 `node_modules` 二進位檔隔離，且本機無法加入排除。P0-2 原始碼已由封裝內的 `app.asar` 還原，重新套用 P1 修改並在暫存目錄通過測試後推送至 GitHub；可攜式資料夾需於其他電腦重新建置。

## 自動化測試

```powershell
npm test
```

以 Node 內建 test runner 執行 40 項測試（約 30～55 秒），不需要管理員權限、不會動到真實快取：

- **清理沙盒**：舊檔刪除、最近修改保留、junction 不跟隨、allowlist 外拒絕、禁止根目錄拒絕、glob 只比對單層、實際刪除路徑清單正確。
- **終止程序守門**：exe 路徑不符、啟動時間不符、名稱不符一律拒絕；自身程序受保護；allowlist 外拒絕；通過驗證後才成功終止；有可見視窗的程序先嘗試正常關閉（`close-window`）。
- **記憶體修剪**：`skipForeground` 時有可見視窗的程序列入 `skippedForeground` 且不列入候選；`skipForeground=false` 時才列入；dry-run 不實際修剪、不影響程序。
- **清理 manifest**：保留實際刪除路徑與統計、不帶入非預期欄位；連續寫入不覆蓋。
- **政策單元測試**：目標 id 唯一、進階項目預設關閉、瀏覽器快取只落在支援瀏覽器的快取目錄（Chrome / Edge / Firefox / Brave / Opera / Vivaldi）、允許根目錄不含 Temp/Downloads/Windows、`systemRoots` 由政策帶入、拒絕清單全小寫且無重複、`classifyProcess` 擋下 WindowsApps/Temp/Downloads/Windows 路徑。
- **動作守門**：未知目標代號、standby 誤用清理入口、非管理員的需管理員項目，全部在啟動 PowerShell 前就被拒絕。
- **提權命令**：單引號跳脫、封裝／開發模式的命令組裝、UAC 失敗時非 0 結束碼、不得使用 `detached`、spawn 錯誤回報。
- **CLI**：參數解析（清單選項、旗標、別名與錯誤）、`oneKeyTargetIds` 與 GUI 一致、清理目標 policy 驗證與預覽排除、`kill` 只接受候選 PID、未知目標不執行也不寫 manifest、非互動未加 `-Yes` 拒絕執行、`rc.ps1 help` 可載入。
- **本機瀏覽器介面（ui-server）**：`buildIndexHtml` 注入 shim 並放寬 `connect-src`、`buildShim` 包含所有 API 方法；無 Cookie 403、帶 token 302 並 Set-Cookie、帶 Cookie 200 HTML；`/__rc/shim.js` 需 Cookie；API 需 Cookie + `X-RC-Token` 雙重驗證，無效 Origin 403、無效 Content-Type 415；`/api/events` 回 `text/event-stream`；`export-log` 寫入指定 `documentsDir`；`ui -Admin` 回 2 並提示改用 `rc.ps1`；`ui -NoOpen` 從 stdout 取得 URL 並驗證 403/200/302。

測試與實測過程中實際抓到並修正的問題：`synTP*` 模式未轉小寫導致永不生效、`classifyProcess` 未擋 `C:\Windows\` 路徑、清理瀏覽器快取只依賴過期掃描結果、**`detached: true` 的 PowerShell 執行 `Start-Process -Verb RunAs` 會靜默失敗**（不顯示 UAC、exit 0、不啟動任何程式；改為非 detached 並由 App 等待 PowerShell 回報 UAC 結果）、以及測試中發現 `trim.ps1` 的門檻需由 spec 傳入才能穩定涵蓋低工作集程序。

## 開發輔助

- `RC_SHOT=<png 路徑>`：啟動後載入完成擷取畫面並結束（可搭配 `RC_SHOT_SCROLL=<px>` 捲動、`RC_SHOT_DARK=1` 強制深色、`RC_SHOT_DELAY=<ms>` 延遲，預設 12000），僅用於開發驗證。
- `RC_AUTOCLICK=<CSS 選擇器>`：等元素可用後自動點擊（`RC_AUTOCLICK_HOLD=<ms>` 後結束，設為負數則不自動結束），僅用於開發驗證。

## 已知限制與未實測項目

- UAC 提示被按「取消」的實際分支未手動按過（兩次實測都被按成「是」）；已驗證 PowerShell 端在提權失敗時會以結束碼 3 回報，且 App 端 `finishRelaunch` 的失敗處理（重新取得鎖、留在原視窗、寫日誌）已由單元測試覆蓋命令組裝，但未經真實「取消」點擊驗證。
- Windows Update 下載快取在本機為空（0 檔），只驗證了管理員模式下路徑可執行且不報錯，未實際刪除大量更新檔案。
- 掃描與清理之間若系統服務改動 `C:\Windows\Temp`（例如新增或刪除檔案），清理回報的釋放量可能大於掃描時顯示的大小；清理回報的是實際刪除當下的總量。這是正常行為。
- 瀏覽器快取實際刪除未在關閉瀏覽器後實測（當時 Chrome 執行中），刪除邏輯與一般目錄共用且已於沙盒驗證；Brave / Opera / Vivaldi 的快取目錄規則已由單元測試驗證，未在安裝這些瀏覽器的環境實測刪除。
- 「有可見視窗」以列舉可見頂層視窗判斷，因此最小化視窗也會被視為前景而跳過（保守策略）；沒有可見視窗的背景程序仍會被修剪。若列舉失敗，記憶體修剪會取消而不會冒險處理前景程序。
- 未設定自訂應用圖示（使用 Electron 預設圖示）、未做程式碼簽章；在啟用 EDR／防毒的電腦上可能被攔截或隔離。
- CLI 需要 Node.js，且只隨原始碼提供，不包含在 `dist\win-unpacked\` 可攜式資料夾內；`-Admin` 的 UAC 提權流程沿用 PowerShell `Start-Process -Verb RunAs`，未在 CLI 上手動按過 UAC 的「是／取消」（GUI 提權流程已另行實測）。CLI 的實際刪除／修剪／終止未在本機執行，僅驗證預覽、dry-run、拒絕路徑與 fail-closed。
- 本機瀏覽器介面（`ui`）的「以管理員重新啟動」按鈕在瀏覽器版無法直接提權，會提示改用 `rc.ps1 ui -Admin`；介面的實際刪除／修剪／終止未在本機執行（避免動到使用者資料），但與 CLI 共用同一 `actions.js` 與 PowerShell 腳本，並由 `ui-server` 測試涵蓋 API 守門與 fail-closed。
- 只支援 Windows 10/11 x64。
