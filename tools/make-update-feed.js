/* 生成在线更新清单 dist/latest.json
 * 用法：node tools/make-update-feed.js [--notes "更新说明"] [--notes-file 路径]
 * 需先完成 nsis 打包，存在 dist/RealSys-Command-Center-<version>-setup.exe。
 * 之后把 dist/latest.json 与安装包一起上传到 update-config.json 的 baseUrl 目录即可。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const distDir = path.join(root, 'dist');
const file = `RealSys-Command-Center-${version}-setup.exe`;
const setupPath = path.join(distDir, file);

function arg(name, def) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return def;
}

if (!fs.existsSync(setupPath)) {
  console.error(`[feed] 找不到安装包：${setupPath}\n请先执行 electron-builder --win nsis`);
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
const outPath = path.join(distDir, 'latest.json');
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log('[feed] latest.json 已生成：' + outPath);
console.log('[feed] version=' + version + ' size=' + size + ' sha256=' + sha256);
console.log('[feed] 上传以下两个文件到更新源目录：');
console.log('       1) ' + setupPath);
console.log('       2) ' + outPath);
