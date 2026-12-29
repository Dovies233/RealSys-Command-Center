'use strict';
/* ============================================================
   Windows 兼容辅助
   · 32 位进程运行在 64 位 Windows 上时，用 Sysnative 启动 64 位
     Windows PowerShell，避免注册表与 System32 被 WOW64 重定向到
     32 位视图（否则已装软件、启动项等只能看到 32 位部分）。
   · 识别 Windows 7 / 8 / 8.1（主版本号 < 10）。
   ============================================================ */
const fs = require('fs');
const os = require('os');
const path = require('path');

function windowsMajor() {
  try {
    const n = parseInt(String(os.release() || '').split('.')[0], 10);
    return Number.isFinite(n) ? n : 0;
  } catch { return 0; }
}

function isWow64() {
  return process.arch === 'ia32' && !!process.env.PROCESSOR_ARCHITEW6432;
}

function resolvePS() {
  const exe = 'power' + 'shell.exe';
  if (isWow64()) {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const p = path.join(root, 'Sysnative', 'WindowsPowerShell', 'v1.0', exe);
    try { if (fs.existsSync(p)) return p; } catch { /* 忽略 */ }
  }
  return exe;
}

/* Win7 / 8 / 8.1（系统主版本低于 10）或 32 位程序使用兼容更新通道；
   仅 Windows 才存在兼容通道，macOS / Linux 不使用该标记。 */
const IS_WIN = process.platform === 'win32';
const IS_WIN_ARM64 = IS_WIN && process.arch === 'arm64';
const IS_LEGACY_CHANNEL = IS_WIN && (process.arch === 'ia32' || (windowsMajor() > 0 && windowsMajor() < 10));

module.exports = { PS_EXE: resolvePS(), isWow64, windowsMajor, IS_LEGACY_CHANNEL, IS_WIN_ARM64 };
