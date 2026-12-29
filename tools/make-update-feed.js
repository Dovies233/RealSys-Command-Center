/* 生成在线更新清单
 * 用法：node tools/make-update-feed.js [--legacy|--arm64] [--notes "更新说明"] [--notes-file 路径]
 *   · 默认：生成 dist/latest.json（Windows x64 主通道），对应 dist/RealSys-<version>-setup.exe
 *   · --legacy：生成 dist/latest-win7.json（Win7/8/8.1 与 32 位兼容版通道），
 *               对应 dist/RealSys-<version>-win7-x86-setup.exe
 *   · --arm64：生成 dist/latest-win-arm64.json（Windows ARM64 通道），
 *               对应 dist/RealSys-<version>-win-arm64-setup.exe
 * 需先完成对应 nsis 打包；之后把清单与安装包一起上传到同一个 GitHub Release 即可。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const distDir = path.join(root, 'dist');
const legacy = process.argv.includes('--legacy');
const arm64 = process.argv.includes('--arm64');
const outName = arm64 ? 'latest-win-arm64.json' : (legacy ? 'latest-win7.json' : 'latest.json');
const file = arm64
  ? `RealSys-${version}-win-arm64-setup.exe`
  : (legacy ? `RealSys-${version}-win7-x86-setup.exe` : `RealSys-${version}-setup.exe`);
const setupPath = path.join(distDir, file);

function arg(name, def) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return def;
}

if (!fs.existsSync(setupPath)) {
  console.error(`[feed] 找不到安装包：${setupPath}\n请先执行对应架构的 electron-builder --win nsis${legacy ? ' --ia32' : (arm64 ? ' --arm64' : '')}`);
  process.exit(1);
}

let notes = arg('--notes', '');
const notesFile = arg('--notes-file', path.join(root, 'tools', 'update-notes.txt'));
if (!notes && notesFile && fs.existsSync(notesFile)) {
  try { notes = fs.readFileSync(notesFile, 'utf8').trim(); } catch { /* 忽略 */ }
}
if (!notes) notes = '本次更新包含问题修复与体验优化。';

const size = fs.statSync(setupPath).size;
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(setupPath)).digest('hex');

const manifest = {
  version,
  file,
  size,
  sha256,
  publishedAt: new Date().toISOString(),
  notes
};
const outPath = path.join(distDir, outName);
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log('[feed] ' + outName + ' 已生成：' + outPath);
console.log('[feed] version=' + version + ' size=' + size + ' sha256=' + sha256);
console.log('[feed] 上传以下两个文件到更新源目录：');
console.log('       1) ' + setupPath);
console.log('       2) ' + outPath);
