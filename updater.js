/* RealSys —— 在线更新
 *
 * 更新源：任意可直链访问的 HTTPS 静态目录（对象存储 / 自建 nginx 等）。
 * 目录内需要放置：
 *   latest.json                               版本清单（见 tools/make-update-feed.js）
 *   RealSys-<version>-setup.exe 对应版本安装包
 *
 * 行为（与设置页「在线更新」一致）：
 *   1. 启动后延迟检查，仅提示新版本，不自动下载；
 *   2. 用户确认后下载到临时目录，校验大小与 SHA-256；
 *   3. 调用安装包静默覆盖安装（/S /currentuser），结束后自动重启新版本。
 *
 * 更新源地址来源：环境变量 REALSYS_UPDATE_URL（便于测试）优先，
 * 其次是随程序打包的 update-config.json 中的 baseUrl。
 */
const { app, net } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { IS_LEGACY_CHANNEL, IS_WIN_ARM64 } = require('./wincompat');
const platform = require('./platform');

/* 更新通道：
   · Windows x64（Win10/11）       → latest.json
   · Windows ARM64                 → latest-win-arm64.json
   · Win7/8/8.1 与 32 位程序        → latest-win7.json
   macOS / Linux 不走程序内自动更新（由 GitHub Releases 下载新版本）。 */
function manifestName() {
  if (process.platform !== 'win32') return '';
  if (IS_WIN_ARM64) return 'latest-win-arm64.json';
  return IS_LEGACY_CHANNEL ? 'latest-win7.json' : 'latest.json';
}
const SUPPORTED_UPDATE = process.platform === 'win32';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_INSTALLER_BYTES = 600 * 1024 * 1024;
const MIN_INSTALLER_BYTES = 1024 * 1024;
const CONNECT_TIMEOUT_MS = 20000;
const IDLE_TIMEOUT_MS = 45000;

const state = {
  baseUrl: '',
  current: '',
  info: null,
  downloaded: null,
  checking: false,
  downloading: false,
  installing: false,
  hooks: {}
};

function updatesDir() {
  return path.join(os.tmpdir(), 'realsys-updates');
}

function normalizeBase(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.username || u.password) return '';
  if (u.protocol === 'https:') { /* 允许 */ }
  else if (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(u.hostname)) { /* 仅本机测试 */ }
  else return '';
  u.search = '';
  u.hash = '';
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.toString();
}

function loadBaseUrl() {
  const env = process.env.REALSYS_UPDATE_URL;
  if (env != null && String(env).trim()) {
    const n = normalizeBase(env);
    if (n) return n;
  }
  try {
    const p = path.join(__dirname, 'update-config.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return normalizeBase(raw && raw.baseUrl);
  } catch { return ''; }
}

function parseVersion(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  return {
    nums: [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0), Number(m[4] || 0)],
    pre: m[5] || ''
  };
}

function compareVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return NaN;
  for (let i = 0; i < 4; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;  // 正式版高于同号预发布版
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

async function fetchWithTimeout(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* 忽略 */ } }, timeoutMs);
  try {
    return await net.fetch(url, {
      signal: ctrl.signal,
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' }
    });
  } finally {
    clearTimeout(timer);
  }
}

/* Electron 22（Win7 / 32 位兼容版）没有 net.fetch，改用 net.request：
   同样走 Chromium 网络栈，遵循系统代理、系统证书与重定向。 */
function legacyGet(urlStr, timeoutMs) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = net.request({ method: 'GET', url: urlStr, redirect: 'follow' });
    } catch (e) { return reject(e); }
    try { req.setHeader('Cache-Control', 'no-cache'); req.setHeader('Pragma', 'no-cache'); } catch { /* 忽略 */ }
    const timer = setTimeout(() => {
      try { req.abort(); } catch { /* 忽略 */ }
      reject(new Error('aborted'));
    }, timeoutMs);
    req.on('response', (res) => {
      clearTimeout(timer);
      resolve({
        status: res.statusCode || 0,
        headers: res.headers || {},
        stream: res,
        req,
        abort: () => { try { req.abort(); } catch { /* 忽略 */ } }
      });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e || new Error('request failed')); });
    try { req.end(); } catch (e) { clearTimeout(timer); reject(e); }
  });
}

async function fetchManifest(url, timeoutMs) {
  if (typeof net.fetch === 'function') return await fetchWithTimeout(url, timeoutMs);
  const r = await legacyGet(url, timeoutMs);
  if (r.status < 200 || r.status >= 300) {
    try { r.stream.on('error', () => {}); } catch { /* 忽略 */ }
    return { ok: false, status: r.status, text: '' };
  }
  const chunks = [];
  let len = 0;
  const text = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { r.abort(); } catch { /* 忽略 */ } reject(new Error('aborted')); }, timeoutMs);
    const finish = (fn, arg) => { clearTimeout(timer); fn(arg); };
    r.stream.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      len += buf.length;
      if (len > MAX_MANIFEST_BYTES) { try { r.abort(); } catch { /* 忽略 */ } finish(reject, new Error('MANIFEST_TOO_LARGE')); return; }
      chunks.push(buf);
    });
    r.stream.on('end', () => finish(resolve, Buffer.concat(chunks).toString('utf8')));
    r.stream.on('aborted', () => finish(reject, new Error('aborted')));
    r.stream.on('error', (e) => finish(reject, e || new Error('aborted')));
  });
  return { ok: true, status: r.status, text };
}

function netError(e) {
  const msg = String((e && e.message) || e || '');
  if (e && (e.name === 'AbortError' || /abort/i.test(msg))) return '连接更新服务器超时，请检查网络后重试';
  return '无法连接更新服务器，请检查网络或稍后重试';
}

function cleanupStale() {
  try {
    const dir = updatesDir();
    if (!fs.existsSync(dir)) return;
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        if (name.endsWith('.part')) { fs.rmSync(p, { force: true }); continue; }
        // 遗留的安装包保留 1 天，避免反复占用 %TEMP%
        if (now - st.mtimeMs > 24 * 3600 * 1000) fs.rmSync(p, { force: true });
      } catch { /* 忽略 */ }
    }
  } catch { /* 忽略 */ }
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(file);
    rs.on('error', reject);
    rs.on('data', (c) => h.update(c));
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

function emitProgress(payload) {
  try { if (typeof state.hooks.onProgress === 'function') state.hooks.onProgress(payload); } catch { /* 忽略 */ }
}

function init(hooks) {
  state.hooks = hooks || {};
  state.current = app.getVersion();
  state.baseUrl = loadBaseUrl();
  state.info = null;
  state.downloaded = null;
  cleanupStale();
  return { configured: !!state.baseUrl, baseUrl: state.baseUrl, current: state.current };
}

async function check(opts) {
  const manual = !!(opts && opts.manual);
  const current = app.getVersion();
  if (!SUPPORTED_UPDATE) {
    return { ok: false, code: 'UNSUPPORTED_PLATFORM', configured: false, current, error: '当前为 ' + platform.fullLabel() + ' 版本，程序内自动更新仅支持 Windows；请前往 GitHub Releases 下载对应平台的新版本' };
  }
  if (!state.baseUrl) {
    return { ok: false, code: 'NO_SOURCE', configured: false, current, error: '尚未配置在线更新地址，请联系软件提供者' };
  }
  if (state.checking) return { ok: false, code: 'BUSY', current, error: '正在检查更新，请稍候' };
  state.checking = true;
  try {
    const manifestUrl = state.baseUrl + manifestName() + '?t=' + Date.now();
    let res;
    try {
      res = await fetchManifest(manifestUrl, CONNECT_TIMEOUT_MS);
    } catch (e) {
      return { ok: false, code: 'NETWORK', configured: true, current, error: netError(e) };
    }
    if (!res.ok) {
      return { ok: false, code: 'HTTP', configured: true, current, error: '更新服务器返回异常状态（HTTP ' + res.status + '）' };
    }
    const text = typeof res.text === 'function' ? await res.text() : String(res.text || '');
    if (!text || text.length > MAX_MANIFEST_BYTES) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单内容异常，请联系软件提供者' };
    }
    let m;
    try { m = JSON.parse(text); } catch {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单不是有效的 JSON，请联系软件提供者' };
    }
    if (!m || typeof m !== 'object') {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单格式异常' };
    }
    const latest = String(m.version || '').trim();
    if (!parseVersion(latest)) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单中的版本号无效' };
    }
    const cmp = compareVersion(latest, current);
    if (Number.isNaN(cmp)) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '当前版本号无法比较' };
    }
    if (cmp <= 0) {
      state.info = null;
      return { ok: true, configured: true, current, latest, hasUpdate: false };
    }
    const file = String(m.file || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.exe$/i.test(file) || path.basename(file) !== file || file.includes('..')) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单中的安装包文件名无效' };
    }
    const sha = String(m.sha256 || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha)) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单缺少有效的 SHA-256 校验值' };
    }
    const size = Number(m.size);
    if (!Number.isInteger(size) || size < MIN_INSTALLER_BYTES || size > MAX_INSTALLER_BYTES) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单中的安装包大小无效' };
    }
    let url;
    try {
      url = new URL(file, state.baseUrl);
    } catch {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单中的安装包地址无效' };
    }
    const base = new URL(state.baseUrl);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
      return { ok: false, code: 'MANIFEST', configured: true, current, error: '更新清单中的安装包地址超出更新源范围' };
    }
    const notes = String(m.notes == null ? '' : m.notes).slice(0, 2000);
    const info = {
      ok: true,
      configured: true,
      current,
      latest,
      hasUpdate: true,
      file,
      url: url.toString(),
      size,
      sha256: sha,
      notes,
      publishedAt: String(m.publishedAt || '')
    };
    state.info = info;
    return info;
  } catch (e) {
    return { ok: false, code: 'ERROR', configured: true, current, error: '检查更新失败：' + String((e && e.message) || e || '未知错误') };
  } finally {
    state.checking = false;
    void manual;
  }
}

async function download() {
  if (!SUPPORTED_UPDATE) return { ok: false, code: 'UNSUPPORTED_PLATFORM', error: '当前平台不支持程序内自动更新，请前往 GitHub Releases 下载新版本' };
  if (state.downloading) return { ok: false, code: 'BUSY', error: '更新包正在下载中' };
  const info = state.info;
  if (!info || !info.hasUpdate) {
    return { ok: false, code: 'NO_UPDATE', error: '没有可用的更新，请重新检查更新' };
  }
  if (compareVersion(info.latest, app.getVersion()) <= 0) {
    return { ok: false, code: 'NO_UPDATE', error: '当前已是最新版本' };
  }
  state.downloading = true;
  state.downloaded = null;
  const dir = updatesDir();
  const finalPath = path.join(dir, info.file);
  const partPath = finalPath + '.part';
  let fd = -1;
  let idleTimer = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    // 已下载且校验通过则直接复用
    try {
      if (fs.existsSync(finalPath) && fs.statSync(finalPath).size === info.size) {
        emitProgress({ phase: 'verify', percent: 100, received: info.size, total: info.size });
        const existingSha = await hashFile(finalPath);
        if (existingSha === info.sha256) {
          state.downloaded = { file: finalPath, version: info.latest, size: info.size, sha256: info.sha256 };
          return { ok: true, file: finalPath, size: info.size, reused: true };
        }
        fs.rmSync(finalPath, { force: true });
      }
    } catch { /* 忽略，重新下载 */ }

    try { fs.rmSync(partPath, { force: true }); } catch { /* 忽略 */ }

    let nodeStream = null;
    let nodeReq = null;
    let nodeAbort = null;
    let reader = null;
    const controller = new AbortController();
    const arm = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        try { controller.abort(); } catch { /* 忽略 */ }
        try { if (nodeAbort) nodeAbort(); } catch { /* 忽略 */ }
        try { if (nodeReq && typeof nodeReq.abort === 'function') nodeReq.abort(); } catch { /* 忽略 */ }
      }, IDLE_TIMEOUT_MS);
    };
    if (typeof net.fetch === 'function') {
      let res;
      try {
        arm();
        res = await net.fetch(info.url + '?t=' + Date.now(), {
          signal: controller.signal,
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache' }
        });
      } catch (e) {
        if (idleTimer) clearTimeout(idleTimer);
        return { ok: false, code: 'NETWORK', error: netError(e) };
      }
      if (!res.ok || !res.body) {
        if (idleTimer) clearTimeout(idleTimer);
        return { ok: false, code: 'HTTP', error: '下载更新包失败（HTTP ' + res.status + '）' };
      }
      const cl = Number(res.headers.get('content-length') || 0);
      if (cl && cl !== info.size) {
        if (idleTimer) clearTimeout(idleTimer);
        try { res.body.cancel(); } catch { /* 忽略 */ }
        return { ok: false, code: 'SIZE', error: '更新服务器上的安装包大小与清单不一致，请联系软件提供者' };
      }
      reader = res.body.getReader();
    } else {
      /* 旧版 Electron 没有 net.fetch：改用 net.request 流式下载 */
      let r;
      try {
        arm();
        r = await legacyGet(info.url + '?t=' + Date.now(), CONNECT_TIMEOUT_MS);
      } catch (e) {
        if (idleTimer) clearTimeout(idleTimer);
        return { ok: false, code: 'NETWORK', error: netError(e) };
      }
      nodeReq = r.req;
      if (r.status < 200 || r.status >= 300) {
        if (idleTimer) clearTimeout(idleTimer);
        try { r.stream.on('error', () => {}); } catch { /* 忽略 */ }
        return { ok: false, code: 'HTTP', error: '下载更新包失败（HTTP ' + r.status + '）' };
      }
      const cl = Number((r.headers && r.headers['content-length']) || 0);
      if (cl && cl !== info.size) {
        if (idleTimer) clearTimeout(idleTimer);
        try { r.abort(); } catch { /* 忽略 */ }
        return { ok: false, code: 'SIZE', error: '更新服务器上的安装包大小与清单不一致，请联系软件提供者' };
      }
      nodeStream = r.stream;
      nodeAbort = r.abort;
    }

    emitProgress({ phase: 'download', received: 0, total: info.size, percent: 0 });
    fd = fs.openSync(partPath, 'w');
    const hash = crypto.createHash('sha256');
    let received = 0;
    let lastEmit = 0;
    const sink = (buf) => {
      received += buf.length;
      if (received > info.size) throw new Error('SIZE_OVERFLOW');
      hash.update(buf);
      fs.writeSync(fd, buf);
      arm();
      const now = Date.now();
      if (now - lastEmit > 120 || received === info.size) {
        lastEmit = now;
        emitProgress({
          phase: 'download', received, total: info.size,
          percent: Math.min(100, Math.floor(received * 100 / info.size))
        });
      }
    };
    try {
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.length) continue;
          sink(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
      } else {
        await new Promise((resolve, reject) => {
          let finished = false;
          const done = (fn, arg) => { if (finished) return; finished = true; fn(arg); };
          nodeStream.on('data', (c) => {
            try {
              const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
              if (buf.length) sink(buf);
            } catch (e) {
              try { if (nodeAbort) nodeAbort(); } catch { /* 忽略 */ }
              done(reject, e);
            }
          });
          nodeStream.on('end', () => done(resolve));
          nodeStream.on('aborted', () => done(reject, new Error('aborted')));
          nodeStream.on('error', (e) => done(reject, e || new Error('aborted')));
        });
      }
    } catch (e) {
      try { if (reader) await reader.cancel(); } catch { /* 忽略 */ }
      try { if (nodeAbort) nodeAbort(); } catch { /* 忽略 */ }
      throw e;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      if (fd >= 0) { try { fs.closeSync(fd); } catch { /* 忽略 */ } fd = -1; }
    }
    if (received !== info.size) {
      try { fs.rmSync(partPath, { force: true }); } catch { /* 忽略 */ }
      return { ok: false, code: 'SIZE', error: '更新包下载不完整（' + received + ' / ' + info.size + ' 字节），请重试' };
    }
    const got = hash.digest('hex');
    if (got !== info.sha256) {
      try { fs.rmSync(partPath, { force: true }); } catch { /* 忽略 */ }
      addLogSafe('[UPDATE] SHA-256 mismatch: ' + got);
      return { ok: false, code: 'HASH', error: '更新包校验失败（SHA-256 不匹配），文件可能已损坏，请重试' };
    }
    emitProgress({ phase: 'verify', percent: 100, received: info.size, total: info.size });
    try { fs.rmSync(finalPath, { force: true }); } catch { /* 忽略 */ }
    fs.renameSync(partPath, finalPath);
    // 落盘后再核对一次，防止磁盘写入异常
    const finalSha = await hashFile(finalPath);
    if (finalSha !== info.sha256) {
      try { fs.rmSync(finalPath, { force: true }); } catch { /* 忽略 */ }
      return { ok: false, code: 'HASH', error: '更新包写入磁盘后校验失败，请检查磁盘空间后重试' };
    }
    state.downloaded = { file: finalPath, version: info.latest, size: info.size, sha256: info.sha256 };
    return { ok: true, file: finalPath, size: info.size };
  } catch (e) {
    try { if (fd >= 0) fs.closeSync(fd); } catch { /* 忽略 */ }
    try { fs.rmSync(partPath, { force: true }); } catch { /* 忽略 */ }
    const msg = String((e && e.message) || e || '');
    if (/SIZE_OVERFLOW/.test(msg)) return { ok: false, code: 'SIZE', error: '更新包大小异常，请重试' };
    if (/abort/i.test(msg)) return { ok: false, code: 'TIMEOUT', error: '下载超时，请检查网络后重试' };
    return { ok: false, code: 'DOWNLOAD', error: '下载更新失败：' + (msg || '未知错误') };
  } finally {
    state.downloading = false;
    if (idleTimer) clearTimeout(idleTimer);
  }
}

function addLogSafe(msg) {
  try { console.log(msg); } catch { /* 忽略 */ }
}


async function install() {
  if (!SUPPORTED_UPDATE) return { ok: false, code: 'UNSUPPORTED_PLATFORM', error: '当前平台不支持程序内自动更新，请前往 GitHub Releases 下载新版本' };
  if (state.installing) return { ok: false, code: 'BUSY', error: '正在启动更新安装' };
  const info = state.info;
  const dl = state.downloaded;
  if (!info || !dl) return { ok: false, code: 'NO_FILE', error: '尚未下载更新包，请先下载' };
  if (dl.version !== info.latest || dl.sha256 !== info.sha256) {
    return { ok: false, code: 'STALE', error: '更新信息已变化，请重新检查并下载更新' };
  }
  if (compareVersion(info.latest, app.getVersion()) <= 0) {
    return { ok: false, code: 'NO_UPDATE', error: '当前已是最新版本' };
  }
  let isInstalled = false;
  try { isInstalled = typeof state.hooks.isInstalled === 'function' && !!state.hooks.isInstalled(); } catch { /* 忽略 */ }
  if (!isInstalled) {
    return { ok: false, code: 'NOT_INSTALLED', file: dl.file, error: '自动更新仅支持安装版；当前可能是便携版，请手动运行已下载的安装包' };
  }
  try {
    if (!fs.existsSync(dl.file)) return { ok: false, code: 'NO_FILE', error: '更新包已不存在，请重新下载' };
    const actual = await hashFile(dl.file);
    if (actual !== info.sha256) {
      try { fs.rmSync(dl.file, { force: true }); } catch { /* 忽略 */ }
      state.downloaded = null;
      return { ok: false, code: 'HASH', error: '更新包校验失败，已删除损坏文件，请重新下载' };
    }
    const appExe = app.getPath('exe');
    let writable = true;
    try { fs.accessSync(path.dirname(appExe), fs.constants.W_OK); } catch { writable = false; }
    if (!writable) {
      return { ok: false, code: 'PERMISSION', file: dl.file, error: '当前安装目录没有写入权限，无法自动更新；请以管理员身份运行本程序后重试，或手动运行已下载的安装包' };
    }
    /*
     * 与 electron-updater 相同的更新方式：直接启动 NSIS 安装包并传入
     *   --updated    告诉安装器这是升级，自动等待并结束正在运行的旧版本
     *   /S           静默安装
     *   /currentuser 安装到当前用户目录
     *   --force-run  静默安装完成后自动启动新版本
     * 安装器会等旧进程退出后再替换文件，因此这里只需启动安装器并尽快退出。
     */
    state.installing = true;
    emitProgress({ phase: 'install', percent: 100 });
    const child = spawn(dl.file, ['--updated', '/S', '/currentuser', '--force-run'], {
      detached: true, stdio: 'ignore', windowsHide: true
    });
    child.on('error', (e) => {
      state.installing = false;
      addLogSafe('[UPDATE] Launch installer failed: ' + String((e && e.message) || e));
    });
    child.unref();
    setTimeout(() => {
      try {
        if (typeof state.hooks.quit === 'function') state.hooks.quit();
        else app.quit();
      } catch { try { app.quit(); } catch { /* 忽略 */ } }
    }, 500);
    return { ok: true, installing: true };
  } catch (e) {
    state.installing = false;
    return { ok: false, code: 'INSTALL', error: '启动更新安装失败：' + String((e && e.message) || e || '未知错误') };
  }
}

module.exports = { init, check, download, install, normalizeBase, parseVersion, compareVersion, manifestName, _state: state };
