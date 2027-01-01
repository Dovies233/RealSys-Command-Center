#!/usr/bin/env node
'use strict';
/* ============================================================
   RealSys 一键发布脚本
   一条命令完成：改版本号 → 更新说明 → 提交 → 构建 Windows 三套安装包
   → 生成三份更新清单 → 本机静默覆盖安装 → 推送 main 与标签（触发 CI
   构建 Linux / macOS）→ 创建或更新 GitHub Release → 等待 CI 校验附件
   → 重建并部署官网（全平台下载 + 历史版本）。

   用法：
     node tools/release.js --notes "本次更新说明"
     node tools/release.js --version 2.9.0 --notes-file notes.txt
     npm run release -- --notes "修复若干问题"

   选项：
     --version <x.y.z>      指定版本号；省略则修订号 +1。传入当前版本号可用于断点续跑。
     --notes "<文本>"       更新说明（会写入 tools/update-notes.txt）
     --notes-file <路径>    从文件读取更新说明（会同步写入 tools/update-notes.txt）
     --allow-stale-notes    允许 tools/update-notes.txt 中仍出现旧版本号
     --skip-build           跳过 Windows 安装包构建，直接使用 dist/ 现有产物
     --skip-install         不静默安装到本机
     --skip-push            只改版本、提交、构建、生成清单，不推送不发布
     --skip-site            跳过官网构建与部署
     --no-wait-ci           推送标签后不等待 GitHub Actions 完成
     --ci-timeout <分钟>    等待 CI 的最长时间，默认 25 分钟
     --dry-run              只做预检并打印计划，不修改文件、不构建、不发布
     --help                 显示本帮助

   环境变量：
     REALSYS_SITE_DIR       官网项目目录（含 build.js），默认自动探测
     REALSYS_E22_DIR        Electron 22 运行时目录（Win7 / 32 位构建用）
     ELECTRON_MIRROR        Electron 下载镜像，默认 npmmirror
   ============================================================ */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const REPO = 'Dovies233/RealSys-Command-Center';
const SITE_REPO = 'Dovies233/RealSys';
const SITE_URL = 'https://dovies233.github.io/RealSys/';
const GH = process.platform === 'win32' ? 'gh.exe' : 'gh';
const NOTES_PATH = path.join(root, 'tools', 'update-notes.txt');
const SECRETS = [];

const args = parseArgs(process.argv.slice(2));
if (args.help) { printHelp(); process.exit(0); }

main().catch((err) => {
  console.error('\n[release] 失败：' + redact(String(err && err.message ? err.message : err)));
  process.exit(1);
});

/* ---------------- 通用工具 ---------------- */

function parseArgs(argv) {
  const valueFlags = new Set(['version', 'notes', 'notes-file', 'ci-timeout']);
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error('未知参数：' + a);
    const key = a.slice(2);
    const camel = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (valueFlags.has(key)) {
      if (i + 1 >= argv.length) throw new Error('参数缺少取值：' + a);
      out[camel] = argv[++i];
    } else {
      out[camel] = true;
    }
  }
  return out;
}

function printHelp() {
  const src = fs.readFileSync(__filename, 'utf8');
  const m = src.match(/\/\* =+\r?\n([\s\S]*?)\r?\n   =+ \*\//);
  console.log(m ? m[1].replace(/^   /gm, '') : '用法：node tools/release.js [选项]');
}

function redact(s) {
  let t = String(s == null ? '' : s);
  for (const sec of SECRETS) {
    if (sec && sec.length > 6) t = t.split(sec).join('***');
  }
  return t;
}

function sleep(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 忽略 */ }
}

function log(msg) { console.log('[release] ' + msg); }
function warn(msg) { console.warn('[release] 警告：' + msg); }
function step(msg) { console.log('\n[release] ==== ' + msg + ' ===='); }

function run(cmd, argv, opts) {
  opts = opts || {};
  const inherit = opts.inherit === true;
  const r = spawnSync(cmd, argv, {
    cwd: opts.cwd || root,
    env: Object.assign({}, process.env, opts.env || {}),
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    windowsHide: true,
    timeout: opts.timeout || 0,
    maxBuffer: 64 * 1024 * 1024
  });
  const stdout = redact(r.stdout || '');
  const stderr = redact(r.stderr || '');
  const out = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
  if (r.error) {
    if (opts.allowFail) return { ok: false, status: -1, stdout, stderr, out: String(r.error.message || r.error) };
    throw new Error('命令无法执行：' + cmd + '（' + (r.error.message || r.error) + '）');
  }
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error('命令失败（退出码 ' + r.status + '）：' + cmd + ' ' + argv.filter((a) => !/x-access-token/.test(a)).join(' ') +
      (out ? '\n' + out.slice(-1500) : ''));
  }
  if (!inherit && out && opts.echo) console.log(out.length > 3000 ? '…' + out.slice(-3000) : out);
  return { ok: r.status === 0, status: r.status, stdout, stderr, out };
}

function git(argv, opts) { return run('git', argv, Object.assign({ cwd: root }, opts || {})); }
function gh(argv, opts) { return run(GH, argv, Object.assign({ cwd: root }, opts || {})); }
function ghJson(argv) {
  const r = gh(argv, { capture: true });
  try { return JSON.parse(r.stdout); } catch (e) { throw new Error('GitHub 返回不是合法 JSON：' + r.stdout.slice(0, 200)); }
}

/* ---------------- 版本号 ---------------- */

function parseVer(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  if (!m) throw new Error('版本号格式应为 x.y.z：' + v);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function cmpVer(a, b) {
  const x = parseVer(a), y = parseVer(b);
  for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1; }
  return 0;
}
function bumpPatch(v) {
  const p = parseVer(v);
  return p[0] + '.' + p[1] + '.' + (p[2] + 1);
}

/* ---------------- 路径 ---------------- */

function resolveSiteDir() {
  const candidates = [
    process.env.REALSYS_SITE_DIR,
    path.join(root, '..', 'realsys-website'),
    'D:/AI/WorkBuddy缓存文件/2026-12-09-17-42-40/realsys-website'
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, 'build.js'))) return path.resolve(c);
  }
  return null;
}

function resolveBuilderCli() {
  const candidates = [
    path.join(root, 'node_modules', 'electron-builder', 'cli.js'),
    path.resolve(root, '..', 'RealSys-App-build', 'node_modules', 'electron-builder', 'cli.js')
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function resolveE22Dir() {
  const dir = process.env.REALSYS_E22_DIR || path.resolve(root, '..', 'RealSys-App-build', 'e22', 'dist');
  return fs.existsSync(path.join(dir, 'electron.exe')) ? dir : null;
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const pkgPath = path.join(root, 'package.json');
  const lockPath = path.join(root, 'package-lock.json');
  const readmePath = path.join(root, 'README.md');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const oldVersion = pkg.version;
  const newVersion = args.version ? String(args.version).trim() : bumpPatch(oldVersion);
  parseVer(newVersion);
  const explicit = args.version != null;
  const cmp = cmpVer(newVersion, oldVersion);
  if (cmp < 0) throw new Error('版本号不能低于当前版本 ' + oldVersion + '：' + newVersion);
  if (!explicit && cmp === 0) throw new Error('内部错误：自动升级版本号失败');
  const resume = cmp === 0;
  const tag = 'v' + newVersion;
  const dryRun = !!args.dryRun;
  const siteDir = args.skipSite ? null : resolveSiteDir();

  step('预检');
  log('当前版本 ' + oldVersion + ' → 目标版本 ' + newVersion + (resume ? '（断点续跑：沿用当前版本号）' : '') + (dryRun ? '（dry-run）' : ''));

  // GitHub 登录与 token
  const auth = gh(['auth', 'status'], { allowFail: true });
  if (!auth.ok) throw new Error('gh 未登录，请先执行 gh auth login');
  const token = gh(['auth', 'token']).stdout.trim();
  if (!token) throw new Error('无法获取 GitHub token');
  SECRETS.push(token);

  // 工作区必须干净
  const st = git(['status', '--porcelain']).stdout.trim();
  if (st) {
    throw new Error('工作区有未提交的改动，请先自行处理（提交或 stash）后重试：\n' + st.split('\n').slice(0, 20).join('\n'));
  }

  if (!args.skipBuild) {
    if (!resolveBuilderCli()) throw new Error('找不到 electron-builder，请先在项目目录执行 npm install');
    if (!resolveE22Dir()) {
      warn('未找到 Electron 22 运行时（默认 ' + path.resolve(root, '..', 'RealSys-App-build', 'e22', 'dist') + '），Win7 / 32 位构建可能失败；可用 REALSYS_E22_DIR 指定');
    }
  } else {
    for (const n of setupNames(newVersion)) {
      if (!fs.existsSync(path.join(distDir, n))) throw new Error('--skip-build 需要已有产物：' + path.join(distDir, n));
    }
  }
  if (!args.skipSite && !siteDir) throw new Error('未找到官网项目目录（含 build.js），请设置 REALSYS_SITE_DIR 或使用 --skip-site');

  // 更新说明
  let notes;
  if (args.notes != null) {
    notes = String(args.notes).trim();
  } else if (args.notesFile) {
    const nf = path.resolve(args.notesFile);
    if (!fs.existsSync(nf)) throw new Error('更新说明文件不存在：' + nf);
    notes = fs.readFileSync(nf, 'utf8').trim();
  } else {
    notes = fs.existsSync(NOTES_PATH) ? fs.readFileSync(NOTES_PATH, 'utf8').trim() : '';
    if (!resume && notes.includes(oldVersion) && !args.allowStaleNotes) {
      throw new Error('tools/update-notes.txt 仍包含旧版本号 ' + oldVersion + '，请改写更新说明（或用 --notes / --notes-file 传入，或加 --allow-stale-notes 跳过本检查）');
    }
  }
  if (!notes) throw new Error('更新说明不能为空（--notes 或 --notes-file）');

  // 远端标签检查（提前失败，避免构建完才发现标签已存在）
  const remoteTag = gh(['api', 'repos/' + REPO + '/git/ref/tags/' + tag], { allowFail: true });
  if (remoteTag.ok) {
    let sha = '';
    try { sha = JSON.parse(remoteTag.stdout).object.sha; } catch { /* 忽略 */ }
    if (sha && sha !== git(['rev-parse', 'HEAD']).stdout.trim()) {
      throw new Error('远端已存在标签 ' + tag + '（指向 ' + sha.slice(0, 7) + '），请换一个版本号');
    }
    if (!resume) log('远端标签 ' + tag + ' 已存在，将复用（需与当前 HEAD 一致）');
  }

  if (dryRun) {
    log('dry-run 计划：');
    log('  1) 更新 package.json / package-lock.json / README.md' + (args.notes != null || args.notesFile ? ' / tools/update-notes.txt' : '') + '，提交 Release ' + tag);
    log('  2) 构建产物：' + setupNames(newVersion).join('、') + (args.skipBuild ? '（跳过构建）' : ''));
    log('  3) 生成 latest.json / latest-win-arm64.json / latest-win7.json 并校验 SHA-256');
    log('  4) ' + (args.skipInstall ? '跳过本机静默安装' : '本机静默覆盖安装 ' + path.join(distDir, setupNames(newVersion)[0])));
    if (args.skipPush) log('  5) --skip-push：不推送、不建 Release、不更新官网');
    else {
      log('  5) 推送 main 与标签 ' + tag + '（触发 CI 构建 Linux / macOS）');
      log('  6) 创建/更新 GitHub Release ' + tag + '（3 个 exe + 3 个清单，设为 Latest）');
      log('  7) ' + (args.noWaitCi ? '不等待 CI' : '等待 GitHub Actions（最长 ' + (args.ciTimeout || 25) + ' 分钟）并核对附件'));
      if (!args.skipSite) log('  8) 更新官网并部署到 ' + SITE_REPO + '（目录 ' + siteDir + '）');
    }
    log('dry-run 完成：未修改任何文件。');
    return;
  }

  /* 1. 版本号与更新说明写盘 */
  step('更新版本号与更新说明');
  const pkgNext = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkgNext.version = newVersion;
  pkgNext.scripts = pkgNext.scripts || {};
  if (!pkgNext.scripts.release) pkgNext.scripts.release = 'node tools/release.js';
  fs.writeFileSync(pkgPath, JSON.stringify(pkgNext, null, 2) + '\n', 'utf8');

  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.version = newVersion;
    if (lock.packages && lock.packages['']) lock.packages[''].version = newVersion;
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  }

  if (fs.existsSync(readmePath)) {
    let readme = fs.readFileSync(readmePath, 'utf8');
    const re = /当前版本：\d+\.\d+\.\d+/;
    if (re.test(readme)) {
      readme = readme.replace(re, '当前版本：' + newVersion);
      fs.writeFileSync(readmePath, readme, 'utf8');
    } else {
      warn('README.md 未找到「当前版本：x.y.z」行，已跳过更新');
    }
  }

  if (args.notes != null || args.notesFile) {
    fs.writeFileSync(NOTES_PATH, notes + '\n', 'utf8');
  }
  log('版本号已设为 ' + newVersion);

  /* 2. 提交版本改动（先提交，构建失败后可用 --version 当前版本 + --skip-build 续跑） */
  step('提交版本改动');
  git(['add', '-A']);
  const staged = git(['diff', '--cached', '--name-only']).stdout.trim();
  if (staged) {
    git(['commit', '-m', 'Release ' + tag], { echo: true });
    log('已创建提交：Release ' + tag + '（' + staged.split('\n').length + ' 个文件）');
  } else {
    log('没有新的版本改动需要提交（沿用当前 HEAD）');
  }
  const headSha = git(['rev-parse', 'HEAD']).stdout.trim();
  let finalHeadSha = headSha;

  /* 3. 构建 Windows 三套安装包 */
  if (!args.skipBuild) {
    step('构建 Windows x64 安装包');
    run(process.execPath, [path.join(root, 'tools', 'build-target.js'), 'win-x64'], {
      env: buildEnv(), inherit: true, timeout: 30 * 60 * 1000
    });
    step('构建 Windows ARM64 安装包');
    run(process.execPath, [path.join(root, 'tools', 'build-target.js'), 'win-arm64'], {
      env: buildEnv(), inherit: true, timeout: 30 * 60 * 1000
    });
    step('构建 Windows 7 / 32 位兼容版');
    const legacyArgs = [path.join(root, 'tools', 'build-legacy.js')];
    const e22 = resolveE22Dir();
    if (e22) legacyArgs.push('--e22', e22);
    run(process.execPath, legacyArgs, {
      env: buildEnv(), inherit: true, timeout: 30 * 60 * 1000
    });
  } else {
    log('已跳过构建（--skip-build）');
  }

  /* 4. 生成并校验更新清单 */
  step('生成更新清单');
  for (const flag of [[], ['--arm64'], ['--legacy']]) {
    run(process.execPath, [path.join(root, 'tools', 'make-update-feed.js')].concat(flag), { echo: true });
  }
  const artifacts = verifyArtifacts(newVersion);
  for (const a of artifacts) {
    log(a.name + '  ' + (a.size / 1048576).toFixed(1) + ' MiB  SHA-256 ' + a.sha256);
  }

  /* 5. 本机静默覆盖安装 */
  let installed = null;
  if (!args.skipInstall) {
    step('静默覆盖安装本机桌面端');
    installed = installLocal(newVersion);
  } else {
    log('已跳过本机安装（--skip-install）');
  }

  /* 6. 推送 main 与标签 */
  let ci = null;
  let siteDone = false;
  if (args.skipPush) {
    warn('--skip-push：已完成本地提交、构建与清单生成，未推送也未发布');
  } else {
    step('推送源码与标签 ' + tag);
    finalHeadSha = pushMainAndTag(newVersion, headSha, token);
    log('main 已推送到 ' + finalHeadSha.slice(0, 7));
    log('标签 ' + tag + ' 已推送（将触发 GitHub Actions 构建 Linux / macOS）');

    /* 7. GitHub Release */
    step('创建或更新 GitHub Release ' + tag);
    ensureRelease(newVersion, artifacts);

    /* 8. 等待 CI 并核对附件 */
    step('等待 CI 并核对全平台附件');
    ci = waitForCi(newVersion);
    const check = checkReleaseAssets(newVersion);
    if (check.missing.length) {
      warn('Release 仍缺少 ' + check.missing.length + ' 个 CI 附件：' + check.missing.join('、'));
    } else {
      log('Release 附件齐全（共 ' + check.assets.length + ' 个），Latest=' + check.isLatest);
    }

    /* 9. 官网 */
    if (!args.skipSite && siteDir) {
      step('重建并部署官网');
      updateSite(newVersion, siteDir);
      siteDone = true;
    } else {
      log('已跳过官网更新（--skip-site）');
    }
  }

  /* 汇总 */
  step('完成');
  log('版本：' + tag);
  log('提交：' + finalHeadSha + (args.skipPush ? '（未推送）' : '（已推送）'));
  for (const a of artifacts) log('安装包：dist/' + a.name + '（' + a.size + ' 字节，SHA-256 ' + a.sha256 + '）');
  if (installed) log('本机桌面端：' + (installed === newVersion ? '已更新到 ' + newVersion : '版本核验未通过（读到 ' + installed + '）'));
  if (!args.skipPush) {
    log('Release：https://github.com/' + REPO + '/releases/tag/' + tag);
    if (ci && ci.conclusion) log('CI：' + ci.conclusion);
  }
  if (siteDone) log('官网：' + SITE_URL + '（Pages 可能需要几十秒生效）');
}

function buildEnv() {
  return {
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false'
  };
}

function setupNames(v) {
  return ['RealSys-' + v + '-setup.exe', 'RealSys-' + v + '-win-arm64-setup.exe', 'RealSys-' + v + '-win7-x86-setup.exe'];
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
}

/* 推送 main 与标签；若本机 git HTTPS 不可用（证书吊销检查失败等），自动退回 GitHub Git Data API */
function pushMainAndTag(v, headSha, token) {
  const tag = 'v' + v;
  const remoteUrl = 'https://x-access-token:' + token + '@github.com/' + REPO + '.git';
  let remoteSha = '';
  try { remoteSha = ghJson(['api', 'repos/' + REPO + '/git/ref/heads/main']).object.sha; } catch (e) { remoteSha = ''; }

  let sha = headSha;
  const localTree0 = git(['rev-parse', 'HEAD^{tree}']).stdout.trim();
  let remoteTree = '';
  if (remoteSha) {
    try { remoteTree = ghJson(['api', 'repos/' + REPO + '/git/commits/' + remoteSha]).tree.sha; } catch { remoteTree = ''; }
  }
  if (remoteSha && remoteTree && remoteTree === localTree0) {
    if (remoteSha === headSha) log('main 已是最新（' + headSha.slice(0, 7) + '）');
    else log('远端 main 与本地提交内容完全一致（tree ' + remoteTree.slice(0, 7) + '），跳过 main 推送');
    sha = remoteSha;
  } else if (remoteSha === headSha) {
    log('main 已是最新（' + headSha.slice(0, 7) + '）');
  } else {
    const r = git(['push', remoteUrl, 'HEAD:main'], { allowFail: true, timeout: 180000 });
    if (r.ok) {
      log('main 已通过 git 推送');
    } else if (remoteSha) {
      warn('git push main 失败，改用 GitHub API：' + firstLine(r.out));
      const pushed = apiPushCommit(headSha, remoteSha, 'Release ' + tag);
      const localTree = git(['rev-parse', 'HEAD^{tree}']).stdout.trim();
      if (pushed.treeSha === localTree) {
        sha = pushed.commitSha;
        log('main 已通过 GitHub API 推送（' + pushed.commitSha.slice(0, 7) + '），远端 tree 与本地一致');
        warn('本机缺少远端提交对象，本地分支仍停留在 ' + headSha.slice(0, 7) + '（内容相同）；后续发布仍可正常继续');
      } else {
        warn('API 提交的 tree 与本地不一致，请稍后手动同步本地仓库');
        sha = pushed.commitSha;
      }
    } else {
      throw new Error('推送 main 失败，且无法读取远端 main：' + firstLine(r.out));
    }
  }

  // 标签：优先 git push，失败则用 Git Data API 创建 ref
  const haveLocalObj = git(['cat-file', '-e', sha + '^{commit}'], { allowFail: true }).ok;
  const localTag = git(['rev-parse', '-q', '--verify', 'refs/tags/' + tag + '^{commit}'], { allowFail: true });
  if (haveLocalObj && (!localTag.ok || localTag.stdout.trim() !== sha)) {
    git(['tag', '-f', tag, sha]);
  }
  const tr = haveLocalObj
    ? git(['push', remoteUrl, 'refs/tags/' + tag + ':refs/tags/' + tag], { allowFail: true, timeout: 180000 })
    : { ok: false, out: '本地缺少远端提交对象，直接使用 API' };
  if (tr.ok) {
    log('标签 ' + tag + ' 已通过 git 推送');
    return sha;
  }
  warn('git push 标签失败，改用 GitHub API：' + firstLine(tr.out));
  const existing = gh(['api', 'repos/' + REPO + '/git/ref/tags/' + tag], { allowFail: true });
  if (existing.ok) {
    let exSha = '';
    try { exSha = JSON.parse(existing.stdout).object.sha; } catch { /* 忽略 */ }
    if (exSha && exSha !== sha) throw new Error('远端标签 ' + tag + ' 已存在且指向 ' + exSha.slice(0, 7) + '，与当前提交不一致');
    log('远端标签 ' + tag + ' 已存在');
    return sha;
  }
  const payloadFile = path.join(os.tmpdir(), 'realsys-tag-' + Date.now() + '.json');
  fs.writeFileSync(payloadFile, JSON.stringify({ ref: 'refs/tags/' + tag, sha: sha }), 'utf8');
  try {
    gh(['api', '-X', 'POST', 'repos/' + REPO + '/git/refs', '--input', payloadFile]);
    log('标签 ' + tag + ' 已通过 GitHub API 创建');
  } finally {
    try { fs.unlinkSync(payloadFile); } catch { /* 忽略 */ }
  }
  return sha;
}

function apiPushCommit(headSha, remoteSha, message) {
  const files = [];
  const diff = git(['-c', 'core.quotepath=false', 'diff', '--name-status', remoteSha, headSha], { allowFail: true });
  if (diff.ok && diff.stdout.trim()) {
    for (const line of diff.stdout.trim().split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length < 2) continue;
      const code = parts[0].charAt(0);
      if (code === 'R' && parts.length >= 3) {
        files.push({ status: 'D', path: parts[1] });
        files.push({ status: 'A', path: parts[2] });
      } else {
        files.push({ status: code, path: parts[parts.length - 1] });
      }
    }
  } else if (!diff.ok) {
    // 远端提交不在本地历史中：整棵索引全部重新上传
    for (const p of git(['-c', 'core.quotepath=false', 'ls-files']).stdout.trim().split(/\r?\n/)) {
      if (p) files.push({ status: 'M', path: p });
    }
  }
  if (!files.length) throw new Error('无法计算与远端 main 的差异文件');

  const baseTree = ghJson(['api', 'repos/' + REPO + '/git/commits/' + remoteSha]).tree.sha;
  const tree = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'realsys-api-push-'));
  try {
    let blobFile = '';
    for (const f of files) {
      if (f.status === 'D') {
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      // 必须从 git 对象库读取（已规范化换行），不能用工作区文件，否则 CRLF 会污染远端
      const ls = spawnSync('git', ['ls-files', '-s', '-z', '--', f.path], {
        cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024
      });
      const meta = /^(\d{6}) ([0-9a-f]{40,64}) \d\t/.exec((ls.stdout || '').toString('utf8'));
      if (!meta) continue;
      const cat = spawnSync('git', ['cat-file', 'blob', meta[2]], {
        cwd: root, windowsHide: true, maxBuffer: 256 * 1024 * 1024
      });
      if (cat.status !== 0 || !cat.stdout) throw new Error('无法读取 blob：' + f.path);
      blobFile = path.join(tmpDir, 'blob.json');
      fs.writeFileSync(blobFile, JSON.stringify({ content: cat.stdout.toString('base64'), encoding: 'base64' }), 'utf8');
      const blob = ghJson(['api', '-X', 'POST', 'repos/' + REPO + '/git/blobs', '--input', blobFile]);
      tree.push({ path: f.path, mode: meta[1] === '100755' ? '100755' : '100644', type: 'blob', sha: blob.sha });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const tmp = (name) => path.join(os.tmpdir(), 'realsys-' + name + '-' + Date.now() + '.json');
  const treeFile = tmp('tree');
  fs.writeFileSync(treeFile, JSON.stringify({ base_tree: baseTree, tree: tree }), 'utf8');
  let newTree;
  try {
    newTree = ghJson(['api', '-X', 'POST', 'repos/' + REPO + '/git/trees', '--input', treeFile]);
  } finally {
    try { fs.unlinkSync(treeFile); } catch { /* 忽略 */ }
  }

  const commitFile = tmp('commit');
  fs.writeFileSync(commitFile, JSON.stringify({ message: message, tree: newTree.sha, parents: [remoteSha] }), 'utf8');
  let commit;
  try {
    commit = ghJson(['api', '-X', 'POST', 'repos/' + REPO + '/git/commits', '--input', commitFile]);
  } finally {
    try { fs.unlinkSync(commitFile); } catch { /* 忽略 */ }
  }

  const refFile = tmp('ref');
  fs.writeFileSync(refFile, JSON.stringify({ sha: commit.sha, force: false }), 'utf8');
  try {
    gh(['api', '-X', 'PATCH', 'repos/' + REPO + '/git/refs/heads/main', '--input', refFile]);
  } catch (e) {
    throw new Error('提交已创建（' + commit.sha + '）但更新 main 失败：' + e.message);
  } finally {
    try { fs.unlinkSync(refFile); } catch { /* 忽略 */ }
  }
  return { commitSha: commit.sha, treeSha: newTree.sha };
}

function verifyArtifacts(v) {
  const specs = [
    { name: 'RealSys-' + v + '-setup.exe', feed: 'latest.json' },
    { name: 'RealSys-' + v + '-win-arm64-setup.exe', feed: 'latest-win-arm64.json' },
    { name: 'RealSys-' + v + '-win7-x86-setup.exe', feed: 'latest-win7.json' }
  ];
  return specs.map((s) => {
    const exe = path.join(distDir, s.name);
    const feedPath = path.join(distDir, s.feed);
    if (!fs.existsSync(exe)) throw new Error('缺少安装包：' + exe);
    if (!fs.existsSync(feedPath)) throw new Error('缺少更新清单：' + feedPath);
    const buf = fs.readFileSync(exe);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    let feed;
    try { feed = JSON.parse(fs.readFileSync(feedPath, 'utf8')); } catch (e) { throw new Error('更新清单不是合法 JSON：' + feedPath); }
    if (feed.version !== v) throw new Error(feedPath + ' 版本为 ' + feed.version + '，期望 ' + v);
    if (feed.file !== s.name) throw new Error(feedPath + ' file 为 ' + feed.file + '，期望 ' + s.name);
    if (feed.size !== buf.length) throw new Error(s.feed + ' size 与安装包不一致');
    if (feed.sha256 !== sha) throw new Error(s.feed + ' sha256 与安装包不一致');
    return { name: s.name, feed: s.feed, size: buf.length, sha256: sha };
  });
}

function installLocal(v) {
  const exe = path.join(distDir, 'RealSys-' + v + '-setup.exe');
  spawnSync('taskkill', ['/IM', 'RealSys.exe', '/F'], { stdio: 'ignore', windowsHide: true });
  sleep(800);
  const r = spawnSync(exe, ['/S', '/currentuser'], { stdio: 'inherit', windowsHide: true, timeout: 180000 });
  if (r.error || r.status !== 0) {
    warn('静默安装命令未成功返回（' + (r.error ? r.error.message : '退出码 ' + r.status) + '）');
    return null;
  }
  const pkgFile = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'RealSys', 'resources', 'app', 'package.json');
  let got = '';
  for (let i = 0; i < 30; i++) {
    try { got = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version; } catch { got = ''; }
    if (got === v) break;
    sleep(1000);
  }
  if (got === v) {
    log('本机桌面端已静默覆盖安装为 ' + v);
  } else {
    warn('本机安装后版本核验失败（期望 ' + v + '，读到 ' + (got || '无') + '）；不影响已发布产物，请手动确认安装目录');
  }
  return got || null;
}

function ensureRelease(v, artifacts) {
  const tag = 'v' + v;
  const files = artifacts.map((a) => path.join(distDir, a.name))
    .concat(artifacts.map((a) => path.join(distDir, a.feed)));
  const exists = gh(['release', 'view', tag, '--json', 'tagName'], { allowFail: true });
  if (!exists.ok) {
    gh(['release', 'create', tag, '--title', 'RealSys ' + tag + '（Windows / macOS / Linux）',
      '--notes-file', NOTES_PATH, '--latest'].concat(files), { echo: true });
    log('已创建 Release ' + tag + ' 并设为 Latest');
  } else {
    gh(['release', 'upload', tag].concat(files, ['--clobber']), { echo: true });
    gh(['release', 'edit', tag, '--latest'], { echo: true });
    log('Release ' + tag + ' 已存在：已覆盖上传 Windows 包与清单并设为 Latest');
  }
}

function waitForCi(v) {
  const tag = 'v' + v;
  if (args.noWaitCi) {
    log('已跳过等待 CI（--no-wait-ci）');
    return null;
  }
  const deadline = Date.now() + 90000;
  let runInfo = null;
  while (Date.now() < deadline) {
    let list = [];
    try {
      list = ghJson(['run', 'list', '--workflow', 'release.yml', '--limit', '15',
        '--json', 'databaseId,headBranch,event,status,conclusion,url']);
    } catch (e) {
      warn('查询 GitHub Actions 运行失败：' + e.message);
    }
    if (Array.isArray(list)) runInfo = list.find((x) => x.headBranch === tag && (x.event === 'push' || x.event === 'workflow_dispatch'));
    if (runInfo) break;
    sleep(5000);
  }
  if (!runInfo) {
    warn('未找到标签 ' + tag + ' 触发的 release.yml 运行，Linux / macOS 包可能未开始构建');
    return null;
  }
  log('GitHub Actions 运行：' + runInfo.url);
  if (runInfo.status === 'completed') {
    log('CI 已结束：' + runInfo.conclusion);
    return runInfo;
  }
  const timeoutMs = (Number(args.ciTimeout) || 25) * 60 * 1000;
  const r = spawnSync(GH, ['run', 'watch', String(runInfo.databaseId), '--exit-status', '--interval', '20'], {
    cwd: root, stdio: 'inherit', windowsHide: true, timeout: timeoutMs
  });
  if (r.error && /timed? ?out/i.test(String(r.error.code || r.error.message || ''))) {
    warn('等待 CI 超时（' + (args.ciTimeout || 25) + ' 分钟），继续后续步骤');
    return { conclusion: 'timeout', url: runInfo.url };
  }
  let done = null;
  try {
    done = ghJson(['run', 'view', String(runInfo.databaseId), '--json', 'status,conclusion,url']);
  } catch (e) {
    warn('读取 CI 最终状态失败：' + e.message);
    return null;
  }
  if (done.conclusion !== 'success') {
    warn('CI 结论：' + done.conclusion + '（Linux / macOS 附件可能缺失，请到 ' + runInfo.url + ' 查看）');
  } else {
    log('CI 构建并上传成功');
  }
  return done;
}

function checkReleaseAssets(v) {
  const data = ghJson(['release', 'view', 'v' + v, '--json', 'assets,name,tagName,url']);
  let isLatest = false;
  try {
    const latest = ghJson(['api', 'repos/' + REPO + '/releases/latest']);
    isLatest = latest && latest.tag_name === 'v' + v;
  } catch { /* 忽略：无法确认 Latest 时按 false 处理 */ }
  const names = new Set((data.assets || []).map((a) => a.name));
  const expected = [
    'RealSys-' + v + '-mac-x64.dmg',
    'RealSys-' + v + '-mac-arm64.dmg',
    'RealSys-' + v + '-mac-x64.zip',
    'RealSys-' + v + '-mac-arm64.zip',
    'RealSys-' + v + '-linux-x86_64.AppImage',
    'RealSys-' + v + '-linux-arm64.AppImage',
    'RealSys-' + v + '-linux-amd64.deb',
    'RealSys-' + v + '-linux-arm64.deb'
  ];
  const missing = expected.filter((n) => !names.has(n));
  return { assets: data.assets || [], missing, isLatest: !!data.isLatest };
}

function fetchReleases() {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const arr = ghJson(['api', 'repos/' + REPO + '/releases?per_page=100&page=' + page]);
    if (!Array.isArray(arr) || !arr.length) break;
    all.push.apply(all, arr);
    if (arr.length < 100) break;
  }
  if (!all.length) throw new Error('无法获取 GitHub Releases 列表');
  return all;
}

function updateSite(v, siteDir) {
  for (const f of ['latest.json', 'latest-win7.json', 'latest-win-arm64.json']) {
    fs.copyFileSync(path.join(distDir, f), path.join(siteDir, f));
  }
  const releases = fetchReleases();
  fs.writeFileSync(path.join(siteDir, 'versions.json'), JSON.stringify(releases, null, 2), 'utf8');
  log('已写入 versions.json（' + releases.length + ' 个版本）');

  const built = run(process.execPath, [path.join(siteDir, 'build.js')], { cwd: siteDir, echo: true });
  const htmlPath = path.join(siteDir, 'deploy', 'index.html');
  if (!built.ok || !fs.existsSync(htmlPath)) throw new Error('官网构建失败：' + htmlPath);
  const html = fs.readFileSync(htmlPath);

  let sha = '';
  const cur = gh(['api', 'repos/' + SITE_REPO + '/contents/index.html'], { allowFail: true });
  if (cur.ok) {
    try { sha = JSON.parse(cur.stdout).sha || ''; } catch { /* 忽略 */ }
  }
  const payload = {
    message: 'Release v' + v + ': all-platform downloads and version archive',
    content: html.toString('base64'),
    branch: 'main'
  };
  if (sha) payload.sha = sha;
  const tmp = path.join(os.tmpdir(), 'realsys-site-payload-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
  try {
    const res = gh(['api', '-X', 'PUT', 'repos/' + SITE_REPO + '/contents/index.html', '--input', tmp]);
    let commitSha = '';
    try { commitSha = JSON.parse(res.stdout).commit.sha || ''; } catch { /* 忽略 */ }
    log('官网已部署到 ' + SITE_REPO + ' main' + (commitSha ? '（提交 ' + commitSha.slice(0, 7) + '）' : ''));
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
  }
}

