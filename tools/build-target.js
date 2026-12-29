'use strict';
/* 按目标平台调用 electron-builder（不经过 shell，避免不同终端对 ${version} 的展开差异）
 * 用法：
 *   node tools/build-target.js win-arm64
 * 输出：
 *   win-arm64 → dist/RealSys-<version>-win-arm64-setup.exe
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const target = process.argv[2];

function cliPath() {
  const candidates = [
    path.join(root, 'node_modules', 'electron-builder', 'cli.js'),
    path.resolve(root, '..', 'RealSys-App-build', 'node_modules', 'electron-builder', 'cli.js')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  console.error('[build] 找不到 electron-builder，请先在项目目录执行 npm install');
  process.exit(1);
}

let args;
if (target === 'win-arm64') {
  args = [
    '--win', 'nsis', '--arm64',
    '--config.nsis.artifactName=RealSys-' + pkg.version + '-win-arm64-setup.exe'
  ];
} else if (target === 'win-x64') {
  args = ['--win', 'nsis', '--x64'];
} else if (target === 'win-ia32') {
  args = ['--win', 'nsis', '--ia32', '--config.nsis.artifactName=RealSys-' + pkg.version + '-win32-setup.exe'];
} else if (target === 'linux') {
  args = ['--linux', '--x64', '--arm64'];
} else if (target === 'mac') {
  args = ['--mac', '--x64', '--arm64'];
} else {
  console.error('用法: node tools/build-target.js <win-x64|win-arm64|win-ia32|linux|mac>');
  process.exit(1);
}

const r = spawnSync(process.execPath, [cliPath()].concat(args, ['--publish', 'never']), {
  cwd: root,
  stdio: 'inherit',
  env: Object.assign({}, process.env, { CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
});
process.exit(r.status == null ? 1 : r.status);
