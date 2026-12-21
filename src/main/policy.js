'use strict';

const path = require('node:path');
const fs = require('node:fs');

/* ------------------------------------------------------------------ *
 * 程序保護政策（唯一真實來源，主程序與 PowerShell 兩邊都會套用）
 * ------------------------------------------------------------------ */

// 系統核心、安全軟體、同步/備份、瀏覽器與 WebView、通訊軟體、開發執行環境、
// 硬體/輸入輔助工具、安裝與更新程式 —— 一律不列入可關閉候選。
const DENY_NAMES = [
  // Windows 核心與殼層
  'system', 'system idle process', 'registry', 'memory compression', 'secure system', 'smss', 'csrss',
  'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'svchost', 'spoolsv', 'dwm', 'explorer',
  'fontdrvhost', 'sihost', 'taskhostw', 'runtimebroker', 'searchhost', 'startmenuexperiencehost',
  'shellexperiencehost', 'dllhost', 'audiodg', 'wudfhost', 'wmiprvse', 'msdtc', 'searchindexer',
  'searchprotocolhost', 'searchfilterhost', 'smartscreen', 'sgrmbroker', 'tiworker', 'trustedinstaller',
  'mousocoreworker', 'usocoreworker', 'wuauclt', 'compattelrunner', 'wsappx', 'appxdeploymentclient',
  'backgroundtaskhost', 'sppsvc', 'lockapp', 'logonui', 'userinit', 'dashost', 'wsauth', 'wsmprovhost',
  'unsecapp', 'wbemcons', 'taskhost', 'comsurrogate', 'rundll32', 'regsvr32', 'mshta', 'wscript',
  'cscript', 'textinputhost', 'applicationframehost', 'systemsettings', 'searchapp', 'searchui',
  'yourphone', 'phoneexperiencehost', 'widgets', 'widgetservice', 'copilot', 'mscopilot', 'gamebar',
  'gamebarftserver', 'xboxgamebarwidgets', 'xboxpcapp', 'gamingapp', 'gamingservices', 'gamingservicesnet',
  'taskmgr', 'regedit', 'mmc', 'procexp', 'procexp64', 'processhacker', 'systeminformer', 'windbg',
  'x32dbg', 'x64dbg', 'ollydbg', 'cheatengine', 'cmd', 'conhost', 'openconsole', 'windowsterminal',
  'wt', 'powershell', 'pwsh', 'powershell_ise',

  // 安全軟體
  'msmpeng', 'nissrv', 'securityhealthservice', 'securityhealthsystray', 'mpdefendercoreservice',
  'mssense', 'senseir', 'sensecncproxy', 'avastui', 'avastsvc', 'avastbrowsercleanup', 'avastfirewall',
  'avgui', 'avgsvcx', 'avgtray', 'avp', 'avpui', 'kavfs', 'kavfsslp', 'klnagent', 'ekrn', 'egui',
  'eramain', 'bdagent', 'bdredline', 'bdservicehost', 'sophosui', 'sophossps', 'savservice',
  'sentinelagent', 'sentinelone', 'csfalconservice', 'csfalconcontainer', 'csfalsvc', 'cb', 'cbdaemon',
  'repmgr', 'mfeann', 'mfemms', 'mcafee', 'mcshield', 'navapsvc', 'ccsvchst', '360tray', '360sd',
  '360rp', '360safe', 'zhudongfangyu', '360bdoctor', 'hipstray', 'hipsdaemon', 'hipsmain', 'sysdiag',
  'wsc_proxy', 'qqpctray', 'qqpcrtp', 'qqpcrealtimesv', 'kxetray', 'ksafe', 'kxe', 'kingsoft',
  'hrsword', 'wsctrl', 'wsctrlsvc', 'usysdiag', 'asc', 'asctray', 'ashaiservice',

  // 同步與備份
  'onedrive', 'dropbox', 'googledrivefs', 'box', 'boxsync', 'megasync', 'nextcloud', 'icloudservices',
  'icloud', 'seafile', 'seafileclient', 'syncthing', 'acronis', 'trueimage', 'veeam', 'veeamservice',
  'veeam.endpoint', 'macrium', 'reflectbin', 'reflectservice', 'aomei', 'backupper', 'easeus',
  'todo backup', 'duplicati', 'resilio', 'btsync', 'pcloud', 'tresorit', 'spideroak', 'backblaze',
  'idrive', 'synologydrive', 'synologydriveclient', 'qsync', 'backup', 'backupagent',

  // 瀏覽器與 WebView
  'chrome', 'msedge', 'firefox', 'opera', 'brave', 'vivaldi', 'iexplore', 'msedgewebview2',
  'webviewhost', 'chromium', 'tor', 'waterfox', 'librewolf', 'arc', 'zen', 'floorp', '360se',
  '360chrome', 'qqbrowser', 'sogouexplorer', 'twinkstar', 'centbrowser', 'yandex', 'chromedriver',
  'firefox default browser agent', 'mozillamaintenanceservice',

  // 通訊軟體（關閉可能遺失未傳送訊息或通知）
  'discord', 'discordptb', 'discordcanary', 'slack', 'teams', 'ms-teams', 'teamspeak', 'telegram',
  'whatsapp', 'signal', 'skype', 'zoom', 'webexmta', 'wechat', 'weixin', 'qq', 'tim', 'line', 'viber',
  'element', 'mattermost', 'dingtalk', 'feishu', 'lark',

  // 開發、執行環境與伺服器
  'code', 'code - insiders', 'cursor', 'windsurf', 'devenv', 'idea64', 'pycharm64', 'webstorm64',
  'goland64', 'rider64', 'clion64', 'studio64', 'eclipse', 'java', 'javaw', 'python', 'pythonw',
  'python3', 'node', 'npm', 'dotnet', 'wsl', 'wslservice', 'vmmem', 'vmmemwsl', 'docker', 'dockerd',
  'com.docker.backend', 'com.docker.proxy', 'postgres', 'mysqld', 'mongod', 'redis-server', 'nginx',
  'httpd', 'sqlservr', 'jupyter', 'git', 'bash', 'ssh', 'sshd', 'putty', 'xshell', 'mobaxterm',
  'tabby', 'hyper',

  // 硬體、輸入與驅動輔助工具
  'igfxem', 'igfxpers', 'igfxtray', 'hkcmd', 'nvcontainer', 'nvdisplay.container', 'nvsphelper64',
  'nvidia web helper', 'rtkauduservice', 'rtkauduservice64', 'ravcpl64', 'ravbg64', 'etdctrl',
  'syntpenh', 'syntpenhservice', 'tpnumlock', 'apoint', 'hidfind', 'dellpops', 'bttray', 'btballoon',
  'btserver', 'lghub', 'lghub_agent', 'lghub_updater', 'logioptionsplus', 'logioptionsplus_agent',
  'logioverlay', 'setpoint', 'icue', 'corsair', 'corsairservice', 'razercentral', 'razersynapse',
  'rzrcentral', 'armourycrate', 'armourycrateservice', 'lightingservice', 'aura', 'msiafterburner',
  'msi afterburner', 'rtss', 'fancontrol', 'openhardwaremonitor', 'librehardwaremonitor', 'hwinfo',
  'hwinfo64', 'aida64', 'coretemp', 'throttlestop', 'nvidiaapp', 'nvapp', 'amdrsserv', 'amdsoftware',
  'radeonsoftware', 'presentmon', 'evga precision', 'msi center', 'msicenter', 'asus', 'armoury',
  'lenovo vantage', 'lenovovantage', 'hp support assistant', 'hpsupportassistant', 'supportassist',
  'dellsupportassist', 'realtek', 'killernetwork', 'intel driver', 'driversupport', 'dtsapo4service',

  // 安裝與更新程式
  'msiexec', 'setup', 'install', 'installer', 'update', 'updater', 'softwareupdate', 'autoupdate',
  'googleupdate', 'googleupdater', 'jusched', 'adobeupdater', 'adobeupdaterservice', 'ccxprocess',
  'adobeipcbroker', 'creative cloud', 'creativecloud', 'armsvc', 'adobereader_svc', 'msedgeupdate',
  'microsoftedgeupdate', 'edgeupdate', 'microsoftedgeupdatem', 'usoclient', 'microsoft update',
];

// 名稱模式（小寫，PowerShell -like 語法）
const DENY_PATTERNS = [
  'msedge*', 'chrome*', 'firefox*', '*defender*', '*security*', 'avast*', 'avg*', 'norton*', 'mcafee*',
  'kaspersky*', 'eset*', 'sophos*', 'bitdefender*', 'trendmicro*', 'crowdstrike*', 'sentinel*',
  'carbonblack*', '*update*', '*updater*', 'setup*', '*install*', '*installer*', '*uninstall*',
  'mozilla*', '*maintenance*', 'adobe*', '*telemetry*', 'onedrive*', 'dropbox*', 'googledrive*',
  '*sync*', 'lghub*', 'logi*', 'razer*', 'corsair*', 'icue*', 'nvidia*', 'nvcontainer*', 'nvdisplay*',
  'amd*', 'igfx*', 'intel*', 'realtek*', 'rtk*', 'asus*', 'armoury*', 'msi*', 'lenovo*', 'hp*',
  'dell*', 'synaptics*', 'etd*', 'syntp*', 'wacom*', 'logitech*', 'steelseries*', 'hyperx*',
  'xbox*', 'gamebar*', 'gamingservices*', 'widgets*', 'search*', 'shell*', 'startmenu*',
  'code*', 'cursor*', 'devenv*', 'idea*', 'pycharm*', 'webstorm*', 'goland*', 'rider*', 'clion*',
  'docker*', 'vmmem*', 'wsl*', 'vmware*', 'vbox*', 'virtualbox*', 'qemu*', 'hyper-v*',
  'python*', 'node*', 'java*', 'dotnet*', 'powershell*', 'pwsh*', 'cmd*', 'conhost*', 'wt*',
  'teamviewer*', 'anydesk*', 'rustdesk*', 'vnc*', 'parsec*', 'sunshine*', 'moonlight*',
  'everything*', 'listary*', 'powertoys*', 'autohotkey*', 'ahk*', 'sharex*', 'greenshot*',
  'keyboard*', 'mouse*', 'touchpad*', 'trackpad*', 'audio*', 'sound*', 'bluetooth*', 'bt*',
  'wifi*', 'wireless*', 'network*', 'vpn*', 'openvpn*', 'wireguard*', 'tailscale*', 'zerotier*',
  'proxy*', 'clash*', 'v2ray*', 'xray*', 'sing-box*', 'shadowsocks*', 'warp*', 'cloudflare*',
  'wps*', 'office*', 'winword*', 'excel*', 'powerpnt*', 'outlook*', 'onenote*', 'msaccess*',
  'opencode*', 'claude*', 'codex*', 'gemini*', 'aider*', 'ollama*', 'lmstudio*', 'lm studio*',
  'acrobat*', 'acrord32*', 'foxit*', 'sumatrapdf*', 'wpscloud*', 'kingsoft*',
  'cert*', 'smartcard*', 'credential*', 'vault*', 'backup*', 'restore*', 'recovery*',
  'driver*', 'chipset*', 'bios*', 'firmware*', 'uefi*', 'boot*',
  'print*', 'spool*', 'scan*', 'fax*', 'camera*', 'webcam*',
];

// 允許成為候選的執行檔根目錄（只接受「使用者安裝的應用程式」）
function getAllowedProcessRoots() {
  const candidates = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramW6432,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : null,
    process.env.APPDATA || null,
  ].filter(Boolean);

  const seen = new Set();
  const roots = [];
  for (const c of candidates) {
    let resolved;
    try { resolved = path.resolve(c); } catch { continue; }
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try { if (fs.existsSync(resolved)) roots.push(resolved); } catch { /* ignore */ }
  }
  return roots;
}

// 執行檔路徑不可位於這些位置（即使落在允許根目錄下）
const DENY_PATH_FRAGMENTS = [
  '\\windows\\',
  '\\windowsapps\\',
  '\\windows defender\\',
  '\\windows mail\\',
  '\\temp\\',
  '\\inetcache\\',
  '\\downloads\\',
];

function buildProcessPolicy(selfPid, selfNames = []) {
  const systemRoots = [];
  for (const r of [process.env.SystemRoot, process.env.windir]) {
    if (r && !systemRoots.some((x) => x.toLowerCase() === r.toLowerCase())) systemRoots.push(r);
  }
  return {
    denyNames: DENY_NAMES,
    denyPatterns: DENY_PATTERNS,
    denyPathFragments: DENY_PATH_FRAGMENTS,
    allowedRoots: getAllowedProcessRoots(),
    systemRoots,
    selfPid,
    selfNames,
    minWsMB: 30,
  };
}

// 程序風險分級（僅影響 UI 提示，不影響保護清單）
const LOW_RISK_PATTERN = /(updat|helper|telemetry|crash|report|support|assistant|tray|widget|gadget|notif|systray|background|monitor|daemon|agent|launcher|bootstrap|service|host|center|hub|companion|experience|trayicon|trayicon)/i;

const MEDIUM_NOTES = [
  { re: /(steam|epic|battle\.?net|riot|origin|ea(app|desktop|launcher)|ubisoft|uplay|gog|wegame|rockstar|roblox|galaxy|itch)/i, note: '遊戲平台或啟動器；關閉後會停止下載與更新，已安裝的遊戲不受影響' },
  { re: /(spotify|itunes|music|cloudmusic|qqmusic|foobar|aimp|musicbee|tidal|deezer|soundcloud)/i, note: '媒體播放器；關閉後播放中的音樂會停止' },
  { re: /(everything|listary|anytxt|agent|recoll)/i, note: '桌面搜尋或索引工具；關閉後搜尋功能會暫停' },
  { re: /(powertoys|autohotkey|ahk|sharex|greenshot|ditto|quicklook|flow\.launcher|wox|utools|rubick)/i, note: '效率工具；關閉後快捷鍵與常駐功能會停止' },
  { re: /(wallpaper|translucent|lively|rainmeter|nexus|dock|startallback|start11|explorerpatcher)/i, note: '桌面外觀工具；關閉後桌面效果會還原' },
  { re: /(teamviewer|anydesk|rustdesk|todesk|sunlogin|向日葵|vnc|parsec|moonlight)/i, note: '遠端控制工具；關閉後將無法從遠端連線到此電腦' },
  { re: /(backup|acronis|veeam|macrium|aomei|easeus|syncthing|resilio|pcloud|tresorit)/i, note: '備份或同步工具；關閉可能中斷備份或同步工作' },
];

function classifyProcess(name, exe) {
  const lower = String(name || '').toLowerCase();
  const exeLower = String(exe || '').toLowerCase();
  const base = path.basename(exeLower);

  // 不在允許根目錄或路徑含禁用片段 → 直接不列入
  for (const frag of DENY_PATH_FRAGMENTS) {
    if (exeLower.includes(frag)) return null;
  }

  // 先比對「已知的中風險類別」，再套用低風險樣式（避免 PowerToys 等工具被誤判為低風險）
  for (const rule of MEDIUM_NOTES) {
    if (rule.re.test(lower) || rule.re.test(base)) {
      return { risk: 'medium', note: rule.note };
    }
  }
  if (LOW_RISK_PATTERN.test(lower)) {
    return {
      risk: 'low',
      note: '背景輔助程式（更新、回報或常駐工具）；通常可安全關閉，需要時可重新啟動',
    };
  }
  return {
    risk: 'medium',
    note: '使用者安裝的背景程式；可能持有未儲存資料或提供常駐功能，關閉前請確認',
  };
}

/* ------------------------------------------------------------------ *
 * 快取 / 磁碟清理目標定義
 * ------------------------------------------------------------------ */

function listExistingDirs(parent, filterFn) {
  const out = [];
  try {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (filterFn && !filterFn(entry.name)) continue;
      out.push(path.join(parent, entry.name));
    }
  } catch { /* 目錄不存在或無權限 */ }
  return out;
}

function collectChromiumCacheDirsInProfile(profileDir) {
  const dirs = [];
  for (const rel of [
    ['Cache', 'Cache_Data'],
    ['Cache'],
    ['Code Cache'],
    ['GPUCache'],
  ]) {
    const dir = path.join(profileDir, ...rel);
    try { if (fs.statSync(dir).isDirectory()) dirs.push(dir); } catch { /* ignore */ }
  }
  return dirs;
}

function collectChromiumCacheDirs(userDataDir) {
  const dirs = [];
  const profiles = listExistingDirs(userDataDir, (n) => /^(Default|Profile \d+|Guest Profile|System Profile)$/i.test(n));
  for (const profile of profiles) {
    dirs.push(...collectChromiumCacheDirsInProfile(profile));
  }
  return dirs;
}

function collectFirefoxCacheDirs(profilesRoot) {
  const dirs = [];
  for (const profile of listExistingDirs(profilesRoot)) {
    const dir = path.join(profile, 'cache2');
    try { if (fs.statSync(dir).isDirectory()) dirs.push(dir); } catch { /* ignore */ }
  }
  return dirs;
}

const BROWSER_PROCESSES = ['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe'];

function buildCacheTargets() {
  const local = process.env.LOCALAPPDATA || '';
  const winDir = process.env.SystemRoot || 'C:\\Windows';
  const tempDir = process.env.TEMP || (local ? path.join(local, 'Temp') : '');

  const targets = [];

  targets.push({
    id: 'userTemp',
    label: '使用者暫存檔',
    description: '清除 %TEMP% 內可刪除的暫存檔；最近 10 分鐘修改的檔案與鎖定中的檔案會自動保留。',
    risk: 'safe',
    requiresAdmin: false,
    defaultOn: true,
    kind: 'dir',
    paths: tempDir ? [tempDir] : [],
    skipRecentMinutes: 10,
    note: '安全：只刪除可重建的暫存檔，不影響已安裝的程式與文件。',
  });

  targets.push({
    id: 'dns',
    label: 'DNS 解析快取',
    description: '清空系統 DNS 解析快取（ipconfig /flushdns 等效）。',
    risk: 'safe',
    requiresAdmin: false,
    defaultOn: true,
    kind: 'dnscache',
    paths: [],
    note: '安全：不刪除任何檔案，只清空記憶體中的名稱解析結果。',
  });

  const explorerDir = local ? path.join(local, 'Microsoft', 'Windows', 'Explorer') : '';
  targets.push({
    id: 'thumbnails',
    label: '縮圖與圖示快取',
    description: '刪除 Windows 縮圖 (thumbcache_*.db) 與圖示 (iconcache_*.db) 快取檔案；被 explorer 鎖定的檔案會自動略過。',
    risk: 'safe',
    requiresAdmin: false,
    defaultOn: true,
    kind: 'glob',
    paths: explorerDir ? [path.join(explorerDir, 'thumbcache_*.db'), path.join(explorerDir, 'iconcache_*.db')] : [],
    note: '安全：Windows 會自動重建，第一次開啟資料夾時縮圖載入可能稍慢。',
  });

  targets.push({
    id: 'winTemp',
    label: 'Windows 暫存檔',
    description: '清除 C:\\Windows\\Temp 內可刪除的暫存檔；被系統服務鎖定的檔案會自動略過。',
    risk: 'caution',
    requiresAdmin: true,
    defaultOn: true,
    kind: 'dir',
    paths: [path.join(winDir, 'Temp')],
    skipRecentMinutes: 10,
    note: '需管理員權限；不影響系統檔案，鎖定中的檔案不會被強制刪除。',
  });

  const browserPaths = [];
  const appData = process.env.APPDATA || '';
  if (local) {
    for (const userData of [
      path.join(local, 'Google', 'Chrome', 'User Data'),
      path.join(local, 'Microsoft', 'Edge', 'User Data'),
      path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
      path.join(local, 'Vivaldi', 'User Data'),
    ]) {
      browserPaths.push(...collectChromiumCacheDirs(userData));
    }
    browserPaths.push(...collectFirefoxCacheDirs(path.join(local, 'Mozilla', 'Firefox', 'Profiles')));
  }
  if (appData) {
    // Opera 的設定檔（含 Cache / Code Cache / GPUCache）位於 %APPDATA%\Opera Software\<版本>
    for (const profileName of ['Opera Stable', 'Opera GX Stable']) {
      browserPaths.push(...collectChromiumCacheDirsInProfile(path.join(appData, 'Opera Software', profileName)));
    }
  }
  targets.push({
    id: 'browserCache',
    label: '瀏覽器快取（Chrome / Edge / Firefox / Brave / Opera / Vivaldi）',
    description: '只刪除快取目錄（Cache、Code Cache、GPUCache、cache2）；不碰 Cookie、密碼、書籤與登入狀態。瀏覽器執行中時不可清理。',
    risk: 'caution',
    requiresAdmin: false,
    defaultOn: false,
    kind: 'dir',
    paths: browserPaths,
    skipRecentMinutes: 5,
    blockedByProcesses: BROWSER_PROCESSES,
    note: '注意：需先完全關閉對應的瀏覽器；清理後請重新開啟瀏覽器，首次載入網站會重新下載資源，速度稍慢。',
  });

  targets.push({
    id: 'windowsUpdate',
    label: 'Windows Update 下載快取',
    description: '清除 C:\\Windows\\SoftwareDistribution\\Download 內已下載的更新檔案，可能釋放數 GB。',
    risk: 'advanced',
    requiresAdmin: true,
    defaultOn: false,
    kind: 'dir',
    paths: [path.join(winDir, 'SoftwareDistribution', 'Download')],
    skipRecentMinutes: 0,
    note: '進階：會讓下一次 Windows Update 重新下載更新；不建議在更新進行中或等待重開機時使用。',
  });

  targets.push({
    id: 'standby',
    label: '待命清單與系統檔案快取',
    description: '清空 Windows 待命清單 (Standby List) 與系統檔案快取，需要管理員權限。',
    risk: 'advanced',
    requiresAdmin: true,
    defaultOn: false,
    kind: 'standby',
    paths: [],
    note: '進階：待命清單是有用的磁碟快取，清空後可用記憶體數字會上升，但接下來開啟程式與檔案可能變慢。',
  });

  return targets;
}

module.exports = {
  DENY_NAMES,
  DENY_PATTERNS,
  DENY_PATH_FRAGMENTS,
  BROWSER_PROCESSES,
  buildProcessPolicy,
  classifyProcess,
  buildCacheTargets,
  collectChromiumCacheDirs,
  collectChromiumCacheDirsInProfile,
};
