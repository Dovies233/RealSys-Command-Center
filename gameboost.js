'use strict';
/* ============================================================
   游戏识别 + 逐游戏优化配置（2.0.3 精准识别）
   识别来源（全部只读，且每条结果都校验主程序真实存在）：
     · Steam：libraryfolders.vdf + appmanifest_*.acf 的正式名称与安装目录
     · Epic Games：已安装清单 .item 的 DisplayName / InstallLocation / LaunchExecutable
     · WeGame：形如 “游戏名(数字ID)” 的安装目录
     · 网易发烧游戏：X:\FeverApps\<游戏代码>
     · 库洛游戏：Wuthering Waves / Punishing Gray Raven
     · 注册表卸载项：仅保留 InstallLocation / DisplayIcon / UninstallString 能定位到真实 exe 的项
     · NVIDIA DRS 记录：仅作兜底，文件已不存在的历史记录一律丢弃
   校验规则：主程序必须存在于磁盘；路径统一用真实大小写；同一 exe 只保留一条记录。
   优化配置：每款游戏一份，存 userData/gameboost-profiles.json
   ============================================================ */
const { execFile } = require('child_process');
const { PS_EXE } = require('./wincompat');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CFG = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'RealSys', 'gameboost-profiles.json'
);

/* ---------- 游戏中文名对照（exe 名 / 目录名 → 中文） ---------- */
const CN = {
  'Grand Theft Auto V Enhanced': 'GTA V 增强版', 'Grand Theft Auto V': 'GTA V',
  'Call of Duty HQ': '使命召唤总部', 'Call of Duty': '使命召唤总部', 'Call of Duty®': '使命召唤总部',
  'Warframe': '星际战甲', 'Diablo IV': '暗黑破坏神 4',
  'wallpaper_engine': 'Wallpaper Engine', 'PBZ': '其他游戏', 'Epic Games Launcher': 'Epic 启动器',
  'steam': 'Steam 客户端', 'League of Legends': '英雄联盟', 'VALORANT': '无畏契约',
  'wuthering waves': '鸣潮', 'Wuthering Waves': '鸣潮', 'Endfield': '明日方舟：终末地',
  'arknights': '明日方舟', 'Genshin Impact': '原神', 'Honkai Star Rail': '崩坏：星穹铁道',
  'Zenless Zone Zero': '绝区零', 'Apex': 'Apex 英雄', 'PUBG': '绝地求生',
  'cs2': '反恐精英 2', 'Counter-Strike Global Offensive': 'CS:GO', 'Dota 2': 'DOTA 2',
  'Overwatch': '守望先锋', 'Fortnite': '堡垒之夜', 'Minecraft': '我的世界',
  'Cyberpunk 2077': '赛博朋克 2077', 'EldenRing': '艾尔登法环', 'Black Myth Wukong': '黑神话：悟空',
  'Hogwarts Legacy': '霍格沃茨之遗', 'Baldur': '博德之门 3', 'Alan Wake 2': '心灵杀手 2',
  'Street Fighter 6': '街头霸王 6', 'Tekken': '铁拳 8', 'The Finals': 'THE FINALS',
  'delta': '三角洲行动', 'DeltaForce': '三角洲行动', 'oncehuman': '七日世界',
  'Lost Light': 'Lost Light', 'Matrix': '矩阵：零日危机',
  'gta5_enhanced': 'GTA V 增强版', 'gta5': 'GTA V',
  'midnightghosthunt-win64-shipping': '午夜幽灵猎手', 'monsterhunterworld': '怪物猎人：世界',
  'cyberpunk2077': '赛博朋克 2077', 'csgo': 'CS:GO', 'uagame': 'UAGame',
  'cod22-cod': '使命召唤 22', 'cod23-cod': '使命召唤 23', 'cod25-cod': '使命召唤 25', 'cod26-cod': '使命召唤 26',
  'mingrizhihou': '明日之后', 'mrzh': '明日之后', 'PGR': '战双帕弥什', 'PioneerGame': '弧光猎人',
  'YiRenZhiXia': '异人之下', 'VALORANT-Win64-Shipping': '无畏契约'
};
const normKey = (s) => String(s || '')
  .replace(/[®™©]/g, '')
  .toLowerCase()
  .replace(/[\s\-_:：·.,!?'"()（）\[\]【】]/g, '');

const cnName = (name) => {
  if (!name) return name;
  const k = String(name).replace(/\.exe$/i, '').trim();
  if (CN[k]) return CN[k];
  const nk = normKey(k);
  for (const key of Object.keys(CN)) {
    if (normKey(key) === nk) return CN[key];
  }
  for (const key of Object.keys(CN)) {
    const ck = normKey(key);
    if (ck.length >= 5 && nk.length >= ck.length && nk.includes(ck)) return CN[key];
  }
  return name;
};

/* ---------- 优化项定义：对应 NVIDIA App 的逐游戏设置 ---------- */
const SETTINGS = [
  { id: 'power', group: 'drivers', label: '电源管理模式', nvidia: '电源管理模式',
    options: ['使用 3D 应用程序设置', '最佳功率', '自适应', '最高性能优先'], recommend: '最高性能优先',
    note: '游戏时显卡保持高频，帧率更稳；耗电略增。笔记本建议插电时再用。' },
  { id: 'vsync', group: 'ingame', label: '垂直同步', nvidia: '垂直同步',
    options: ['使用 3D 应用程序设置', '开', '关', '自适应', '半刷新率'], recommend: '关',
    note: '追求低延迟建议关；画面撕裂明显再开启或使用 G-SYNC。' },
  { id: 'maxfps', group: 'drivers', label: '最高帧率设置', nvidia: '最高帧率设置',
    options: ['关', '60 fps', '120 fps', '144 fps', '240 fps'], recommend: '关',
    note: '一般交给游戏内设置；渲染类任务可限帧降温。' },
  { id: 'aniso', group: 'ingame', label: '各向异性过滤', nvidia: '各向异性过滤',
    options: ['使用 3D 应用程序设置', '2x', '4x', '8x', '16x'], recommend: '16x',
    note: '提升斜角地面纹理清晰度，现代显卡几乎无性能损失。' },
  { id: 'aa', group: 'ingame', label: '平滑处理 / MSAA', nvidia: '平滑处理 - 模式',
    options: ['使用 3D 应用程序设置', '关', '2x', '4x', '8x'], recommend: '4x',
    note: '抗锯齿；若游戏内已开 DLSS/FSR，此处建议关，避免重复。' },
  { id: 'lowlatency', group: 'drivers', label: '低延迟模式', nvidia: '低延迟模式',
    options: ['关', '开', '超高'], recommend: '开',
    note: '降低渲染队列延迟，竞技游戏收益明显。' },
  { id: 'gdi', group: 'drivers', label: 'OpenGL GDI 兼容性', nvidia: 'OpenGL GDI 兼容性',
    options: ['自动', '高性能', '兼容'], recommend: '自动',
    note: '老程序画面异常再改；一般保持自动。' },
  { id: 'rtxdlss', group: 'drivers', label: 'DLSS 模型预设', nvidia: 'DLSS 优设 - 模型预设',
    options: ['使用 3D 应用程序设置', '性能', '平衡', '质量', 'DLAA'], recommend: '质量',
    note: '支持 DLSS 的游戏生效；追求画质选质量，追求帧数选性能。' },
  { id: 'batteryboost', group: 'drivers', label: 'BatteryBoost（电池续航）', nvidia: 'BatteryBoost',
    options: ['使用 3D 应用程序设置', '开', '关'], recommend: '关',
    note: '笔记本用电池时限制帧率省电；想要满帧就关掉。' },
  { id: 'cuda', group: 'drivers', label: 'CUDA 内核回退', nvidia: 'CUDA 内核回退',
    options: ['优先回退', '优先不回退'], recommend: '优先不回退',
    note: '涉及 CUDA 计算的软件；纯游戏保持默认即可。' },
  { id: 'dscale', group: 'drivers', label: '图像缩放', nvidia: '图像缩放',
    options: ['关', '开'], recommend: '使用 3D 应用程序设置',
    note: '非原生分辨率下锐化；跟随游戏设置即可。' },
  { id: 'monitor', group: 'drivers', label: '监视器技术', nvidia: '监视器技术',
    options: ['关', 'G-SYNC', 'G-SYNC 兼容'], recommend: '使用 3D 应用程序设置',
    note: '显示器支持 G-SYNC 时开启可消除撕裂且低延迟。' }
];

function execPS(script, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script
    ], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

function readCfg() {
  try { return JSON.parse(fs.readFileSync(CFG, 'utf8') || '{}'); }
  catch { return {}; }
}
function writeCfg(c) {
  fs.mkdirSync(path.dirname(CFG), { recursive: true });
  fs.writeFileSync(CFG, JSON.stringify(c, null, 2), 'utf8');
}

/* ---------- 通用：路径校验与真实大小写 ---------- */
function realPath(p) {
  if (!p) return '';
  try {
    const r = fs.realpathSync.native(String(p));
    return fs.existsSync(r) ? r : '';
  } catch { return ''; }
}
function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/* ---------- 通用：固定磁盘列表 + 查找游戏主程序 ---------- */
function fixedDrives() {
  const out = [];
  for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    try { if (fs.existsSync(c + ':\\')) out.push(c + ':\\'); } catch {}
  }
  return out;
}

const SKIP_DIR = /^(engine|tcls|wegamelauncher|anticheatexpert|ace|tqm64|wesight|tools|diagnosetool|proxy|cross|rail_files|rail_user_data|launcher|launcherdownload|launcherdownloadconfig|thirdparty|redist|redistributables?|__installer|installer|support|docs?|manual|logs?|cache|temp|crashsightlog|documents|res|data|config|locales|swiftshader|ffmpeg_x64|voice_cache|webviewsupport.*|cclive_bin|cc_bin|ccmini|unicompactview|msdk|kr_game_cache|cut|qbblinktrial|easyanticheat|battleye|eac|_commonredist|crashreporter|crashreportclient|symbols|debug|pdb|sdk|samples|shaders?|movies?|textures?)$/i;
const SKIP_EXE = /(uninst|uninstall|卸载|crash|report|bugreport|helper|assistant|setup|installer|update|updater|repair|redist|vc_redist|dxsetup|dxwebsetup|oal|launcher|webview|webviewrender|msdk|tiny|gpu_detect|startup_runner|enc\.exe|coscli|cosupload|benchmark|service|proxy|checker|finder|telemetry|overlay|recorder|ffmpeg|ffprobe|obs|cut-cli|bsdiff|patch|repair|bootstrapper|broker|attestation|downloader|cleaner|wizard|crashhandler|crashsender|diagnos|订阅|转换)/i;

/* 精准选取主程序：跳过工具/安装器/崩溃上报，优先名字与游戏名相符且体积最大的 exe */
function findMainExe(root, hintName) {
  if (!root || !isDir(root)) return '';
  const hint = normKey(hintName || path.basename(root));
  let best = '', bestScore = -1;
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (!SKIP_DIR.test(it.name)) walk(p, depth + 1);
      } else if (it.isFile() && /\.exe$/i.test(it.name) && !SKIP_EXE.test(it.name)) {
        let size = 0;
        try { size = fs.statSync(p).size; } catch {}
        if (size < 4096) continue;
        const bn = normKey(it.name.replace(/\.exe$/i, ''));
        let score = Math.log10(size + 1);
        if (hint && bn.length >= 3 && (bn === hint || (bn.length >= 4 && hint.includes(bn)) || (hint.length >= 4 && bn.includes(hint)))) score += 6;
        if (/(launcher|start|boot|play|loader|setup|config|repair)/i.test(it.name)) score -= 4;
        if (score > bestScore) { bestScore = score; best = p; }
      }
    }
  };
  walk(root, 0);
  return best ? realPath(best) : '';
}

/* ---------- Steam：VDF 库路径 + appmanifest 清单 ---------- */
function steamLibraries() {
  const libs = [];
  const add = (p) => {
    if (!p) return;
    const v = String(p).replace(/\\\\/g, '\\').replace(/[\\/]+$/, '');
    if (!libs.some(x => x.toLowerCase() === v.toLowerCase()) && isDir(v)) libs.push(v);
  };
  const roots = [
    path.join(process.env.ProgramFilesX86 || 'C:\\Program Files (x86)', 'Steam'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Steam'),
    'C:\\Steam'
  ];
  for (const r of roots) {
    const vdf = path.join(r, 'steamapps', 'libraryfolders.vdf');
    if (!fs.existsSync(vdf)) continue;
    try {
      const t = fs.readFileSync(vdf, 'utf8');
      const re = /"path"\s+"([^"]+)"/g;
      let m;
      while ((m = re.exec(t))) add(m[1].replace(/\\\\/g, '\\'));
    } catch {}
    add(path.join(r, 'steamapps'));
  }
  for (const drv of fixedDrives()) {
    for (const p of [path.join(drv, 'SteamLibrary'), path.join(drv, 'Steam'), path.join(drv, 'Steam', 'steamapps')]) {
      if (isDir(path.join(p, 'steamapps')) || isDir(path.join(p, 'common'))) add(p);
    }
  }
  return libs;
}
function readAcf(file) {
  const t = fs.readFileSync(file, 'utf8');
  const g = (k) => { const m = t.match(new RegExp('"' + k + '"\\s+"([^"]*)"')); return m ? m[1] : ''; };
  return { appid: g('appid'), name: g('name'), installdir: g('installdir'), state: g('StateFlags') };
}
const STEAM_SKIP = /^(PBZ|platform|Steamworks Shared|Steam Controller Configs|Steam Client|Microsoft GameInput|Rockstar Games SDK|Wallpaper Engine|wallpaper_engine|gameloader|start_protected_game|uagame)$/i;
function steamGames() {
  const out = [];
  const handled = new Set();
  for (const lib of steamLibraries()) {
    const sa = path.basename(lib).toLowerCase() === 'steamapps' ? lib : path.join(lib, 'steamapps');
    const common = path.join(sa, 'common');
    if (!isDir(common)) continue;
    let manifests = [];
    try { manifests = fs.readdirSync(sa).filter(f => /^appmanifest_\d+\.acf$/i.test(f)); } catch {}
    for (const f of manifests) {
      let acf;
      try { acf = readAcf(path.join(sa, f)); } catch { continue; }
      if (!acf.installdir) continue;
      const dir = path.join(common, acf.installdir);
      if (!isDir(dir)) continue;
      const dk = dir.toLowerCase();
      if (handled.has(dk)) continue;
      handled.add(dk);
      const rawName = String(acf.name || acf.installdir).replace(/[®™]/g, '').trim();
      if (STEAM_SKIP.test(rawName) || STEAM_SKIP.test(acf.installdir) || NON_GAME.test(rawName)) continue;
      const realDir = realPath(dir) || dir;
      const exe = findMainExe(realDir, rawName + ' ' + acf.installdir);
      if (!exe) continue; // 目录存在但主程序缺失（未下完/残留）不计入
      out.push({ name: rawName, exe, source: 'Steam', dir: realDir, appid: String(acf.appid || '') });
    }
    // 清单缺失的库目录兜底（必须能定位到真实主程序）
    let dirs = [];
    try { dirs = fs.readdirSync(common, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
    for (const d of dirs) {
      const dir = path.join(common, d.name);
      if (handled.has(dir.toLowerCase())) continue;
      if (STEAM_SKIP.test(d.name) || NON_GAME.test(d.name)) continue;
      const realDir = realPath(dir) || dir;
      const exe = findMainExe(realDir, d.name);
      if (!exe) continue;
      out.push({ name: d.name, exe, source: 'Steam', dir: realDir });
    }
  }
  return out;
}

/* ---------- Epic Games：.item 清单里的 LaunchExecutable ---------- */
function epicGames() {
  const out = [];
  const roots = [
    path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'),
    path.join(process.env.LOCALAPPDATA || '', 'EpicGamesLauncher', 'Saved', 'Config', 'Windows')
  ];
  for (const r of roots) {
    if (!r || !isDir(r)) continue;
    const files = [];
    try {
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else if (/\.item$/i.test(e.name)) files.push(p);
        }
      };
      walk(r);
    } catch {}
    for (const f of files) {
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (!j.DisplayName || !j.InstallLocation) continue;
        const dir = realPath(j.InstallLocation);
        if (!dir || !isDir(dir)) continue;
        let exe = '';
        if (j.LaunchExecutable) {
          const cand = path.join(dir, String(j.LaunchExecutable).replace(/\//g, '\\'));
          exe = realPath(cand);
        }
        if (!exe) exe = findMainExe(dir, j.DisplayName);
        if (!exe) continue;
        out.push({ name: j.DisplayName, exe, source: 'Epic', dir });
      } catch {}
    }
  }
  return out;
}

/* ---------- WeGame：安装目录形如 “游戏名(2002271)”，含 TCLS / WeGameLauncher ---------- */
function wegameGames() {
  const out = [];
  for (const drv of fixedDrives()) {
    for (const base of [drv, path.join(drv, 'WeGameApps')]) {
      let dirs = [];
      try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { continue; }
      for (const d of dirs) {
        const m = d.name.match(/^(.+?)\s*\((\d{5,})\)$/);
        if (!m) continue;
        const dir = realPath(path.join(base, d.name));
        if (!dir) continue;
        if (!['TCLS', 'WeGameLauncher', 'rail_files'].some(n => fs.existsSync(path.join(dir, n)))) continue;
        const exe = findMainExe(dir, m[1]);
        if (!exe) continue;
        out.push({ name: m[1].trim(), exe, source: 'WeGame', dir });
      }
    }
  }
  return out;
}

/* ---------- 网易发烧游戏：X:\FeverApps\<游戏代码> ---------- */
function feverGames() {
  const out = [];
  const codeName = { mrzh: '明日之后', QRSJ: '七日世界' };
  for (const drv of fixedDrives()) {
    const base = path.join(drv, 'FeverApps');
    if (!isDir(base)) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { continue; }
    for (const d of dirs) {
      if (/网易启动器|^\./i.test(d.name)) continue;
      const dir = realPath(path.join(base, d.name));
      if (!dir) continue;
      let name = codeName[d.name] || '';
      const exe = findMainExe(dir, name || d.name);
      if (!exe) continue;
      if (!name) {
        const bn = path.basename(exe, '.exe');
        name = /[\u4e00-\u9fa5]/.test(bn) ? bn : (cnName(d.name) || d.name);
      }
      out.push({ name, exe, source: '网易', dir });
    }
  }
  return out;
}

/* ---------- 库洛游戏：Wuthering Waves（鸣潮）/ Punishing Gray Raven（战双帕弥什） ---------- */
function kuroGames() {
  const out = [];
  const match = (dirName) => {
    if (/^(Wuthering Waves|鸣潮)$/i.test(dirName)) return '鸣潮';
    if (/^(Punishing Gray Raven|战双帕弥什)$/i.test(dirName)) return '战双帕弥什';
    return '';
  };
  for (const drv of fixedDrives()) {
    let dirs = [];
    try { dirs = fs.readdirSync(drv, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { continue; }
    for (const d of dirs) {
      const dir = realPath(path.join(drv, d.name));
      if (!dir) continue;
      let name = match(d.name);
      if (name) {
        const exe = findMainExe(dir, name);
        if (exe) out.push({ name, exe, source: '库洛', dir });
        continue;
      }
      if (/^(Kuro ?Games|库洛游戏)$/i.test(d.name)) {
        let subs = [];
        try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter(x => x.isDirectory()); } catch {}
        for (const s of subs) {
          const n2 = match(s.name);
          if (!n2) continue;
          const sub = realPath(path.join(dir, s.name));
          if (!sub) continue;
          const exe = findMainExe(sub, n2);
          if (exe) out.push({ name: n2, exe, source: '库洛', dir: sub });
        }
      }
    }
  }
  return out;
}

/* ---------- NVIDIA DRS 记录：仅兜底，且 exe 必须真实存在 ---------- */
function nvidiaGames() {
  const out = [];
  const f = path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'NVIDIA Corporation', 'Drs', 'nvAppTimestamps');
  if (!fs.existsSync(f)) return out;
  const seen = new Set();
  try {
    const txt = fs.readFileSync(f, 'utf16le');
    const re = /[a-zA-Z]:[\\/][^\x00:*?"<>|\r\n]{4,180}\.exe/g;
    let m;
    while ((m = re.exec(txt))) {
      const raw = m[0].replace(/\//g, '\\');
      // 平台库内的游戏由对应平台扫描负责，避免小写旧路径覆盖正式名称
      if (/\\(steamapps|epic games|wegameapps|feverapps|rail_files)\\/i.test(raw)) continue;
      const rp = realPath(raw);
      if (!rp) continue; // 文件已不存在 = 历史记录，丢弃
      // 排除用户目录 / 工具目录 / 代理 / 启动器，只保留像独立安装的游戏
      if (/\\(appdata|program files|program files \(x86\)|programdata|windows|github开源项目|uu远程|dingding|proxy|feverapps|rail_user_data)\\/i.test(rp)) continue;
      const key = rp.toLowerCase();
      if (seen.has(key)) continue;
      const bn = path.basename(rp, '.exe');
      const nb = bn.toLowerCase();
      const KNOWN_GAME_EXE = /(^|[^a-z0-9])(gta ?v?|warframe|diablo ?iv|call of duty|cod\d*|valorant|league of legends|wuthering waves|endfield|arknights|elden ?ring|csgo|cs2|dota ?2|apex legends|pubg|fortnite|minecraft|cyberpunk ?2077|hogwarts legacy|baldur'?s? gate|alan ?wake|street fighter|tekken|the finals|delta ?force|once ?human|black myth|wukong|monster hunter|resident evil|persona\d?|kingdom come|zelda|mario|overwatch|destiny ?2|path of exile|lost light|medal of honor|hunt showdown)([^a-z0-9]|$)/i;
      if (!KNOWN_GAME_EXE.test(nb)) continue;
      if (/(launcher|crash|report|checker|finder|secure|attestation|setup|uninstall|helper|browser|cloudmusic|dxfunc|redistributable|overlay|telemetry|update|service|tool|installer|web|env|loader|manager|proxy|viewer)/i.test(nb)) continue;
      seen.add(key);
      out.push({ name: bn, exe: rp, source: 'NVIDIA', dir: path.dirname(rp) });
    }
  } catch {}
  return out;
}

/* ---------- 注册表卸载项 ---------- */
async function registryGames() {
  const script = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    '$ErrorActionPreference="SilentlyContinue"',
    '$p=@("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*")',
    '$kw="游戏|Game|Steam|Epic|Riot|Warframe|Diablo|Call of Duty|Grand Theft|VALORANT|League of Legends|Wuthering|鸣潮|无畏|英雄联盟|Genshin|Honkai|Zenless|战双|明日|三角洲|七日世界|WeGame|Tencent|Kuro|库洛|弧光|异人|网易发烧|地下城|穿越火线|永劫|逆水寒|EA app|EA Desktop|Ubisoft Connect|Rockstar Games Launcher|Battle\\.net|GOG Galaxy|鹰角启动器|米哈游启动器|HoYoPlay|网易发烧游戏|完美世界竞技平台|5E对战平台"',
    '$o=@()',
    'foreach($x in $p){',
    ' foreach($u in (Get-ItemProperty $x)){',
    '  if($u.DisplayName -and ($u.DisplayName -match $kw)){',
    '   $o+=@{name=[string]$u.DisplayName;exe=[string]$u.DisplayIcon;source="注册表";dir=[string]$u.InstallLocation;uninst=[string]$u.UninstallString}',
    '  }',
    ' }',
    '}',
    '$o|ConvertTo-Json -Depth 3 -Compress'
  ].join('\r\n');
  try {
    const out = await execPS(script, 30000);
    const m = out.match(/\[[\s\S]*\]/);
    if (!m) return [];
    const j = JSON.parse(m[0]);
    return Array.isArray(j) ? j : [j];
  } catch { return []; }
}

const NON_GAME = /^(WeGame|Steam|Steam Client|Epic Games Launcher|EA app|Ubisoft Connect|Rockstar Games Launcher.*|REDlauncher|网易发烧游戏|网易邮箱大师|网易云音乐|鹰角启动器|小黑盒|Battle\.?net|战网|GOG Galaxy|米哈游启动器|HoYoPlay|库洛启动器|完美世界竞技平台|5E对战平台|Wallpaper Engine.*|wallpaper_engine|.*Launcher.*|英特尔|Intel|NVIDIA.*)$/i;

/* ---------- 游戏启动器识别（只读，校验 exe 真实存在） ----------
   覆盖常见平台启动器；每个启动器只保留一条，优先取注册表卸载项给出的真实程序。 */
function expandEnvPath(p) {
  return String(p || '').replace(/%([^%]+)%/g, (m, k) => {
    if (process.env[k] != null) return process.env[k];
    const hit = Object.keys(process.env).find((x) => x.toLowerCase() === k.toLowerCase());
    return hit ? process.env[hit] : m;
  });
}
const LAUNCHER_RULES = [
  { key: 'steam', name: 'Steam', match: /^Steam(\s+Client)?$/i, exes: ['steam.exe'],
    paths: ['%ProgramFiles(x86)%\\Steam\\steam.exe', '%ProgramFiles%\\Steam\\steam.exe', '%SystemDrive%\\Steam\\steam.exe'],
    drivePaths: ['Steam\\steam.exe'] },
  { key: 'epic', name: 'Epic Games 启动器', match: /^Epic Games Launcher$/i, exes: ['EpicGamesLauncher.exe'],
    paths: ['%LOCALAPPDATA%\\Epic Games\\Launcher\\EpicGamesLauncher.exe', '%ProgramFiles(x86)%\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe', '%ProgramFiles%\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe'],
    drivePaths: ['Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe', 'Epic Games Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe'] },
  { key: 'wegame', name: 'WeGame', match: /^WeGame$/i, exes: ['wegame.exe'],
    paths: ['%ProgramFiles%\\Tencent\\WeGame\\wegame.exe', '%ProgramFiles(x86)%\\Tencent\\WeGame\\wegame.exe', '%ProgramFiles%\\WeGame\\wegame.exe', '%ProgramFiles(x86)%\\WeGame\\wegame.exe'],
    drivePaths: ['Program Files\\WeGame\\wegame.exe', 'Program Files (x86)\\Tencent\\WeGame\\wegame.exe', 'Program Files\\Tencent\\WeGame\\wegame.exe', 'WeGame\\wegame.exe', 'Program Files (x86)\\WeGame\\wegame.exe'] },
  { key: 'ea', name: 'EA app', match: /^EA app$|^EA Desktop$/i, exes: ['EAapp.exe', 'EADesktop.exe'],
    paths: ['%ProgramFiles%\\Electronic Arts\\EA Desktop\\EA Desktop\\EAapp.exe', '%ProgramFiles%\\Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe', '%ProgramFiles(x86)%\\Electronic Arts\\EA Desktop\\EA Desktop\\EAapp.exe', '%ProgramFiles(x86)%\\Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe'],
    drivePaths: ['Program Files\\Electronic Arts\\EA Desktop\\EA Desktop\\EAapp.exe', 'Program Files\\Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe'] },
  { key: 'ubisoft', name: 'Ubisoft Connect', match: /^Ubisoft Connect$/i, exes: ['UbisoftConnect.exe', 'upc.exe'],
    paths: ['%ProgramFiles(x86)%\\Ubisoft\\Ubisoft Game Launcher\\UbisoftConnect.exe', '%ProgramFiles%\\Ubisoft\\Ubisoft Game Launcher\\UbisoftConnect.exe'] },
  { key: 'rockstar', name: 'Rockstar Games Launcher', match: /^Rockstar Games Launcher$/i, exes: ['Launcher.exe'],
    paths: ['%ProgramFiles%\\Rockstar Games\\Launcher\\Launcher.exe', '%ProgramFiles(x86)%\\Rockstar Games\\Launcher\\Launcher.exe'],
    drivePaths: ['Rockstar Games\\Launcher\\Launcher.exe'] },
  { key: 'battlenet', name: '战网', match: /^Battle\.net$|^战网$/i, exes: ['Battle.net.exe'],
    paths: ['%ProgramFiles(x86)%\\Battle.net\\Battle.net.exe', '%ProgramFiles%\\Battle.net\\Battle.net.exe'] },
  { key: 'gog', name: 'GOG Galaxy', match: /^GOG Galaxy$/i, exes: ['GalaxyClient.exe'],
    paths: ['%ProgramFiles(x86)%\\GOG Galaxy\\GalaxyClient.exe', '%ProgramFiles%\\GOG Galaxy\\GalaxyClient.exe'] },
  { key: 'hoyoplay', name: '米哈游启动器', match: /HoYoPlay|米哈游启动器|miHoYo Launcher/i, exes: ['HoYoPlay.exe', 'launcher.exe'],
    paths: ['%ProgramFiles%\\HoYoPlay\\HoYoPlay.exe', '%ProgramFiles(x86)%\\HoYoPlay\\HoYoPlay.exe', '%ProgramFiles%\\miHoYo Launcher\\launcher.exe'] },
  { key: 'hypergryph', name: '鹰角启动器', match: /鹰角启动器|Hypergryph Launcher/i, exes: ['Launcher.exe'],
    paths: ['%ProgramFiles%\\Hypergryph Launcher\\Launcher.exe'],
    drivePaths: ['鹰角启动器\\Hypergryph Launcher\\Launcher.exe', 'Hypergryph Launcher\\Launcher.exe'] },
  { key: 'kuro', name: '库洛启动器', match: /库洛启动器|Kuro Games Launcher|KuroLauncher/i, exes: ['KuroGamesLauncher.exe', 'Launcher.exe'],
    paths: ['%ProgramFiles%\\Kuro Games\\KuroGamesLauncher\\KuroGamesLauncher.exe'],
    drivePaths: ['Kuro Games\\KuroGamesLauncher\\KuroGamesLauncher.exe', '库洛启动器\\Launcher.exe'] },
  { key: 'netease', name: '网易发烧游戏', match: /^网易发烧游戏$|Fever Games/i, exes: ['FeverGamesLauncher.exe'],
    paths: ['%ProgramFiles%\\FeverGames\\FeverGamesLauncher.exe', '%ProgramFiles(x86)%\\FeverGames\\FeverGamesLauncher.exe'],
    drivePaths: ['FeverApps\\网易启动器\\FeverGames\\FeverGamesLauncher.exe'] },
  { key: 'pwa', name: '完美世界竞技平台', match: /完美世界竞技平台|Perfect World Arena/i, exes: ['PerfectWorldArena.exe', 'pwa.exe'],
    paths: ['%ProgramFiles%\\Perfect World Arena\\PerfectWorldArena.exe', '%ProgramFiles(x86)%\\Perfect World Arena\\PerfectWorldArena.exe'],
    drivePaths: ['Perfect World Arena\\PerfectWorldArena.exe'] },
  { key: '5e', name: '5E对战平台', match: /^5E对战平台$|^5EPlay$/i, exes: ['5EPlay.exe', '5E.exe'],
    paths: ['%ProgramFiles%\\5EPlay\\5EPlay.exe', '%ProgramFiles(x86)%\\5EPlay\\5EPlay.exe'],
    drivePaths: ['5EPlay\\5EPlay.exe'] }
];
function launcherCandidates(rule, regs) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    if (!p) return;
    const s = String(p).trim().replace(/,\s*-?\d+$/, '').trim().replace(/^"|"$/g, '');
    if (!/\.exe$/i.test(s)) return;
    if (/^[a-z]:[\\/]/i.test(s) === false && s.indexOf('%') < 0) return;
    const rp = realPath(expandEnvPath(s));
    if (!rp) return;
    const k = rp.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(rp);
  };
  for (const e of regs || []) {
    if (!e || !rule.match.test(String(e.name || '').trim())) continue;
    const icon = String(e.exe || '').replace(/,\s*-?\d+$/, '').trim().replace(/^"|"$/g, '');
    if (/\.exe$/i.test(icon) && !/(uninst|卸载|setup|install|crash|report|updater|update)/i.test(path.basename(icon))) add(icon);
    const dirs = [];
    if (e.dir && isDir(e.dir)) dirs.push(e.dir);
    if (icon && /\.exe$/i.test(icon)) dirs.push(path.dirname(icon));
    for (const d of dirs) for (const n of rule.exes || []) add(path.join(d, n));
  }
  for (const p of rule.paths || []) add(p);
  for (const drv of fixedDrives()) for (const rel of rule.drivePaths || []) add(path.join(drv, rel));
  return out;
}
function launchers(regs) {
  const out = [];
  const seen = new Set();
  for (const rule of LAUNCHER_RULES) {
    const exe = launcherCandidates(rule, regs)[0] || '';
    if (!exe) continue;
    const k = exe.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      id: 'ln_' + rule.key, name: rule.name, rawName: rule.name, exe,
      dir: realPath(path.dirname(exe)) || path.dirname(exe),
      source: '游戏启动器', kind: 'launcher', appid: '', configured: false, icon: ''
    });
  }
  return out;
}
function cleanUninstExe(s) {
  const t = String(s || '').trim();
  const m = t.match(/^"([^"]+\.exe)"/i) || t.match(/^(.+?\.exe)/i);
  return m ? m[1] : '';
}
function resolveRegistry(g) {
  const name = String(g.name || '').trim();
  const uninst = String(g.uninst || '');
  if (!name || NON_GAME.test(name)) return null;
  if (/^((明日之后|七日世界)|\u660e\u65e5\u4e4b\u540e|\u4e03\u65e5\u4e16\u754c)/.test(name) || /fevergames:\/\//i.test(uninst)) return null; // 由网易发烧扫描统一识别
  if (/steam\.exe|steam:\/\//i.test(uninst) || /steam:\/\//i.test(String(g.exe || ''))) return null; // 由 Steam 扫描统一识别
  const dirs = [];
  if (g.dir && isDir(g.dir)) dirs.push(g.dir);
  if (g.exe && /\.exe$/i.test(g.exe)) dirs.push(path.dirname(String(g.exe).replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '')));
  const ue = cleanUninstExe(uninst);
  if (ue) dirs.push(path.dirname(ue));
  let exe = '';
  for (const d of dirs) {
    if (d && isDir(d)) { exe = findMainExe(d, name); if (exe) break; }
  }
  if (!exe) {
    const rawExe = String(g.exe || '').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '').trim();
    if (rawExe && /\.exe$/i.test(rawExe) && !/(launcher|uninst|卸载|报告|report)/i.test(path.basename(rawExe))) exe = realPath(rawExe);
  }
  if (!exe) return null; // 找不到真实主程序的注册表项不算已安装游戏
  const realDir = dirs.map(d => realPath(d)).find(Boolean) || path.dirname(exe);
  return { name, exe, source: '注册表', dir: realDir };
}

/* ---------- 游戏图标：从游戏安装目录内提取真实图标（优先目录图标文件，其次主程序内嵌图标） ---------- */
const ICON_CACHE = new Map();
function electronApp() {
  try {
    const e = require('electron');
    return e && e.app && typeof e.app.getFileIcon === 'function' ? e.app : null;
  } catch { return null; }
}
function fileToDataUrl(file, maxBytes) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0 || st.size > (maxBytes || 600 * 1024)) return '';
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.ico' ? 'image/x-icon' : ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.svg' ? 'image/svg+xml' : '';
    if (!mime) return '';
    return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
  } catch { return ''; }
}
function localIconFile(game) {
  const root = realPath(game && game.dir);
  if (!root || !isDir(root)) return '';
  const base = path.basename(game.exe || '', '.exe').toLowerCase();
  const cands = [];
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4 && !SKIP_DIR.test(e.name) && !/^(redist|redistributables?|support|docs?|manual|locales|shaders?|movies?|cache|temp|logs?)$/i.test(e.name)) walk(p, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const en = e.name.toLowerCase();
      if (/^(uninstall|unins\d*|卸载)\./i.test(en)) continue;
      const ext = path.extname(en);
      let score = 0;
      if (ext === '.ico') score = 80;
      else if (ext === '.png' && /^(icon|logo|app|game|favicon)[\w.-]*\.png$/i.test(en)) score = 55;
      else continue;
      if (/uninst|卸载|crash|report|del|remove/i.test(en)) continue;
      if (/icon|logo|app|game|avatar/i.test(en)) score += 15;
      if (base && en.indexOf(base) >= 0) score += 25;
      if (depth === 0) score += 8;
      else if (depth === 1) score += 4;
      else if (depth >= 3) score -= 6;
      let size = 0;
      try { size = fs.statSync(p).size; } catch { continue; }
      if (size > 600 * 1024) continue;
      cands.push({ p, score, size });
    }
  };
  walk(root, 0);
  if (!cands.length) return '';
  cands.sort((a, b) => b.score - a.score || b.size - a.size);
  return cands[0].p;
}
/* Windows 对没有内嵌图标的 exe 会返回系统通用程序图标；用其 PNG 指纹识别并丢弃 */
const GENERIC_EXE_ICON_SHA = '2df0157bdc7a89494fd0e8cb8696dde662035e556947463c2ff644082a97fa0c';
const ICON_EXE_SKIP = /(uninst|uninstall|卸载|crash|report|ffmpeg|web_render|updater|update|setup|install|repair|redist|vc_redist|dxsetup|dxwebsetup|createdump|hpatchz|krinstall|elevated_tracing|msedgewebview2|notification_helper|unitycrashhandler|dxdiag|cef|crashpad|robot|bsdiff|unins\d*)/i;
const PLATFORM_LAUNCHER = /^(fevergameslauncher|wegamelauncher|steam|epicgameslauncher|eagames|ealauncher|ubisoftconnect|rockstargameslauncher|riotclientservices|tencentdl|qq|kurogames|hypergryph).*\.exe$/i;
function exeScore(name, base) {
  const n = String(name || '').toLowerCase();
  let s = 0;
  if (base && n.indexOf(base) >= 0) s += 30;
  if (/launcher|start|main/i.test(n)) s += 10;
  if (/game|play/i.test(n)) s += 6;
  return s;
}
function candidateIconExes(game) {
  const out = [];
  const add = (p) => {
    const rp = realPath(p);
    if (rp && /\.exe$/i.test(rp) && !out.some(x => x.toLowerCase() === rp.toLowerCase())) out.push(rp);
  };
  const base = path.basename(game.exe || '', '.exe').toLowerCase();
  add(game.exe);
  const dirs = [];
  for (const d of [game.dir, path.dirname(game.exe || '')]) {
    if (!d) continue;
    dirs.push(d);
    dirs.push(path.dirname(d));
  }
  const seen = new Set();
  for (const d of dirs) {
    if (!d || !isDir(d)) continue;
    const k = d.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    const exes = ents.filter(e => e.isFile() && /\.exe$/i.test(e.name) && !ICON_EXE_SKIP.test(e.name) && !PLATFORM_LAUNCHER.test(e.name));
    exes.sort((a, b) => exeScore(b.name, base) - exeScore(a.name, base));
    for (const e of exes) add(path.join(d, e.name));
  }
  return out;
}
async function exeIconUrl(exePath, app) {
  if (!exePath || !fs.existsSync(exePath) || !app) return '';
  try {
    const img = await app.getFileIcon(exePath, { size: 'large' });
    if (!img || img.isEmpty()) return '';
    const png = img.toPNG();
    if (!png || !png.length) return '';
    const sha = crypto.createHash('sha256').update(png).digest('hex');
    if (sha === GENERIC_EXE_ICON_SHA) return '';
    return img.toDataURL();
  } catch { return ''; }
}
async function resolveGameIcon(game) {
  const key = ((game.exe || '') + '|' + (game.dir || '')).toLowerCase();
  if (ICON_CACHE.has(key)) return ICON_CACHE.get(key);
  let url = '';
  const app = electronApp();
  // 1) 主程序内嵌图标（排除系统通用程序图标）
  if (game.exe) url = await exeIconUrl(game.exe, app);
  // 2) 游戏目录中的真实图标文件（.ico / icon.png 等）
  if (!url) {
    const f = localIconFile(game);
    if (f) url = fileToDataUrl(f);
  }
  // 3) 同目录其他游戏可执行文件的内嵌图标
  if (!url) {
    for (const exe of candidateIconExes(game)) {
      if (game.exe && exe.toLowerCase() === String(game.exe).toLowerCase()) continue;
      url = await exeIconUrl(exe, app);
      if (url) break;
    }
  }
  ICON_CACHE.set(key, url);
  return url;
}
async function attachGameIcons(games) {
  await Promise.all((games || []).map(async (g) => {
    let icon = '';
    try { icon = await resolveGameIcon(g); } catch {}
    g.icon = icon || '';
  }));
}

const PRIORITY = { Steam: 7, Epic: 6, WeGame: 5, '网易': 4, '库洛': 3, '注册表': 2, NVIDIA: 1 };

let lastScan = null;
let lastScanAt = 0;

async function scan(force) {
  if (!force && lastScan && Date.now() - lastScanAt < 10000) return lastScan;
  const regAll = await registryGames();
  const regs = regAll.map(resolveRegistry).filter(Boolean);
  const raw = [].concat(steamGames(), epicGames(), wegameGames(), feverGames(), kuroGames(), nvidiaGames(), regs);
  // 先按来源可信度排序，再去重合并，保证同一游戏保留最权威来源与真实 exe
  const normalized = [];
  for (const g of raw) {
    const name = String(g.name || '').trim();
    if (!name) continue;
    if (STEAM_SKIP.test(name) || NON_GAME.test(name)) continue;
    const exe = realPath(g.exe);
    if (!exe) continue; // 最终兜底：主程序不存在一律丢弃
    let cn = cnName(name);
    if (/^cod\d+-cod$/i.test(name)) cn = '使命召唤总部';
    if (/^gta5$/i.test(name)) cn = 'GTA V 增强版';
    normalized.push({
      name: cn, rawName: name, exe,
      dir: realPath(g.dir) || path.dirname(exe),
      source: String(g.source || '未知'),
      appid: String(g.appid || ''),
      prio: PRIORITY[String(g.source || '')] || 0
    });
  }
  normalized.sort((a, b) => b.prio - a.prio);
  const seenKey = new Map();
  const seenExe = new Set();
  const games = [];
  for (const g of normalized) {
    const key = normKey(g.name) || g.name.toLowerCase();
    const exeKey = g.exe.toLowerCase();
    if (seenExe.has(exeKey)) continue;
    if (seenKey.has(key)) {
      const old = seenKey.get(key);
      if (!old.dir && g.dir) old.dir = g.dir;
      continue;
    }
    const item = {
      id: Buffer.from(key + '|' + exeKey).toString('base64').slice(0, 24),
      name: g.name, rawName: g.rawName, exe: g.exe, dir: g.dir, source: g.source,
      appid: g.appid || '', configured: false
    };
    seenKey.set(key, item);
    seenExe.add(exeKey);
    games.push(item);
  }
  games.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  const cfg = readCfg();
  games.forEach((g) => { g.configured = Object.prototype.hasOwnProperty.call(cfg, g.id); });
  await attachGameIcons(games);
  const launcherList = launchers(regAll);
  await attachGameIcons(launcherList);
  lastScan = {
    ok: true,
    data: { games, launchers: launcherList, settings: SETTINGS, sources: ['Steam', 'Epic', 'WeGame', '网易', '库洛', '注册表', 'NVIDIA', '启动器'], configured: Object.keys(cfg).length }
  };
  lastScanAt = Date.now();
  return lastScan;
}

/* ============================================================
   云存档检测与本地存档副本清理
   判定原则（只认可验证证据，不做猜测）：
     · Steam：userdata\<账号>\<AppID>\remotecache.vdf 含已同步文件记录，
       或该 AppID 下存在 remote 目录且有文件 → 认定 Steam Cloud 已启用。
     · 可清理对象仅限 Steam Cloud 的本地缓存目录 remote；
       清理时移入回收站（可恢复），且要求 Steam 已完全退出。
     · 非 Steam 平台 / 无同步记录：一律不自动清理，只提示原因。
   ============================================================ */
function steamUserdataRoots() {
  const cands = [
    path.join(process.env.ProgramFilesX86 || 'C:\\Program Files (x86)', 'Steam', 'userdata'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Steam', 'userdata'),
    'C:\\Steam\\userdata'
  ];
  const out = [];
  for (const c of cands) if (isDir(c) && !out.some(x => x.toLowerCase() === c.toLowerCase())) out.push(c);
  return out;
}
function dirStats(dir) {
  let bytes = 0, files = 0;
  const walk = (d) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else if (it.isFile()) { try { bytes += fs.statSync(p).size; files++; } catch {} }
    }
  };
  walk(dir);
  return { bytes, files };
}
function parseRemoteCache(file) {
  try {
    const t = fs.readFileSync(file, 'utf8');
    const entries = [];
    const re = /^\t"([^"]+)"\s*\r?\n\t\{([\s\S]*?)^\t\}/gm;
    let m;
    while ((m = re.exec(t))) {
      const sm = m[2].match(/"size"\s+"(\d+)"/);
      const rm = m[2].match(/"root"\s+"(\d+)"/);
      entries.push({ rel: m[1], size: sm ? Number(sm[1]) || 0 : 0, root: rm ? rm[1] : '' });
    }
    return { entries, bytes: entries.reduce((s, e) => s + e.size, 0) };
  } catch { return { entries: [], bytes: 0 }; }
}
/* 把 remotecache.vdf 中记录的相对路径解析为磁盘上真实存在的本地副本 */
function resolveCloudFiles(entries, extraBases) {
  const bases = [];
  const add = (b) => {
    if (!b || !isDir(b)) return;
    const s = String(b).replace(/[\\/]+$/, '');
    if (!bases.some(x => x.toLowerCase() === s.toLowerCase())) bases.push(s);
  };
  [process.env.LOCALAPPDATA, process.env.APPDATA, path.join(os.homedir(), 'Documents'), path.join(os.homedir(), 'Saved Games'), os.homedir()].forEach(add);
  (extraBases || []).forEach(add);
  const out = [];
  for (const e of entries) {
    const rel = String(e.rel || '').replace(/\//g, '\\');
    if (!rel || rel.includes('..') || path.isAbsolute(rel)) continue;
    for (const b of bases) {
      const p = path.join(b, rel);
      try {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          out.push({ path: realPath(p) || p, bytes: fs.statSync(p).size, kind: 'Steam Cloud 本地副本' });
          break;
        }
      } catch {}
    }
  }
  return out;
}
function listFilesRecursive(dir) {
  const out = [];
  const walk = (d) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else if (it.isFile()) { try { out.push({ path: realPath(p) || p, bytes: fs.statSync(p).size, kind: 'Steam Cloud 本地缓存' }); } catch {} }
    }
  };
  walk(dir);
  return out;
}
function knownLocalSaves(game) {
  // 仅作展示的已知本地存档位置（不是 Steam 云缓存，不自动清理）
  const out = [];
  const docs = path.join(os.homedir(), 'Documents');
  if (/gta\s*v?\s*(增强版|enhanced)/i.test(game.name + ' ' + (game.rawName || ''))) {
    const p = path.join(docs, 'Rockstar Games', 'GTAV Enhanced', 'Profiles');
    if (isDir(p)) { const st = dirStats(p); if (st.files > 0) out.push({ path: p, bytes: st.bytes, files: st.files, kind: '本地单人存档（未被本程序自动清理）' }); }
  }
  return out;
}
function procRunning(name) {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FI', 'IMAGENAME eq ' + name, '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 8000 }, (err, stdout) => {
      resolve(!err && String(stdout || '').toLowerCase().includes(name.toLowerCase()));
    });
  });
}

async function saveInfo(id) {
  const r = await scan();
  const game = (r.data.games || []).find(g => g.id === String(id));
  if (!game) return { ok: false, error: '未找到该游戏，请重新扫描' };
  const base = { id: game.id, name: game.name, source: game.source, appid: game.appid || '' };
  if (game.source === 'Steam' && game.appid) {
    const cacheEntries = [];
    let cloudBytes = 0, hasCache = false;
    const remoteBases = [], remoteDirs = [];
    for (const ud of steamUserdataRoots()) {
      let accts = [];
      try { accts = fs.readdirSync(ud, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch {}
      for (const acct of accts) {
        const dir = path.join(ud, acct, game.appid);
        if (!isDir(dir)) continue;
        const rc = path.join(dir, 'remotecache.vdf');
        if (fs.existsSync(rc)) {
          hasCache = true;
          const p = parseRemoteCache(rc);
          cacheEntries.push.apply(cacheEntries, p.entries);
          cloudBytes += p.bytes;
        }
        const remote = path.join(dir, 'remote');
        if (isDir(remote)) {
          const st = dirStats(remote);
          if (st.files > 0) { remoteDirs.push(realPath(remote) || remote); remoteBases.push(remote); }
        }
      }
    }
    // 本地副本 = remotecache 指向且真实存在的文件 + remote 目录中的文件，按路径去重
    const map = new Map();
    const addFile = (f) => { if (f && f.path) { const k = f.path.toLowerCase(); if (!map.has(k)) map.set(k, f); } };
    resolveCloudFiles(cacheEntries, remoteBases).forEach(addFile);
    for (const rd of remoteDirs) listFilesRecursive(rd).forEach(addFile);
    const localFiles = Array.from(map.values());
    const verified = cacheEntries.length > 0 || remoteDirs.length > 0;
    const localBytes = localFiles.reduce((s, f) => s + (Number(f.bytes) || 0), 0);
    return {
      ok: true,
      data: Object.assign(base, {
        provider: verified ? 'Steam Cloud' : '',
        cloud: verified ? 'verified' : 'none',
        evidence: hasCache ? ('remotecache.vdf 记录 ' + cacheEntries.length + ' 个已同步文件（云端 ' + cloudBytes + ' 字节），本地找到 ' + localFiles.length + ' 个对应副本') : '',
        syncedFiles: cacheEntries.length, cloudBytes,
        localDirs: [], localFiles, localBytes,
        otherSaves: knownLocalSaves(game),
        cleanable: verified && localFiles.length > 0,
        note: verified
          ? (localFiles.length
              ? 'Steam Cloud 有同步记录。清理会把下列本地副本移入回收站，下次启动游戏时 Steam 会从云端重新校验并下载。'
              : 'Steam Cloud 有同步记录，但本地没有保留可清理的存档副本，无需清理。')
          : '未检测到 Steam Cloud 同步记录（可能未开启云同步或该游戏不支持），为避免丢失进度，不会清理本地文件。'
      })
    };
  }
  return {
    ok: true,
    data: Object.assign(base, {
      provider: '', cloud: 'unverified', evidence: '', syncedFiles: 0, cloudBytes: 0,
      localDirs: [], localFiles: [], localBytes: 0, otherSaves: knownLocalSaves(game), cleanable: false,
      note: game.source === 'Steam'
        ? '该游戏未匹配到 Steam AppID，无法验证云存档状态，不会自动清理本地文件。'
        : '该游戏不由 Steam 托管，本程序无法从磁盘验证其云存档是否完整，不会自动清理本地文件。'
    })
  };
}

async function cleanSave(id) {
  const info = await saveInfo(id);
  if (!info.ok) return info;
  const d = info.data;
  if (!d.cleanable) return { ok: false, error: d.note || '该游戏没有可清理的本地云存档副本' };
  if (await procRunning('steam.exe')) return { ok: false, error: '请先完全退出 Steam 再清理，避免 Steam 同时读写存档目录' };
  let freed = 0, count = 0;
  const psHead = ["$ErrorActionPreference='Stop'", 'Add-Type -AssemblyName Microsoft.VisualBasic'].join('\r\n');
  // 目录型缓存（Steam userdata\<账号>\<AppID>\remote）整目录移入回收站
  for (const dir of d.localDirs || []) {
    const p = String(dir.path || '');
    if (!/\\userdata\\[^\\]+\\\d+\\remote$/i.test(p) || !isDir(p)) return { ok: false, error: '存档路径校验失败，已中止清理' };
    const script = psHead + '\r\n' + "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('" + p.replace(/'/g, "''") + "',[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)";
    try { await execPS(script, 30000); } catch (e) { return { ok: false, error: '移入回收站失败：' + String((e && e.message) || e) }; }
    if (isDir(p)) return { ok: false, error: '目录仍存在，清理未完成：' + p };
    freed += Number(dir.bytes) || 0; count++;
  }
  // 文件型缓存（remotecache 记录对应的本地副本）逐个移入回收站
  for (const f of d.localFiles || []) {
    const p = String(f.path || '');
    let st = null;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (!st || !st.isFile() || st.isSymbolicLink()) continue;
    // 仅处理由 saveInfo 从 remotecache.vdf / remote 目录实时解析出的文件，拒绝符号链接与目录
    const before = st.size;
    const script = psHead + '\r\n' + "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('" + p.replace(/'/g, "''") + "',[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)";
    try { await execPS(script, 30000); } catch (e) { return { ok: false, error: '移入回收站失败：' + String((e && e.message) || e) }; }
    if (fs.existsSync(p)) return { ok: false, error: '文件仍存在，清理未完成：' + p };
    freed += before; count++;
  }
  if (!count) return { ok: false, error: '没有找到可移入回收站的本地云存档副本' };
  return {
    ok: true,
    data: { count, freed, message: '已把 ' + count + ' 个本地云存档副本移入回收站（' + freed + ' 字节）。清空回收站后释放磁盘空间；下次启动游戏时 Steam 会从云端重新校验并下载。' }
  };
}

/* 读取某款游戏的优化配置（无则用推荐值） */
function getProfile(id) {
  const cfg = readCfg();
  const values = {};
  SETTINGS.forEach((s) => { values[s.id] = s.recommend; });
  if (cfg[id] && cfg[id].values) Object.assign(values, cfg[id].values);
  return { ok: true, data: { id, values, configured: !!cfg[id], updated: cfg[id] && cfg[id].updated } };
}

/* 保存配置 */
function setProfile(id, values) {
  if (!id || !values || typeof values !== 'object') return { ok: false, error: '参数不完整' };
  const cfg = readCfg();
  const clean = {};
  SETTINGS.forEach((s) => {
    if (values[s.id] != null && s.options.includes(String(values[s.id]))) clean[s.id] = String(values[s.id]);
  });
  cfg[id] = { values: clean, updated: new Date().toISOString() };
  writeCfg(cfg);
  return { ok: true, data: { id, values: clean, updated: cfg[id].updated } };
}

/* 生成待套用清单（文本），供用户对照 NVIDIA App 手动设置或留档 */
function exportPlan(id, values, gameName) {
  const cfg = readCfg();
  const v = values || (cfg[id] && cfg[id].values) || {};
  const lines = [
    'RealSys 游戏优化方案 · ' + (gameName || id),
    '生成时间：' + new Date().toLocaleString('zh-CN'),
    '',
    '在 NVIDIA App → 程序 → 选中游戏 → 逐项设为下列值：',
    '────────────────────────────────'
  ];
  ['ingame', 'drivers'].forEach((grp) => {
    lines.push(grp === 'ingame' ? '【游戏内设置】' : '【驱动程序设置】');
    SETTINGS.filter((s) => s.group === grp).forEach((s) => {
      const val = v[s.id] || s.recommend;
      lines.push('  ' + s.nvidia + '：' + val + '   （推荐：' + s.recommend + '）');
    });
    lines.push('');
  });
  lines.push('说明：本清单由 RealSys 生成，设置需你在此游戏的 NVIDIA App 页面中套用。');
  return { ok: true, text: lines.join('\n') };
}

/* 汇总所有“已验证云存档且本地存在可清理副本”的游戏，供优化中心统一展示 */
async function listCleanableSaves() {
  const r = await scan();
  const games = (r && r.data && r.data.games) || [];
  const results = await Promise.all(games.map(async (g) => {
    try {
      const s = await saveInfo(g.id);
      if (s && s.ok && s.data && s.data.cleanable) {
        return {
          id: g.id, name: g.name, source: g.source,
          bytes: Number(s.data.localBytes) || 0,
          files: (s.data.localFiles || []).length,
          dirs: (s.data.localDirs || []).length,
          evidence: s.data.evidence || '', note: s.data.note || ''
        };
      }
    } catch {}
    return null;
  }));
  const items = results.filter(Boolean).sort((a, b) => b.bytes - a.bytes);
  return {
    ok: true,
    data: { items, totalBytes: items.reduce((a, b) => a + b.bytes, 0), scanned: games.length }
  };
}

module.exports = { scan, getProfile, setProfile, exportPlan, saveInfo, cleanSave, listCleanableSaves, settings: SETTINGS };
