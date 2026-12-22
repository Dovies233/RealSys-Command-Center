/* RealSys 云端账户桥接（主进程）
 *
 * 渲染进程是本地 file:// 页面，且开启了 contextIsolation + sandbox，
 * 不能直接调用云端 SDK。这里用一个隐藏窗口加载已发布的「RealSys 账户中心」页面
 * （https://realsys-auth.app.workbuddy.host），由页面里的 window.__realsysCloud
 * 在页面自身源下访问云端 Auth / Database；主进程只通过 executeJavaScript 调它。
 *
 * 需要用户登录或查看网页历史时，再在同一个持久化分区（persist:realsys-cloud）里
 * 弹出一个可见窗口；同一分区共享 localStorage 与 Cookie，所以在弹窗里登录后，
 * 隐藏窗口下一次调用 getSession 就能读到新会话，退出登录同理。
 */
const { BrowserWindow, ipcMain, shell } = require('electron');

const CLOUD_ORIGIN = 'https://realsys-auth.app.workbuddy.host';
const CLOUD_SHARE = 'CCW7DI6NKU';
const CLOUD_PARTITION = 'persist:realsys-cloud';
const PUBLIC_SITE = 'https://dovies233.github.io/RealSys/';
const BRIDGE_MISSING = '无法连接 RealSys 云端服务，请检查网络后重试';

function cloudUrl(hash) {
  return CLOUD_ORIGIN + '/?sharecode=' + CLOUD_SHARE + (hash || '#/history');
}

function initCloud(opts) {
  const options = opts || {};
  const getMain = typeof options.getMainWindow === 'function' ? options.getMainWindow : () => null;
  const iconPath = options.iconPath || undefined;

  let hidden = null;
  let readyPromise = null;
  let uiWin = null;
  let watchTimer = null;
  let lastSignature = '';
  let destroyed = false;

  /* ---------- 隐藏窗口：承载云端 SDK ---------- */
  function waitForBridge(wc, timeoutMs) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = async () => {
        if (destroyed || !hidden || hidden.isDestroyed() || wc.isDestroyed()) {
          reject(new Error('cloud window closed'));
          return;
        }
        try {
          const ok = await wc.executeJavaScript(
            'typeof window.__realsysCloud === "object" && window.__realsysCloud !== null && typeof window.__realsysCloud.getSession === "function"',
            true
          );
          if (ok) { resolve(true); return; }
        } catch (e) { /* 页面仍在加载，继续等待 */ }
        if (Date.now() - started > timeoutMs) {
          reject(new Error('cloud bridge not ready'));
          return;
        }
        setTimeout(tick, 350);
      };
      tick();
    });
  }

  function ensureHidden() {
    if (readyPromise) return readyPromise;
    if (destroyed) return Promise.reject(new Error('cloud bridge destroyed'));
    hidden = new BrowserWindow({
      show: false,
      width: 520,
      height: 400,
      skipTaskbar: true,
      title: 'RealSys Cloud',
      backgroundColor: '#f5f7fb',
      webPreferences: {
        partition: CLOUD_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
        webSecurity: true
      }
    });
    hidden.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    hidden.webContents.on('will-navigate', (event, url) => {
      if (!String(url || '').startsWith(CLOUD_ORIGIN)) event.preventDefault();
    });
    hidden.on('closed', () => {
      hidden = null;
      readyPromise = null;
    });
    const wc = hidden.webContents;
    const loaded = new Promise((resolve, reject) => {
      const cleanup = () => {
        wc.removeListener('did-finish-load', onDone);
        wc.removeListener('did-fail-load', onFail);
      };
      const onDone = () => { cleanup(); resolve(); };
      const onFail = (_e, code, desc, _url, isMainFrame) => {
        if (isMainFrame === false) return;
        if (code === -3) return; /* ERR_ABORTED：被新的导航取代，不算失败 */
        cleanup(); reject(new Error('load failed: ' + (desc || code)));
      };
      wc.once('did-finish-load', onDone);
      wc.on('did-fail-load', onFail);
    });
    loaded.catch(() => {});
    try { hidden.loadURL(cloudUrl('#/history')).catch(() => {}); } catch (e) { /* 忽略 */ }
    readyPromise = loaded.then(() => waitForBridge(wc, 20000));
    readyPromise.catch(() => { readyPromise = null; });
    return readyPromise;
  }

  async function bridge(method, args) {
    try {
      await ensureHidden();
    } catch (e) {
      return { ok: false, error: BRIDGE_MISSING, offline: true };
    }
    if (!hidden || hidden.isDestroyed()) return { ok: false, error: BRIDGE_MISSING, offline: true };
    const payload = JSON.stringify(Array.isArray(args) ? args : []);
    const code = '(async () => { try { return await window.__realsysCloud.' + method +
      '.apply(null, ' + payload + '); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } })()';
    try {
      const result = await hidden.webContents.executeJavaScript(code, true);
      if (!result || typeof result !== 'object') return { ok: false, error: '云端返回数据异常' };
      return result;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  /* ---------- 状态与广播 ---------- */
  async function getState() {
    const r = await bridge('getSession');
    if (!r || r.ok === false) {
      return { ok: false, error: (r && r.error) || '读取登录状态失败', offline: !!(r && r.offline) };
    }
    return { ok: true, user: r.user || null };
  }

  function sendToRenderer(state) {
    const win = getMain();
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('cloud:state', state); } catch (e) { /* 忽略 */ }
    }
  }

  async function broadcast(force) {
    const state = await getState();
    const user = state && state.user;
    const signature = JSON.stringify([
      !!state.ok,
      user ? user.id : null,
      user ? user.email : null,
      user ? user.phone : null,
      user ? user.name : null
    ]);
    if (!force && signature === lastSignature) return state;
    lastSignature = signature;
    sendToRenderer(state);
    return state;
  }

  /* ---------- 可见窗口：登录 / 注册 / 查看网页历史 ---------- */
  function stopWatch() {
    if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  }
  function startWatch() {
    stopWatch();
    watchTimer = setInterval(() => {
      if (!uiWin || uiWin.isDestroyed()) { stopWatch(); return; }
      broadcast(false).catch(() => {});
    }, 1500);
  }

  function openUi(target) {
    if (destroyed) return { ok: false, error: 'cloud bridge destroyed' };
    const hash = target === 'history' ? '#/history' : '#/login';
    if (uiWin && !uiWin.isDestroyed()) {
      try { uiWin.loadURL(cloudUrl(hash)).catch(() => {}); } catch (e) { /* 忽略 */ }
      if (uiWin.isMinimized()) uiWin.restore();
      uiWin.show();
      uiWin.focus();
      return { ok: true };
    }
    const parent = getMain();
    uiWin = new BrowserWindow({
      width: 1120,
      height: 780,
      minWidth: 760,
      minHeight: 560,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      show: false,
      autoHideMenuBar: true,
      title: 'RealSys 账户中心',
      icon: iconPath,
      backgroundColor: '#f5f7fb',
      webPreferences: {
        partition: CLOUD_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
        webSecurity: true
      }
    });
    try { uiWin.setMenuBarVisibility(false); } catch (e) { /* 忽略 */ }
    uiWin.once('ready-to-show', () => { if (uiWin && !uiWin.isDestroyed()) uiWin.show(); });
    uiWin.webContents.setWindowOpenHandler(({ url }) => {
      const u = String(url || '');
      if (u.startsWith(CLOUD_ORIGIN)) {
        if (uiWin && !uiWin.isDestroyed()) uiWin.loadURL(u).catch(() => {});
      } else if (/^https?:\/\//i.test(u)) {
        shell.openExternal(u);
      }
      return { action: 'deny' };
    });
    uiWin.webContents.on('will-navigate', (event, url) => {
      const u = String(url || '');
      if (u.startsWith(CLOUD_ORIGIN)) return;
      event.preventDefault();
      if (/^https?:\/\//i.test(u)) shell.openExternal(u);
    });
    uiWin.on('closed', () => {
      uiWin = null;
      stopWatch();
      broadcast(true).catch(() => {});
    });
    try { uiWin.loadURL(cloudUrl(hash)).catch(() => {}); } catch (e) { /* 忽略 */ }
    startWatch();
    return { ok: true };
  }

  async function logout() {
    const r = await bridge('signOut');
    if (uiWin && !uiWin.isDestroyed()) {
      try { uiWin.webContents.reload(); } catch (e) { /* 忽略 */ }
    }
    if (r && r.ok) {
      await broadcast(true);
      return { ok: true };
    }
    return { ok: false, error: (r && r.error) || '退出登录失败' };
  }

  function destroy() {
    destroyed = true;
    stopWatch();
    try { if (uiWin && !uiWin.isDestroyed()) uiWin.destroy(); } catch (e) { /* 忽略 */ }
    try { if (hidden && !hidden.isDestroyed()) hidden.destroy(); } catch (e) { /* 忽略 */ }
    uiWin = null;
    hidden = null;
    readyPromise = null;
  }

  function register() {
    ipcMain.handle('cloud:state', () => getState());
    ipcMain.handle('cloud:open', (_e, target) => openUi(target === 'history' ? 'history' : 'login'));
    ipcMain.handle('cloud:logout', () => logout());
    ipcMain.handle('cloud:push', (_e, records) => {
      if (!Array.isArray(records) || !records.length) return { ok: true, pushed: 0, inserted: 0 };
      return bridge('pushHistory', [records.slice(0, 120)]);
    });
    ipcMain.handle('cloud:list', (_e, options) => bridge('listHistory', [options && typeof options === 'object' ? options : {}]));
    ipcMain.handle('cloud:delete', (_e, id) => bridge('deleteHistory', [id]));
    ipcMain.handle('cloud:open-site', () => { shell.openExternal(PUBLIC_SITE); return { ok: true }; });
  }

  return { register, getState, broadcast, destroy };
}

module.exports = { init: initCloud, CLOUD_ORIGIN, CLOUD_PUBLIC_SITE: PUBLIC_SITE };
