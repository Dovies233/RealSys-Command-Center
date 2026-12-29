/* 生成可部署的官网（单文件 index.html）与更新分发目录 dist-site/
 * 用法：
 *   node tools/build-site.js
 *   node tools/build-site.js --site https://user.github.io/repo --update https://github.com/user/repo/releases/latest/download/
 *   node tools/build-site.js --domain https://example.com --out dist-site --dist dist
 * 输入：site/ 模板与资源、dist/latest.json（或 --dist 指定的目录及其安装包）
 * 输出：dist-site/index.html（已内联样式/脚本/图标）、latest.json、update-config.json、安装包副本
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

function arg(name, def) {
  const i = args.indexOf(name);
  if (i >= 0 && i + 1 < args.length) return args[i + 1];
  return def;
}

if (args.includes('--help') || args.includes('-h')) {
  console.log('用法: node tools/build-site.js [--site 官网URL] [--update 更新源baseUrl] [--out dist-site] [--dist dist]');
  process.exit(0);
}

const configPath = path.join(root, 'site', 'site.config.json');
let config = {};
try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch { /* 使用默认值 */ }

const SITE_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._-]+)*\/?$/i;
const BASE_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~-]+)*\/?$/i;

let siteUrl = String(arg('site', config.siteUrl || config.domain || '')).trim();
let updateBase = String(arg('update', config.updateBaseUrl || '')).trim();
if (siteUrl && !updateBase) updateBase = siteUrl.replace(/\/+$/, '') + '/';
if (!siteUrl || !SITE_RE.test(siteUrl)) {
  console.error('[site] 官网地址无效：' + JSON.stringify(siteUrl) + '\n[site] 请提供形如 https://user.github.io/repo 的地址（不含查询参数）。');
  process.exit(1);
}
if (!BASE_RE.test(updateBase)) {
  console.error('[site] 更新源地址无效：' + JSON.stringify(updateBase) + '\n[site] 请提供形如 https://github.com/user/repo/releases/latest/download/ 的基础地址。');
  process.exit(1);
}
siteUrl = siteUrl.replace(/\/+$/, '');
if (!updateBase.endsWith('/')) updateBase += '/';
const siteHost = siteUrl.replace(/^https:\/\//i, '');

function resolveDist() {
  const explicit = arg('dist', '');
  if (explicit) return path.resolve(root, explicit);
  const local = path.join(root, 'dist');
  if (fs.existsSync(path.join(local, 'latest.json'))) return local;
  const sibling = path.resolve(root, '..', 'RealSys-App-build', 'dist');
  if (fs.existsSync(path.join(sibling, 'latest.json'))) return sibling;
  return local;
}

const distDir = resolveDist();
const outDir = path.resolve(root, arg('out', 'dist-site'));
const feedPath = path.join(distDir, 'latest.json');
if (!fs.existsSync(feedPath)) {
  console.error('[site] 找不到更新清单：' + feedPath + '\n[site] 请先在构建目录执行打包并运行 node tools/make-update-feed.js。');
  process.exit(1);
}
const feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const setupPath = path.join(distDir, feed.file || '');
if (!feed.version || !feed.file || !feed.sha256 || !fs.existsSync(setupPath)) {
  console.error('[site] 更新清单不完整或安装包不存在：' + setupPath);
  process.exit(1);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const notesLines = String(feed.notes || '')
  .split(/\r?\n/)
  .map(function (l) { return l.trim().replace(/^\d+[.、)]\s*/, ''); })
  .filter(Boolean);
const notesHtml = notesLines.length
  ? '<ul class="log-list">\n' + notesLines.map(function (l) { return '            <li>' + esc(l) + '</li>'; }).join('\n') + '\n          </ul>'
  : '<p style="margin:0;font-size:14px;color:var(--muted)">本次更新包含问题修复与体验优化。</p>';

const published = feed.publishedAt ? new Date(feed.publishedAt) : new Date();
const releaseDate = isNaN(published.getTime()) ? '' : published.toISOString().slice(0, 10);
const sizeHuman = (feed.size / 1048576).toFixed(1) + ' MiB';

const tokens = {
  DOMAIN: esc(siteUrl),
  DOMAIN_HOST: esc(siteHost),
  UPDATE_BASE: esc(updateBase),
  FEED_URL: esc(updateBase + 'latest.json'),
  DOWNLOAD_URL: esc(updateBase + encodeURIComponent(feed.file)),
  VERSION: esc(feed.version),
  INSTALLER: encodeURIComponent(feed.file),
  SIZE_BYTES: esc(String(feed.size)),
  SIZE_HUMAN: esc(sizeHuman),
  SHA256: esc(feed.sha256),
  SHA256_SHORT: esc(feed.sha256.slice(0, 24)),
  RELEASE_DATE: esc(releaseDate),
  NOTES_HTML: notesHtml
};

let html = fs.readFileSync(path.join(root, 'site', 'index.html'), 'utf8');
for (const [k, v] of Object.entries(tokens)) {
  html = html.split('{{' + k + '}}').join(v);
}
const left = html.match(/\{\{[A-Z0-9_]+\}\}/g);
if (left) {
  console.error('[site] 模板仍有未替换变量：' + Array.from(new Set(left)).join(', '));
  process.exit(1);
}

/* 单文件化：内联 CSS / JS / 图标，部署时只需上传 index.html 一个文件 */
const assetsSrc = path.join(root, 'site', 'assets');
const css = fs.readFileSync(path.join(assetsSrc, 'style.css'), 'utf8').replace(/<\/style/gi, '<\\/style');
const js = fs.readFileSync(path.join(assetsSrc, 'site.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
const iconBuf = fs.readFileSync(path.join(assetsSrc, 'app-icon.png'));
const iconUri = 'data:image/png;base64,' + iconBuf.toString('base64');

html = html
  .replace(/<link rel="stylesheet" href="assets\/style\.css">/g, () => '<style>\n' + css + '\n</style>')
  .replace(/<script src="assets\/site\.js"><\/script>/g, () => '<script>\n' + js + '\n</script>')
  .split('assets/app-icon.png').join(iconUri);

const residual = html.match(/(?:href|src)="assets\//g);
if (residual) {
  console.error('[site] 仍有未内联的静态资源引用：' + residual.length + ' 处');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');
fs.copyFileSync(setupPath, path.join(outDir, feed.file));
fs.copyFileSync(feedPath, path.join(outDir, 'latest.json'));
fs.writeFileSync(path.join(outDir, 'update-config.json'), JSON.stringify({ baseUrl: updateBase }, null, 2) + '\n', 'utf8');

console.log('[site] 官网与更新分发目录已生成：' + outDir);
console.log('[site] 官网地址：' + siteUrl + '/');
console.log('[site] 更新源：' + updateBase);
console.log('[site] 版本：' + feed.version + '（' + sizeHuman + '，' + feed.size + ' 字节）');
console.log('[site] 页面：' + path.join(outDir, 'index.html') + '（单文件，已内联样式/脚本/图标）');
console.log('[site] 上传清单：');
console.log('       1) index.html → GitHub 仓库 main 分支根目录');
console.log('       2) ' + feed.file + ' 与 latest.json → GitHub Release v' + feed.version + ' 附件');
