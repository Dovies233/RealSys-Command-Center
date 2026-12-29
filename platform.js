'use strict';
/* ============================================================
   跨平台信息
   · 标识当前系统与 CPU 架构，供主进程与更新模块判断能力边界。
   · Windows 专属能力（启动项、清理、优化、游戏中心、自动更新）
     在 macOS / Linux 上统一返回 UNSUPPORTED_PLATFORM，避免调用
     power-shell / reg / cmd 等仅 Windows 存在的程序。
   ============================================================ */
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';
const ARCH = process.arch;

function platformLabel() {
  if (IS_WIN) return 'Windows';
  if (IS_MAC) return 'macOS';
  if (IS_LINUX) return 'Linux';
  return process.platform;
}

function archLabel() {
  if (ARCH === 'x64') return '64 位';
  if (ARCH === 'ia32') return '32 位';
  if (ARCH === 'arm64') return 'ARM64';
  if (ARCH === 'arm') return 'ARM';
  return ARCH;
}

function fullLabel() {
  return platformLabel() + ' ' + archLabel();
}

function unsupported(feature) {
  return {
    ok: false,
    code: 'UNSUPPORTED_PLATFORM',
    unsupported: true,
    platform: process.platform,
    arch: ARCH,
    error: (feature || '该功能') + '仅支持 Windows 系统（当前：' + fullLabel() + '）'
  };
}

module.exports = { IS_WIN, IS_MAC, IS_LINUX, ARCH, platformLabel, archLabel, fullLabel, unsupported };
