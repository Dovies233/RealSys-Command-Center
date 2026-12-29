'use strict';
/* ============================================================
   优化方案：游戏 / 程序 / 系统 三类实用优化
   · 只操作下面白名单里列明的 HKCU 键值与当前电源计划，不接收页面传入的路径
   · 每次「应用」前先把原值写入 userData/tuneup-backup.json（含"原本不存在"）
   · 「恢复原状」按备份写回或删除键值，全程可回滚
   · 「高性能电源计划」按本机实际存在的方案 GUID 设置，不新建、不删除方案
   ============================================================ */
const { execFile } = require('child_process');
const { PS_EXE } = require('./wincompat');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BACKUP = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'RealSys', 'tuneup-backup.json'
);

/* ---------- 白名单定义 ---------- */
const DEFS = [
  /* 游戏优化 */
  { id: 'g1', cat: 'game', title: '游戏模式', desc: '检测到游戏时自动优先分配 CPU / GPU 资源。',
    path: 'HKCU:\\Software\\Microsoft\\GameBar', name: 'AutoGameModeEnabled', type: 'dword', good: 1 },
  { id: 'g2', cat: 'game', title: '关闭游戏后台录制', desc: '关闭 Xbox Game DVR 后台录像，减少显卡与磁盘占用。',
    path: 'HKCU:\\System\\GameConfigStore', name: 'GameDVR_Enabled', type: 'dword', good: 0 },
  { id: 'g3', cat: 'game', title: '关闭游戏栏截图热键', desc: '禁用 Win+G / Win+Alt+PrtSc 触发的截图与录屏。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', name: 'AppCaptureEnabled', type: 'dword', good: 0 },
  { id: 'g4', cat: 'game', title: '关闭鼠标指针加速', desc: '即"提高指针精确度"，关掉后鼠标位移更线性，适合 FPS 瞄准。',
    path: 'HKCU:\\Control Panel\\Mouse', name: 'MouseSpeed', type: 'string', good: '0',
    also: [{ name: 'MouseThreshold1', type: 'string', good: '0' }, { name: 'MouseThreshold2', type: 'string', good: '0' }] },
  { id: 'g5', cat: 'game', title: '高性能电源计划', desc: '切换到本机已有的高性能方案；笔记本插电时帧率更稳，耗电略增。',
    kind: 'plan' },

  /* 程序优化 */
  { id: 'a1', cat: 'app', title: '关闭广告 ID', desc: '停止向应用提供可追踪的广告 ID，减少定向广告推送。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo', name: 'Enabled', type: 'dword', good: 0 },
  { id: 'a2', cat: 'app', title: '关闭开始菜单常用程序', desc: '不在开始菜单显示"最常用"应用列表，菜单更干净。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', name: 'Start_TrackProgs', type: 'dword', good: 0 },
  { id: 'a3', cat: 'app', title: '关闭开始菜单推荐内容', desc: '关闭"为你推荐"的应用与内容展示（Windows 11）。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', name: 'Start_IrisRecommendations', type: 'dword', good: 0 },
  { id: 'a4', cat: 'app', title: '关闭锁屏旋转壁纸与提示', desc: '锁屏不再轮换焦点图与资讯提示，减少后台拉取。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'RotatingLockScreenEnabled', type: 'dword', good: 0 },
  { id: 'a5', cat: 'app', title: '限制后台应用', desc: '阻止 UWP 应用在后台自动唤醒与刷新，省电省内存。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', name: 'GlobalUserDisabled', type: 'dword', good: 1 },
  { id: 'a6', cat: 'app', title: '关闭应用静默推广安装', desc: '停止系统悄悄安装推荐应用与试用软件。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SilentInstalledAppsEnabled', type: 'dword', good: 0 },

  /* 系统优化 */
  { id: 's1', cat: 'sys', title: '关闭窗口动画', desc: '窗口最小化 / 最大化不再做缩放动画，低配机上更跟手。',
    path: 'HKCU:\\Control Panel\\Desktop\\WindowMetrics', name: 'MinAnimate', type: 'string', good: '0' },
  { id: 's2', cat: 'sys', title: '关闭透明效果', desc: '任务栏与开始菜单不再毛玻璃，减少桌面合成开销。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', name: 'EnableTransparency', type: 'dword', good: 0 },
  { id: 's3', cat: 'sys', title: '关闭任务栏动画', desc: '任务栏图标与缩略图不再做淡入淡出动画。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', name: 'TaskbarAnimations', type: 'dword', good: 0 },
  { id: 's4', cat: 'sys', title: '缩略图改为图标', desc: '资源管理器只显示图标不生成缩略图，大文件夹打开更快。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', name: 'IconsOnly', type: 'dword', good: 1 },
  { id: 's5', cat: 'sys', title: '缩短菜单弹出延迟', desc: '菜单显示延迟从默认 400ms 降到 80ms，操作更利落。',
    path: 'HKCU:\\Control Panel\\Desktop', name: 'MenuShowDelay', type: 'string', good: '80' },
  { id: 's6', cat: 'sys', title: '关闭 Windows 错误上报', desc: '程序崩溃不再弹出错误报告并上传，减少后台活动。',
    path: 'HKCU:\\Software\\Microsoft\\Windows\\WindowsErrorReporting', name: 'Disabled', type: 'dword', good: 1 }
];

const byId = (id) => DEFS.find((d) => d.id === String(id));
const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
const norm = (v) => (v == null ? null : String(v));

function execPS(script, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script
    ], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

function readBackup() {
  try { return JSON.parse(fs.readFileSync(BACKUP, 'utf8') || '{}'); }
  catch { return {}; }
}
function writeBackup(b) {
  fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
  fs.writeFileSync(BACKUP, JSON.stringify(b, null, 2), 'utf8');
}

/* 读取所有白名单键值 + 当前电源计划 */
async function scan() {
  const regs = DEFS.filter((d) => d.path).map((d) => ({
    id: d.id, path: d.path,
    names: [d.name].concat((d.also || []).map((x) => x.name))
  }));
  const ps = [
    '$defs=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64(regs) + '")))',
    '$out=@()',
    'foreach($d in $defs){',
    '  $vals=@()',
    '  foreach($n in $d.names){',
    '    $v=$null; $has=$false',
    '    try{ $v=(Get-ItemProperty -Path $d.path -Name $n -ErrorAction Stop).$n; $has=$true }catch{}',
    '    $vals+=@{name=$n;has=$has;value=$v}',
    '  }',
    '  $out+=@{id=$d.id;vals=$vals}',
    '}',
    '$planG=""; $planName=""',
    'try{ $r=powercfg /getactivescheme; if($r -match "([0-9a-fA-F-]{36})"){ $planG=$matches[1].ToLower() } }catch{}',
    'try{ $r2=powercfg /list; $lines=$r2 -split "`r?`n"; foreach($l in $lines){ if($l -match ([regex]::Escape($planG))){ if($l -match "\\(([^)]*)\\)"){ $planName=$matches[1].Trim() }; break } } }catch{}',
    '$hp=""; $hpName=""',
    'try{ $lr=powercfg /list; foreach($l in ($lr -split "`r?`n")){ if(($l -match "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c") -or ($l -match "(?i)high performance")){ if($l -match "([0-9a-fA-F-]{36})"){ $hp=$matches[1].ToLower(); if($l -match "\\(([^)]*)\\)"){ $hpName=$matches[1].Trim() } }; break } } }catch{}',
    '@{items=$out;plan=$planG;planName=$planName;hp=$hp;hpName=$hpName} | ConvertTo-Json -Depth 6 -Compress'
  ].join('\r\n');

  let raw;
  try { raw = JSON.parse((await execPS(ps)).trim() || '{}'); }
  catch (e) { return { ok: false, error: '读取优化状态失败：' + (e.message || e) }; }

  const arr = Array.isArray(raw.items) ? raw.items : (raw.items ? [raw.items] : []);
  const map = {};
  arr.forEach((x) => { map[x.id] = x.vals || []; });
  const backup = readBackup();

  const items = DEFS.map((d) => {
    const base = {
      id: d.id, cat: d.cat, title: d.title, desc: d.desc,
      kind: d.kind || 'reg', backedUp: Object.prototype.hasOwnProperty.call(backup, d.id)
    };
    if (d.kind === 'plan') {
      base.current = String(raw.plan || '');
      base.currentName = String(raw.planName || '未知方案');
      base.target = String(raw.hp || '');
      base.targetName = String(raw.hpName || '高性能');
      base.available = !!raw.hp;
      base.status = !raw.hp ? 'na' : (String(raw.plan || '').toLowerCase() === String(raw.hp || '').toLowerCase() ? 'good' : 'bad');
      return base;
    }
    const vals = map[d.id] || [];
    const expected = [{ name: d.name, type: d.type, good: d.good }].concat(d.also || []);
    const states = expected.map((e) => {
      const found = vals.find((v) => String(v.name).toLowerCase() === String(e.name).toLowerCase());
      if (!found || !found.has) return 'missing';
      return norm(found.value) === norm(e.good) ? 'good' : 'bad';
    });
    base.status = states.every((s) => s === 'good') ? 'good'
      : states.every((s) => s === 'missing') ? 'missing' : 'bad';
    base.current = states.map((s, i) => ({
      name: expected[i].name,
      value: (() => {
        const f = vals.find((v) => String(v.name).toLowerCase() === String(expected[i].name).toLowerCase());
        return f && f.has ? norm(f.value) : null;
      })()
    }));
    return base;
  });

  return {
    ok: true,
    data: { items, planName: String(raw.planName || '未知方案'), backupCount: Object.keys(backup).length }
  };
}

/* 备份当前值（仅在首次修改某项时存） */
function backupItem(d, current) {
  const b = readBackup();
  if (Object.prototype.hasOwnProperty.call(b, d.id)) return;
  if (d.kind === 'plan') {
    b[d.id] = { kind: 'plan', plan: String(current || '') };
  } else {
    const expected = [{ name: d.name }].concat(d.also || []);
    b[d.id] = {
      kind: 'reg', path: d.path,
      vals: expected.map((e) => {
        const c = (current || []).find((x) => String(x.name).toLowerCase() === String(e.name).toLowerCase());
        return { name: e.name, type: e.type || d.type, has: !!(c && c.value !== null), value: c ? c.value : null };
      })
    };
  }
  writeBackup(b);
}

/* 应用优化：ids 为白名单内的 id 数组 */
async function apply(ids) {
  const picked = (Array.isArray(ids) ? ids : []).map(byId).filter(Boolean);
  if (!picked.length) return { ok: false, error: '没有选择任何优化项' };

  // 先读当前状态并备份，再写入目标值 —— 保证回滚到"修改前"而不是"默认值"
  const before = await scan();
  const beforeMap = {};
  if (before.ok) before.data.items.forEach((x) => { beforeMap[x.id] = x; });
  const backup = readBackup();
  for (const d of picked) {
    if (Object.prototype.hasOwnProperty.call(backup, d.id)) continue;
    const cur = beforeMap[d.id];
    if (d.kind === 'plan') {
      if (cur) backup[d.id] = { kind: 'plan', plan: String(cur.current || '') };
    } else if (cur) {
      backup[d.id] = {
        kind: 'reg', path: d.path,
        vals: (cur.current || []).map((c) => ({
          name: c.name,
          type: (d.also || []).concat([{ name: d.name, type: d.type }])
            .find((e) => e.name === c.name).type,
          has: c.value !== null, value: c.value
        }))
      };
    }
  }
  writeBackup(backup);

  const applied = [], failed = [], skipped = [];
  const planItem = picked.find((d) => d.kind === 'plan');
  const regItems = picked.filter((d) => d.path);

  if (regItems.length) {
    const ops = regItems.map((d) => ({
      id: d.id, path: d.path,
      vals: [{ name: d.name, type: d.type, good: d.good }].concat(d.also || []).map((e) => ({
        name: e.name, type: e.type || d.type, value: e.good
      }))
    }));
    const ps = [
      '$ops=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64(ops) + '")))',
      '$res=@()',
      'foreach($o in $ops){',
      '  $ok=$true',
      '  try{',
      '    if(-not (Test-Path $o.path)){ New-Item -Path $o.path -Force | Out-Null }',
      '    foreach($v in $o.vals){',
      '      if($v.type -eq "string"){ New-ItemProperty -Path $o.path -Name $v.name -Value ([string]$v.value) -PropertyType String -Force | Out-Null }',
      '      else { New-ItemProperty -Path $o.path -Name $v.name -Value ([int]$v.value) -PropertyType DWord -Force | Out-Null }',
      '    }',
      '  }catch{ $ok=$false }',
      '  $res+=@{id=$o.id;ok=$ok}',
      '}',
      '$res | ConvertTo-Json -Compress'
    ].join('\r\n');
    let out;
    try { out = JSON.parse((await execPS(ps)).trim() || '[]'); }
    catch (e) { out = []; }
    const res = Array.isArray(out) ? out : [out];
    for (const d of regItems) {
      const r = res.find((x) => x && x.id === d.id);
      if (r && r.ok) applied.push(d.id); else failed.push(d.id);
    }
  }

  if (planItem) {
    // 先在扫描结果里确认本机存在高性能方案，再设置
    const s = await scan();
    const p = s.data && s.data.items.find((x) => x.id === 'g5');
    if (s.ok && p && p.available && p.target) {
      const ps = 'try{ powercfg /setactive ' + p.target + '; "OK" }catch{ "FAIL" }';
      const out = (await execPS(ps)).trim();
      if (out.indexOf('OK') >= 0) applied.push('g5'); else failed.push('g5');
    } else skipped.push('g5');
  }

  return { ok: true, applied, failed, skipped, backupCount: Object.keys(readBackup()).length };
}

/* 恢复原状：按备份写回；原本不存在的键则删除 */
async function restore(ids) {
  const list = (Array.isArray(ids) ? ids : []).map(String);
  const b = readBackup();
  const picked = list.filter((id) => Object.prototype.hasOwnProperty.call(b, id));
  if (!picked.length) return { ok: false, error: '这些项目没有可恢复的备份' };

  const ops = picked.map((id) => ({ id, bak: b[id] }));
  const ps = [
    '$ops=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64(ops) + '")))',
    '$res=@()',
    'foreach($o in $ops){',
    '  $ok=$true',
    '  try{',
    '    if($o.bak.kind -eq "plan"){ if($o.bak.plan){ powercfg /setactive $o.bak.plan } }',
    '    else {',
    '      foreach($v in $o.bak.vals){',
    '        if($v.has){',
    '          if($v.type -eq "string"){ New-ItemProperty -Path $o.bak.path -Name $v.name -Value ([string]$v.value) -PropertyType String -Force | Out-Null }',
    '          else { New-ItemProperty -Path $o.bak.path -Name $v.name -Value ([int]$v.value) -PropertyType DWord -Force | Out-Null }',
    '        } else { Remove-ItemProperty -Path $o.bak.path -Name $v.name -ErrorAction SilentlyContinue }',
    '      }',
    '    }',
    '  }catch{ $ok=$false }',
    '  $res+=@{id=$o.id;ok=$ok}',
    '}',
    '$res | ConvertTo-Json -Compress'
  ].join('\r\n');
  let out;
  try { out = JSON.parse((await execPS(ps)).trim() || '[]'); }
  catch (e) { out = []; }
  const res = Array.isArray(out) ? out : [out];
  const restored = [];
  for (const id of picked) {
    const r = res.find((x) => x && x.id === id);
    if (r && r.ok) { restored.push(id); delete b[id]; }
  }
  writeBackup(b);
  return { ok: true, restored, failed: picked.filter((x) => !restored.includes(x)), backupCount: Object.keys(b).length };
}

module.exports = { scan, apply, restore, defs: DEFS };
