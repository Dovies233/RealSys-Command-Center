'use strict';
/* 构建 Windows 7 / 32 位兼容版安装包（Electron 22.3.27 ia32）
 * 把当前源码复制到临时构建目录，使用指定的 Electron 22 运行时打包，
 * 产物输出到 dist/RealSys-<version>-win7-x86-setup.exe。
 * 用法：node tools/build-legacy.js [--e22 <dir>]
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}

const e22Dir = path.resolve(arg('--e22', path.join(root, '..', 'RealSys-App-build', 'e22', 'dist')));
if (!fs.existsSync(path.join(e22Dir, 'electron.exe'))) {
  console.error('[legacy] 找不到 Electron 22 运行时：' + e22Dir + '（可用 --e22 指定解压目录）');
  process.exit(1);
}
const builderCli = [
  path.join(root, 'node_modules', 'electron-builder', 'cli.js'),
  path.join(root, '..', 'RealSys-App-build', 'node_modules', 'electron-builder', 'cli.js')
].find((p) => fs.existsSync(p));
if (!builderCli) {
  console.error('[legacy] 找不到 electron-builder');
  process.exit(1);
}

const stage = path.join(os.tmpdir(), 'realsys-legacy-build');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

const copyList = [
  'main.js', 'preload.js', 'platform.js', 'cloud.js', 'startup.js', 'sysinfo.js',
  'diskclean.js', 'wincompat.js', 'tuneup.js', 'gameboost.js', 'updater.js', 'update-config.json'
];
for (const f of copyList) fs.copyFileSync(path.join(root, f), path.join(stage, f));
for (const d of ['app', 'build']) {
  fs.cpSync(path.join(root, d), path.join(stage, d), { recursive: true });
}

const outDir = path.join(stage, 'dist');
const legacyPkg = JSON.parse(JSON.stringify(pkg));
legacyPkg.build.electronDist = e22Dir;
legacyPkg.build.directories.output = outDir;
legacyPkg.build.win.target = [{ target: 'nsis', arch: ['ia32'] }];
legacyPkg.build.nsis.artifactName = 'RealSys-' + pkg.version + '-win7-x86-setup.exe';
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(legacyPkg, null, 2), 'utf8');

const r = spawnSync(process.execPath, [builderCli, '--win', 'nsis', '--ia32', '--publish', 'never'], {
  cwd: stage,
  stdio: 'inherit',
  env: Object.assign({}, process.env, { CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
});
if (r.status !== 0) process.exit(r.status == null ? 1 : r.status);

const produced = path.join(outDir, path.basename(legacyPkg.build.nsis.artifactName));
const targetDir = path.join(root, 'dist');
fs.mkdirSync(targetDir, { recursive: true });
const target = path.join(targetDir, path.basename(produced));
fs.copyFileSync(produced, target);
for (const ext of ['.blockmap']) {
  try { fs.copyFileSync(produced + ext, target + ext); } catch { /* 忽略 */ }
}
console.log('[legacy] 已生成 ' + target);
