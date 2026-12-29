const { app, BrowserWindow, Menu, shell, dialog, ipcMain } = require('electron');
const { spawn, execFile, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const startup = require('./startup');
const sysinfo = require('./sysinfo');
const diskclean = require('./diskclean');
const tuneup = require('./tuneup');
const gameboost = require('./gameboost');
const updater = require('./updater');
const cloudBridgeModule = require('./cloud');
const { PS_EXE, windowsMajor } = require('./wincompat');
const platform = require('./platform');
const IS_WIN = platform.IS_WIN;

/* 非 Windows 平台：Windows 专属 IPC 一律返回统一的不支持结果，避免调用仅 Windows 存在的命令 */
(function guardWindowsOnlyIpc() {
  if (IS_WIN) return;
  const WIN_ONLY_CHANNELS = new Set([
    'app:uninstall', 'app:oneclick-uninstall', 'app:relaunch-admin',
    'startup:scan', 'startup:toggle', 'startup:open-folder',
    'disk:scan', 'disk:clean', 'disk:list-drives', 'disk:drive-scan', 'disk:drive-apps',
    'disk:drive-uninstall', 'disk:drive-junk', 'disk:drive-clean', 'disk:drive-leftover-check',
    'disk:drive-leftover-remove', 'disk:recycle-scan', 'disk:recycle-clean',
    'tuneup:scan', 'tuneup:apply', 'tuneup:restore',
    'game:scan', 'game:profile', 'game:save-profile', 'game:export-plan', 'game:open-exe',
    'game:saves', 'game:clean-save', 'game:cleanable-saves'
  ]);
  const originalHandle = ipcMain.handle.bind(ipcMain);
  const denied = async () => platform.unsupported('该功能');
  ipcMain.handle = function (channel, listener) {
    if (WIN_ONLY_CHANNELS.has(channel)) return originalHandle(channel, denied);
    return originalHandle(channel, listener);
  };
})();

const APP_NAME = 'RealSys';
const LEGACY_USER_DIRS = ['RealSys Command Center', 'realsys-command-center'];
/* 从旧版（RealSys Command Center）升级到 RealSys 时，自动沿用旧的主题、窗口位置与配置 */
function migrateLegacyUserData() {
  try {
    const cur = app.getPath('userData');
    if (fs.existsSync(path.join(cur, 'theme.txt')) || fs.existsSync(path.join(cur, 'window-state.json'))) return;
    const appData = app.getPath('appData');
    for (const old of LEGACY_USER_DIRS) {
      const src = path.join(appData, old);
      if (src === cur || !fs.existsSync(src)) continue;
      fs.cpSync(src, cur, { recursive: true, force: false, errorOnExist: false });
      break;
    }
  } catch { /* 迁移失败不影响启动 */ }
}
migrateLegacyUserData();

/* ---------- 显卡加速回退 ----------
   某些环境（远程会话、受限桌面、驱动异常）里 GPU 进程会被系统掐掉，
   日志表现为 GPU process exited unexpectedly: exit_code=5，紧接着
   GPU process isn't usable，窗口一闪就退出。
   这里用「上次启动有没有走到窗口显示」来判定：走到过就继续用硬件加速，
   没走到就落盘一个标记，本次及以后改用软件渲染，直到在「帮助」里重置。 */
function softwareFlagPath() { return path.join(app.getPath('userData'), 'software-render.txt'); }
function gpuOkPath() { return path.join(app.getPath('userData'), 'gpu-ok.txt'); }
function gpuAttemptPath() { return path.join(app.getPath('userData'), 'gpu-attempt.txt'); }

let softwareRender = false;
(function detectGpuFallback() {
  try {
    if (fs.existsSync(softwareFlagPath())) { softwareRender = true; return; }
    if (fs.existsSync(gpuAttemptPath()) && !fs.existsSync(gpuOkPath())) {
      fs.writeFileSync(softwareFlagPath(), '1', 'utf8');
      softwareRender = true;
      return;
    }
    fs.writeFileSync(gpuAttemptPath(), String(Date.now()), 'utf8');
    try { fs.rmSync(gpuOkPath(), { force: true }); } catch { /* 忽略 */ }
  } catch { /* 目录不可写时保持默认硬件加速 */ }
})();
if (softwareRender) {
  app.disableHardwareAcceleration();
  // 关键：disableHardwareAcceleration 并不会阻止 Chromium 起 GPU 进程，
  // 受限会话里该进程的沙箱创建仍会被拒（exit_code=5）导致整个程序退出。
  // 关掉 GPU 沙箱才能让进程活下来（渲染进程沙箱不受影响）。
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

/* ---------- 主题 ---------- */
let appTheme = 'dark';
function themeFile() { return path.join(app.getPath('userData'), 'theme.txt'); }
function loadTheme() {
  try {
    const t = fs.readFileSync(themeFile(), 'utf8').trim();
    if (t === 'light' || t === 'dark') appTheme = t;
  } catch { /* 默认深色 */ }
}
function registerThemeIpc() {
  ipcMain.on('app:theme', (_e, theme) => {
    if (theme !== 'light' && theme !== 'dark') return;
    appTheme = theme;
    try {
      fs.mkdirSync(path.dirname(themeFile()), { recursive: true });
      fs.writeFileSync(themeFile(), theme, 'utf8');
    } catch { /* 忽略 */ }
  });
}

/* ---------- 窗口状态 ---------- */
let statePath = null;
function getStatePath() {
  if (!statePath) statePath = path.join(app.getPath('userData'), 'window-state.json');
  return statePath;
}
let mainWindow = null;
let cloudBridge = null;
let forceQuit = false;

function loadState() {
  try { return JSON.parse(fs.readFileSync(getStatePath(), 'utf8')); } catch { return {}; }
}
function saveState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const b = mainWindow.getBounds();
    fs.writeFileSync(getStatePath(), JSON.stringify({
      x: b.x, y: b.y, width: b.width, height: b.height,
      maximized: mainWindow.isMaximized()
    }));
  } catch { /* 忽略 */ }
}

/* ---------- 单实例 ---------- */
/* 命令行开关：--uninstall-oneclick 静默一键卸载（不弹窗，供脚本/批量回收机器） */
function isCliUninstall(argv) {
  return (argv || process.argv).some(a => a === '--uninstall-oneclick' || a === '--uninstall=oneclick');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // 程序已经开着时又带了卸载开关：交给这个实例执行（它会先退出再卸）
    if (isCliUninstall(argv)) { doOneClickUninstall(true); return; }
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    // 清掉上一次未完成卸载残留的标记，避免下次「仅卸载程序」被误判为清数据
    try { fs.rmSync(wipeFlagPath(), { force: true }); } catch { /* 忽略 */ }
    // 命令行静默一键卸载（不弹窗，用于脚本或批量回收机器）
    if (isCliUninstall(process.argv)) {
      doOneClickUninstall(true);
      return;
    }
    loadTheme();
    registerThemeIpc();
    createWindow();
    /* 云端账户与历史同步：独立隐藏窗口加载已发布的账户中心页面，登录/查看历史时再弹可见窗口 */
    cloudBridge = cloudBridgeModule.init({
      getMainWindow: () => mainWindow,
      iconPath: path.join(__dirname, 'build', 'icon.png')
    });
    cloudBridge.register();
    buildMenu();
    checkLegacyRuntime();
    /* 在线更新：读取更新源并清理上次遗留的临时包；检查由界面触发，仅提示不自动下载 */
    updater.init({
      isInstalled: () => installInfo().kind === 'installed',
      onProgress: (p) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:progress', p); },
      quit: () => { forceQuit = true; app.quit(); }
    });
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

function createWindow() {
  if (mainWindow) return;
  const s = loadState();
  mainWindow = new BrowserWindow({
    width: Number.isFinite(s.width) ? s.width : 1280,
    height: Number.isFinite(s.height) ? s.height : 820,
    minWidth: 980, minHeight: 620, show: false, frame: false,
    backgroundColor: '#14161a', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false
    }
  });
  if (s.maximized) mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, 'app', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    // 走到这里说明本次启动成功，下次可以继续尝试硬件加速
    try { fs.writeFileSync(gpuOkPath(), '1', 'utf8'); } catch { /* 忽略 */ }
    mainWindow.show();
  });
  mainWindow.on('close', saveState);
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (cloudBridge) { try { cloudBridge.destroy(); } catch { /* 忽略 */ } }
    else if (cloudBridgeModule) { /* 尚未初始化 */ }
  });
  mainWindow.webContents.session.on('will-download', (event, item) => {
    item.setSavePath(path.join(app.getPath('downloads'), item.getFilename() || 'download'));
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

/* ---------- 渲染进程指令 ---------- */
function run(code) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.executeJavaScript(code).catch(() => {});
}
ipcMain.on('win:minimize', () => mainWindow && mainWindow.minimize());
ipcMain.on('win:maximize', () => {
  if (!mainWindow) return;
  mainWindow.isMaximized() ? mainWindow.restore() : mainWindow.maximize();
});
ipcMain.on('win:close', () => mainWindow && mainWindow.close());
ipcMain.on('app:quit', () => { forceQuit = true; app.quit(); });

/* ---------- 内存回收 ----------
   不依赖 --js-flags=--expose-gc：通过 Chromium DevTools 协议直接
   通知渲染进程执行 V8 GC，因此安装版双击启动后也能真正回收。 */
ipcMain.handle('app:reclaim-memory', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: '主窗口不可用' };
  }
  const wc = mainWindow.webContents;
  let attachedByUs = false;
  try {
    // Electron 32 未提供 isDebuggerAttached()，直接 attach 并对“已附加”做兼容。
    try {
      wc.debugger.attach('1.3');
      attachedByUs = true;
    } catch (attachError) {
      const attachMsg = String((attachError && attachError.message) || attachError || '');
      if (!/already attached/i.test(attachMsg)) throw attachError;
    }
    const before = process.memoryUsage().heapUsed;
    await wc.debugger.sendCommand('HeapProfiler.enable');
    await wc.debugger.sendCommand('HeapProfiler.collectGarbage');
    // 给 V8 一点时间完成弱引用清理，再触发一次以回收上一轮释放出的对象。
    await new Promise(resolve => setTimeout(resolve, 120));
    await wc.debugger.sendCommand('HeapProfiler.collectGarbage');
    const after = process.memoryUsage().heapUsed;
    return { ok: true, mainFreed: Math.max(0, before - after) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e || '未知错误') };
  } finally {
    if (attachedByUs) {
      try { wc.debugger.detach(); } catch { /* 忽略 */ }
    }
  }
});

/* ============================================================
   卸载：两种方式
     keep —— 只卸载程序，保留本机历史记录
     wipe —— 连同历史记录一起删除

   安装版：调用 NSIS 卸载程序（静默 /S）。
           wipe 时由本进程先删一遍数据，并写 %TEMP%\realsys-wipe-data.flag，
           卸载器读到标记再补删；不使用 --delete-app-data —— 实测带该参数时
           NSIS 会漏删安装目录里的主 exe 与若干 dll，导致「卸载不干净」。
   便携版：没有卸载器，退出后删除自身 exe 与本机数据。

   关键点：先让本进程退出，再由独立 cmd 进程启动卸载器，
   否则安装目录里的 exe 仍被占用，卸载会失败。
   ============================================================ */

/* 清数据的标记文件：卸载器 build/installer.nsh 读到它才删除用户数据。
   与 --delete-app-data 双保险，避免受 NSIS 参数解析差异影响。 */
function wipeFlagPath() { return path.join(os.tmpdir(), 'realsys-wipe-data.flag'); }

function portableExePath() {  const p = process.env.PORTABLE_EXECUTABLE_FILE;
  try { if (p && fs.existsSync(p)) return p; } catch { /* 忽略 */ }
  return null;
}

function findUninstaller() {
  const dir = path.dirname(app.getPath('exe'));
  const local = [
    'Uninstall RealSys.exe',
    'Uninstall RealSys Command Center.exe',
    'Uninstall RealSys-Command-Center.exe',
    'uninstall.exe',
    'Uninstall.exe'
  ];
  for (const n of local) {
    const p = path.join(dir, n);
    try { if (fs.existsSync(p)) return p; } catch { /* 忽略 */ }
  }

  // 注册表兜底：从「安装的应用」条目里取 UninstallString
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ];
  for (const root of roots) {
    let out = '';
    try {
      out = execFileSync('reg', ['query', root, '/s', '/f', 'RealSys', '/d'],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    } catch { continue; }
    const m = out.match(/UninstallString\s+REG_[A-Z_]+\s+(.+)/i);
    if (!m) continue;
    const cand = m[1].trim().replace(/^"+|"+$/g, '').replace(/^([^"]+\.exe).*$/i, '$1');
    try { if (fs.existsSync(cand)) return cand; } catch { /* 忽略 */ }
  }
  return null;
}

let installCache = null;
function installInfo() {
  if (installCache) return installCache;
  const uninstaller = findUninstaller();
  const portable = portableExePath();
  if (uninstaller) installCache = { kind: 'installed', uninstaller, exe: null };
  else if (portable) installCache = { kind: 'portable', uninstaller: null, exe: portable };
  else installCache = { kind: 'none', uninstaller: null, exe: null };
  return installCache;
}

/* 本程序可能写入数据的目录：userData + Windows 的 Roaming/Local 同名目录 */
function dataDirs() {
  const list = [app.getPath('userData')];
  const names = [
    'RealSys', 'realsys', 'RealSys Command Center', 'realsys-command-center', 'RealSys-Command-Center',
    // 自动更新解包/暂存目录：卸载后同样不该留下
    'realsys-command-center-updater'
  ];
  for (const base of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    if (!base) continue;
    for (const n of names) list.push(path.join(base, n));
  }
  const seen = new Set();
  const out = [];
  for (const p of list) {
    if (typeof p !== 'string') continue;
    if (p.length < 12) continue;                                  // 防御：拒绝过短/宽泛路径
    if (path.parse(p).root === p) continue;                        // 防御：拒绝盘符根目录
    const base = path.basename(p);
    if (base === 'Roaming' || base === 'Local' || base === 'AppData') continue;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/* 运行中被占用的文件删不掉，返回删除失败的目录交给退出后补删 */
function removeDataDirs() {
  const left = [];
  for (const d of dataDirs()) {
    try {
      if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    } catch { left.push(d); }
  }
  return left;
}

/* 本进程退出 3 秒后由独立 cmd 执行；cmd 不继承本进程句柄，删除不会被占用挡住 */
function runAfterExit(cmds) {
  if (!cmds || !cmds.length) return;
  const all = ['ping -n 4 127.0.0.1 >nul'].concat(cmds);
  try {
    spawn('cmd.exe', ['/c', all.join(' & ')], {
      detached: true, stdio: 'ignore', windowsHide: true
    }).unref();
  } catch { /* 忽略 */ }
}

function quitSoon(ms) {
  forceQuit = true;
  setTimeout(() => app.exit(0), ms);
}

async function doUninstall(mode) {
  if (!IS_WIN) {
    dialog.showMessageBox(mainWindow, {
      type: 'info', title: '卸载 ' + APP_NAME,
      message: '请在系统中卸载 ' + APP_NAME,
      detail: '当前为 ' + platform.fullLabel() + ' 版本：\n· Linux：AppImage 直接删除文件即可；deb 包请用系统软件中心或包管理器卸载。\n· macOS：把 RealSys 从「应用程序」拖入废纸篓。\n\n本机数据目录：' + app.getPath('userData'),
      buttons: ['知道了']
    }).catch(() => {});
    return { ok: false, error: '当前平台请在系统中手动卸载' };
  }
  const info = installInfo();

  if (info.kind === 'none') {
    if (mode === 'wipe') {
      const left = removeDataDirs();
      runAfterExit(left.length ? left.map(d => 'rmdir /s /q "' + d + '"') : []);
      dialog.showMessageBox(mainWindow, {
        type: 'info', title: '卸载 ' + APP_NAME,
        message: '未检测到安装记录',
        detail: '当前是开发/解包环境，没有系统卸载信息，已清理本程序写在本机的数据。\n\n如果你用的是安装包安装的版本，请到「设置 → 应用 → 安装的应用」中卸载，或在本程序界面点「卸载程序」。',
        buttons: ['知道了']
      });
      return { ok: true, mode: 'wipe' };
    }
    dialog.showMessageBox(mainWindow, {
      type: 'info', title: '卸载 ' + APP_NAME,
      message: '未检测到安装记录',
      detail: '没有找到系统卸载程序，也没有便携版文件记录。\n如果你是通过安装包安装的，可到「设置 → 应用 → 安装的应用」中卸载。',
      buttons: ['知道了']
    });
    return { ok: false, error: 'not_installed' };
  }

  const preselect = mode === 'keep' ? 1 : (mode === 'wipe' ? 2 : 0);
  const r = dialog.showMessageBoxSync(mainWindow, {
    type: 'warning',
    title: '卸载 ' + APP_NAME,
    message: '请选择卸载方式',
    detail: [
      '仅卸载程序：移除程序文件与快捷方式，保留本机历史记录（服务列表、日志、窗口位置、主题设置）。',
      '',
      '卸载并清除历史记录：把上述本机数据一并删除，卸载后不留任何残留。',
      '',
      '确认后程序会立即退出，卸载在后台完成。此操作不可撤销。'
    ].join('\n'),
    buttons: ['取消', '仅卸载程序', '卸载并清除历史记录'],
    defaultId: preselect,
    cancelId: 0,
    noLink: true
  });
  if (r === 0) return { ok: false, error: 'cancelled' };
  const wipe = r === 2;

  /* 安装版：交给 NSIS 卸载程序 */
  if (info.kind === 'installed') {
    if (wipe) {
      removeDataDirs();                         // 尽力先删一遍，剩下的由卸载器收尾
      try { fs.writeFileSync(wipeFlagPath(), 'wipe', 'utf8'); } catch { /* 忽略 */ }
    }
    const args = ['/S', '/currentuser'];
    const cmds = ['start "" "' + info.uninstaller + '" ' + args.join(' ')];
    if (wipe) {
      // 卸载器自身的清理可能因文件占用跳过，这里再补一遍（退出后执行，不会失败）
      for (const d of dataDirs()) cmds.push('rmdir /s /q "' + d + '"');
    }
    runAfterExit(cmds);
    quitSoon(200);
    return { ok: true, mode: wipe ? 'wipe' : 'keep' };
  }

  /* 便携版：删除自身 exe */
  if (wipe) removeDataDirs();
  const cmds = [];
  if (wipe) for (const d of dataDirs()) cmds.push('rmdir /s /q "' + d + '"');
  cmds.push('del /f /q "' + info.exe + '"');
  runAfterExit(cmds);
  quitSoon(200);
  return { ok: true, mode: wipe ? 'wipe' : 'keep' };
}

ipcMain.handle('app:uninstall', (_e, mode) => doUninstall(mode === 'keep' || mode === 'wipe' ? mode : ''));
ipcMain.handle('app:install-kind', () => installInfo().kind);

/* ============================================================
   一键卸载：不问你选哪种方式，一次确认就把「程序 + 快捷方式 + 安装记录 + 本机数据」
   全部清掉，卸载后不留残留。给不想研究档位差异的人用（也用于交付/回收机器）。

   顺序：确认 → 本地先删一遍数据 → 写 wipe 标记 → 退出 → 独立 cmd 启动卸载器
        → 卸载器按标记补删 → cmd 再兜底删数据目录与快捷方式。
   ============================================================ */
function appShortcutFiles() {
  const home = process.env.USERPROFILE;
  const roaming = process.env.APPDATA;
  const list = [];
  if (home) {
    list.push(path.join(home, 'Desktop', APP_NAME + '.lnk'));
    list.push(path.join(home, 'OneDrive', 'Desktop', APP_NAME + '.lnk'));
  }
  if (roaming) {
    const programs = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    list.push(path.join(programs, APP_NAME + '.lnk'));
    list.push(path.join(programs, APP_NAME, APP_NAME + '.lnk'));
  }
  return list;
}

function removeShortcuts() {
  for (const f of appShortcutFiles()) {
    try { if (fs.existsSync(f)) fs.rmSync(f, { force: true }); } catch { /* 忽略 */ }
  }
}

async function doOneClickUninstall(silent) {
  if (!IS_WIN) return { ok: false, error: '当前平台请在系统中手动卸载（Linux 删除 AppImage 或用包管理器卸载；macOS 将应用拖入废纸篓）' };
  const info = installInfo();
  if (!silent) {
    const r = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      title: '一键卸载',
      message: '要卸载 ' + APP_NAME + ' 吗？',
      detail: [
        '将一次性移除以下内容，卸载后本机不留残留：',
        '   • 程序文件（' + (info.kind === 'portable' ? '便携版 exe' : '安装目录') + '）',
        '   • 桌面与开始菜单快捷方式',
        '   • 系统「安装的应用」里的卸载项',
        '   • 本机数据：日志、窗口位置、主题与布局设置、缓存目录',
        '',
        '确认后程序立即退出，卸载在后台自动完成。此操作不可撤销。'
      ].join('\n'),
      buttons: ['取消', '立即卸载'],
      defaultId: 1,
      cancelId: 0,
      noLink: true
    });
    if (r !== 1) return { ok: false, error: 'cancelled' };
  }

  removeDataDirs();                                   // 尽力先删（运行中被占用的留下）
  // 快捷方式不在这里删：万一下面的命令行链没起来，程序本身还能正常用；
  // 真正删除放在退出后的 tail()，安装版也会由卸载器自己清一遍。
  try { fs.writeFileSync(wipeFlagPath(), 'wipe', 'utf8'); } catch { /* 忽略 */ }

  const cmds = [];
  const tail = () => {
    for (const d of dataDirs()) cmds.push('rmdir /s /q "' + d + '"');
    for (const f of appShortcutFiles()) cmds.push('del /f /q "' + f + '"');
  };

  if (info.kind === 'installed') {
    cmds.push('start "" "' + info.uninstaller + '" /S /currentuser');
  } else if (info.kind === 'portable') {
    cmds.push('del /f /q "' + info.exe + '"');
  }
  tail();
  runAfterExit(cmds);
  quitSoon(1200);                                     // 留一点时间让界面显示「正在卸载」
  return { ok: true, mode: 'oneclick', kind: info.kind };
}

ipcMain.handle('app:oneclick-uninstall', () => doOneClickUninstall());

/* ---------- 启动项（注册表 Run + 启动文件夹） ---------- */
ipcMain.handle('startup:scan', async () => {
  try { return await startup.scan(); }
  catch (e) { return { error: String((e && e.message) || e) || '扫描失败' }; }
});
ipcMain.handle('startup:toggle', (_e, id, enabled) => startup.setEnabled(String(id), !!enabled));
ipcMain.handle('startup:open-folder', () => shell.openPath(startup.startupFolder()));

/* ---------- 系统信息（每次调用都重新采集，换机器自动适配） ---------- */
ipcMain.handle('sys:scan', async () => {
  try { return { ok: true, data: await sysinfo.scan() }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '采集失败' }; }
});

/* ---------- C 盘存储与清理（路径白名单内置，不接收页面传入路径） ---------- */
ipcMain.handle('disk:scan', async () => {
  try { return { ok: true, data: await diskclean.scan() }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '扫描失败' }; }
});
ipcMain.handle('disk:clean', async (_e, ids) => {
  try {
    const r = await diskclean.clean(Array.isArray(ids) ? ids : []);
    return Object.assign({ ok: true }, r);
  } catch (e) { return { ok: false, error: String((e && e.message) || e) || '清理失败' }; }
});
/* 磁盘检测（只读）：列出本机全部本地固定磁盘与可移动磁盘 / U 盘 */
ipcMain.handle('disk:list-drives', async () => {
  try { return { ok: true, data: await diskclean.listDrives() }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '读取磁盘列表失败' }; }
});
/* 指定磁盘检测（只读，不删除任何文件；支持固定磁盘与可移动磁盘 / U 盘） */
ipcMain.handle('disk:drive-scan', async (_e, letter) => {
  try { return { ok: true, data: await diskclean.scanDrive(letter || 'D') }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '检测失败' }; }
});
/* D 盘已安装软件（注册表读取）与一键卸载（仅启动软件登记的官方卸载程序） */
ipcMain.handle('disk:drive-apps', async (_e, letter) => {
  try { return { ok: true, data: await diskclean.scanDriveApps(letter || 'D') }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '检索已安装软件失败' }; }
});
ipcMain.handle('disk:drive-uninstall', async (_e, letter, id) => {
  try { return await diskclean.uninstallDriveApp(letter || 'D', String(id || '')); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '启动卸载失败' }; }
});
/* D 盘无用文件自动检索与按勾选清理（回收站 / 临时目录 / 升级暂存 / Steam 缓存 / 长期未改安装包） */
ipcMain.handle('disk:drive-junk', async (_e, letter) => {
  try { return { ok: true, data: await diskclean.scanDriveJunk(letter || 'D') }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '检索无用文件失败' }; }
});
ipcMain.handle('disk:drive-clean', async (_e, letter, ids) => {
  try { return await diskclean.cleanDriveJunk(letter || 'D', Array.isArray(ids) ? ids : []); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '清理失败' }; }
});
/* 卸载后的残留文件夹检查与删除（仅允许指定盘下的普通子路径，需二次确认） */
ipcMain.handle('disk:drive-leftover-check', async (_e, letter, p) => {
  try { return { ok: true, data: await diskclean.checkDriveLeftover(letter || 'D', p) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '检查残留失败' }; }
});
ipcMain.handle('disk:drive-leftover-remove', async (_e, letter, p) => {
  try { return await diskclean.removeDriveLeftover(letter || 'D', p); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '删除残留失败' }; }
});
/* 回收站总览与清空（按盘清空，不影响其他磁盘） */
ipcMain.handle('disk:recycle-scan', async () => {
  try { return { ok: true, data: await diskclean.scanRecycleBins() }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '读取回收站信息失败' }; }
});
ipcMain.handle('disk:recycle-clean', async (_e, letters) => {
  try { return await diskclean.cleanRecycleBins(Array.isArray(letters) ? letters : []); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '清空回收站失败' }; }
});

/* ---------- 优化方案（游戏 / 程序 / 系统，白名单 + 备份可回滚） ---------- */
ipcMain.handle('tuneup:scan', async () => {
  try { return await tuneup.scan(); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '扫描失败' }; }
});
ipcMain.handle('tuneup:apply', async (_e, ids) => {
  try { return await tuneup.apply(Array.isArray(ids) ? ids : []); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '优化失败' }; }
});
ipcMain.handle('tuneup:restore', async (_e, ids) => {
  try { return await tuneup.restore(Array.isArray(ids) ? ids : []); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '恢复失败' }; }
});

/* ---------- 游戏识别与逐游戏优化配置 ---------- */
ipcMain.handle('game:scan', async () => {
  try { return await gameboost.scan(); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '扫描失败' }; }
});
ipcMain.handle('game:profile', (_e, id) => gameboost.getProfile(String(id || '')));
ipcMain.handle('game:save-profile', (_e, id, values) => gameboost.setProfile(String(id || ''), values));
ipcMain.handle('game:export-plan', (_e, id, values, name) => gameboost.exportPlan(String(id || ''), values, String(name || '')));
ipcMain.handle('game:open-exe', (_e, exe) => {
  try {
    const p = String(exe || '');
    if (!p) return { ok: false, error: '没有可打开的程序路径' };
    return { ok: true, launched: shell.openPath(p) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
/* 云存档检测与本地云存档副本清理（详情见 gameboost.js 注释） */
ipcMain.handle('game:saves', async (_e, id) => {
  try { return await gameboost.saveInfo(String(id || '')); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '云存档检测失败' }; }
});
ipcMain.handle('game:clean-save', async (_e, id) => {
  try { return await gameboost.cleanSave(String(id || '')); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '清理失败' }; }
});
ipcMain.handle('game:cleanable-saves', async () => {
  try { return await gameboost.listCleanableSaves(); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) || '云存档扫描失败' }; }
});

/* 以管理员身份重启：写 HKLM 启动项、改系统级条目需要更高权限 */
/* ---------- 在线更新 ---------- */
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('update:check', async (_e, opts) => {
  try { return await updater.check({ manual: !!(opts && opts.manual) }); }
  catch (e) { return { ok: false, code: 'ERROR', error: String((e && e.message) || e || '检查更新失败') }; }
});
ipcMain.handle('update:download', async () => {
  try { return await updater.download(); }
  catch (e) { return { ok: false, code: 'ERROR', error: String((e && e.message) || e || '下载更新失败') }; }
});
ipcMain.handle('update:install', async () => {
  try { return await updater.install(); }
  catch (e) { return { ok: false, code: 'ERROR', error: String((e && e.message) || e || '安装更新失败') }; }
});

ipcMain.handle('app:relaunch-admin', () => {
  try {
    const exe = app.getPath('exe');
    spawn(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      'Start-Process -FilePath ' + JSON.stringify(exe) + ' -Verb RunAs'
    ], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    forceQuit = true;
    setTimeout(() => app.exit(0), 400);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

/* ---------- 兼容运行环境检查 ----------
   Windows 7 默认自带 PowerShell 2.0，缺少 Get-CimInstance / ConvertTo-Json /
   Clear-RecycleBin 等命令；缺少 PowerShell 5.1 时给出明确提示，但不阻止启动。 */
function checkLegacyRuntime() {
  if (process.platform !== 'win32') return;
  if (!(process.arch === 'ia32' || (windowsMajor() > 0 && windowsMajor() < 10))) return;
  execFile(PS_EXE, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
    { encoding: 'utf8', timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err) return;
      const major = parseInt(String(stdout || '').trim(), 10);
      if (!Number.isFinite(major) || major >= 5) return;
      setTimeout(() => {
        try {
          dialog.showMessageBox(mainWindow, {
            type: 'warning', title: '需要更新 PowerShell',
            message: '当前系统缺少 RealSys 所需的 PowerShell 5.1',
            detail: '检测到本机 PowerShell 主版本为 ' + major + '。Windows 7 默认自带 2.0 版本，RealSys 的磁盘检测、启动项、优化方案与硬件信息读取需要 PowerShell 5.1（Windows Management Framework 5.1）。\n\n请为 Windows 7 SP1 安装 WMF 5.1（需先安装 .NET Framework 4.5.2 或更高版本及必要系统更新），安装完成后重新启动 RealSys。安装前部分功能可能无法使用。',
            buttons: ['知道了']
          }).catch(() => {});
        } catch { /* 忽略 */ }
      }, 600);
    });
}

/* ---------- 原生菜单 ---------- */
function buildMenu() {
  const VIEW_IDS = { '电脑概览': 'home', '监控中心': 'monitor', '系统信息': 'sys', '启动项管理': 'services', '一键优化': 'optimize', '优化方案': 'tuneup', '磁盘检测': 'dscan', '游戏中心': 'games', '显卡加速': 'gpu' };
  const view = (v, key, js) => ({ label: v, accelerator: key, click: () => run(js || `switchView('${VIEW_IDS[v] || 'home'}')`) });
  const template = [
    {
      label: '文件', submenu: [
        { label: '导出 JSON 报告', accelerator: 'CmdOrCtrl+E', click: () => run('exportReport()') },
        { label: '刷新数据', accelerator: 'CmdOrCtrl+R', click: () => { if (mainWindow) mainWindow.reload(); } },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', click: () => { forceQuit = true; app.quit(); } }
      ]
    },
    {
      label: '视图', submenu: [
        view('电脑概览', 'CmdOrCtrl+1'),
        view('系统信息', 'CmdOrCtrl+2'),
        view('监控中心', 'CmdOrCtrl+3'),
        view('启动项管理', 'CmdOrCtrl+4'),
        view('一键优化', 'CmdOrCtrl+5'),
        view('优化方案', 'CmdOrCtrl+6'),
        view('磁盘检测（含 C 盘清理）', 'CmdOrCtrl+7', 'openCleanCenter()'),
        view('游戏中心', 'CmdOrCtrl+8'),
        view('显卡加速', 'CmdOrCtrl+9'),
        { type: 'separator' },
        { label: '日志抽屉', accelerator: 'CmdOrCtrl+T', click: () => run('toggleTerminal()') },
        { label: '切换深浅色', accelerator: 'CmdOrCtrl+D', click: () => run('toggleTheme()') }
      ]
    },
    {
      label: '窗口', submenu: [
        { label: '最小化', click: () => mainWindow && mainWindow.minimize() },
        { label: '最大化 / 还原', click: () => { if (mainWindow) mainWindow.isMaximized() ? mainWindow.restore() : mainWindow.maximize(); } },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '帮助', submenu: [
        {
          label: '关于', click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info', title: '关于',
              message: APP_NAME,
              detail: '本地系统监控、启动项管理与优化工具。\n硬件信息与启动项均在本机读取，启动项开关写入系统 StartupApproved 记录。\n在线更新仅在检查或确认更新时联网，更新包会校验 SHA-256。\n云端账户为可选功能：未登录时不上传任何数据；登录后仅把系统日志与检测快照保存到当前账号的云端历史，可随时退出登录。\n渲染方式：' + (softwareRender ? '软件渲染（上次启动显卡初始化失败，已自动降级）' : '硬件加速') + '\n版本 ' + app.getVersion() + '\n运行环境：' + platform.fullLabel() + '（Electron ' + process.versions.electron + '）' + (IS_WIN ? '' : '\n当前平台仅提供系统信息、监控与云端同步，Windows 专属功能不可用。'),
              buttons: ['确定']
            });
          }
        },
        {
          label: '权限说明', click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info', title: '权限说明',
              message: '本程序不会操作系统',
              detail: '可读取：系统信息（CPU、内存、磁盘、显卡、网络、Windows 版本）、启动项列表、浏览器内存与 WebGL 能力。\n不读取：文件内容、账号密码、浏览记录。\n会写入：仅当你点击启动项开关时，改写 StartupApproved 记录；若你主动登录云端账户，会把系统日志与检测快照保存到该账号的云端历史（仅本人可见，可随时退出登录停止同步）；卸载时按你选择的档位删除程序或本机数据。',
              buttons: ['确定']
            });
          }
        },
        { type: 'separator' },
        {
          label: '重新检测硬件加速…', click: () => {
            const back = dialog.showMessageBoxSync(mainWindow, {
              type: 'question', title: '重新检测硬件加速',
              message: '要重新尝试硬件加速吗？',
              detail: '程序会在重启后重新用显卡渲染。\n如果本机显卡初始化仍失败，程序会再次自动退回软件渲染。',
              buttons: ['取消', '重启并检测'], defaultId: 1, cancelId: 0, noLink: true
            });
            if (back !== 1) return;
            try {
              fs.rmSync(softwareFlagPath(), { force: true });
              fs.rmSync(gpuOkPath(), { force: true });
              fs.rmSync(gpuAttemptPath(), { force: true });
            } catch { /* 忽略 */ }
            app.relaunch();
            forceQuit = true;
            app.exit(0);
          }
        },
        { label: '一键卸载（清除全部残留）…', click: () => doOneClickUninstall() },
        { label: '卸载程序…', click: () => doUninstall('') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
