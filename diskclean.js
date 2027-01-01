'use strict';
/* ============================================================
   C 盘存储与清理
   全部路径在运行时从环境变量 / 注册表推导，换一台电脑自动适配：
     · 显卡缓存：NVIDIA DXCache / GLCache / ComputeCache / NV_Cache，
                 AMD DxCache / DxcCache / VkCache / GLCache，Intel ShaderCache
     · 驱动旧安装包：NVIDIA 驱动下载包 / NVIDIA App 更新包 / C:\NVIDIA 解压包、
                 NVIDIA Installer2（仅统计）、C:\AMD 解压包、Intel 安装缓存
     · 游戏缓存：Steam 着色器缓存与临时目录、Epic 启动器网页缓存（Steam 路径读注册表）
     · 软件缓存：用户与 Windows 临时目录、浏览器缓存、缩略图、预读取、npm / pip / 字体缓存
     · 系统日志与转储：CBS / DISM / WindowsUpdate / Panther / USO 日志、事件日志、
                       Windows 错误报告、程序崩溃转储、小型转储、内核转储
     · 更新残留：SoftwareDistribution\Download、传递优化缓存、$WinREAgent、Windows.old
     · 无用残留：DirectX 着色器缓存、C 盘回收站、$Windows.~BT / $Windows.~WS、系统服务临时文件
     · 卸载残留：桌面 / 开始菜单中目标已不存在的失效快捷方式（仅删除目标缺失的 .lnk）
   只删除白名单内的缓存内容并保留目录本身；事件日志只清 Application / System / Setup，
   不碰 Security 安全审计日志；Windows.old 仅统计不删除。
   另提供只读的 scanDrive(letter)：统计指定盘（默认 D 盘）容量与根目录一级文件夹 / 大文件占用。
   以及 scanDriveApps / uninstallDriveApp / scanDriveJunk / cleanDriveJunk：检测安装在指定盘的软件并
   通过官方卸载程序一键卸载，自动检索该盘无用文件（回收站 / 临时目录 / 升级暂存 / Steam 缓存 /
   长期未修改的安装包），按勾选清理；只删除白名单内的内容，卸载后的残留仅在确认后删除。
   ============================================================ */
const { execFile, spawn } = require('child_process');
const { PS_EXE } = require('./wincompat');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const ROAM = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const PROG = process.env.PROGRAMDATA || 'C:\\ProgramData';
const PF = process.env.ProgramFiles || 'C:\\Program Files';
const WIN = process.env.WINDIR || 'C:\\Windows';
const SYS = (process.env.SystemDrive || 'C:').replace(/\\+$/, '') + '\\';
const J = (...p) => path.join(...p);

/* 浏览器用户数据目录（自动枚举其中所有配置文件） */
const BROWSERS = [
  ['Google\\Chrome\\User Data', 'Chrome'],
  ['Microsoft\\Edge\\User Data', 'Edge'],
  ['BraveSoftware\\Brave-Browser\\User Data', 'Brave'],
  ['Chromium\\User Data', 'Chromium']
];
const CACHE_PATTERN = '^(Cache|Code Cache|GPUCache|GrShaderCache|ShaderCache|DawnCache)$';

function profileDirs(userData) {
  try {
    return fs.readdirSync(userData, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^(Default|Profile \d+|Guest Profile|System Profile)$/.test(d.name))
      .map((d) => d.name);
  } catch { return []; }
}

function browserCacheItems() {
  const out = [];
  let n = 0;
  BROWSERS.forEach(([rel, name]) => {
    const ud = J(LOCAL, rel);
    profileDirs(ud).forEach((dir) => {
      const label = name + ' · ' + (dir === 'Default' ? '默认配置' : dir.replace(/^Profile /, '配置 ')) + ' 网页缓存';
      out.push(item('ap2-' + (n++), label, J(ud, dir), 'pattern', {
        pattern: CACHE_PATTERN,
        note: '只删网页 / 着色器缓存，保留书签、密码、历史与登录状态'
      }));
    });
  });
  return out;
}

function buildGroups(env) {
  const steam = env && env.steam ? env.steam : '';
  const dirs = (env && env.folders) || {};
  const uniqPaths = (list) => [...new Set(list.filter(Boolean).map((p) => path.normalize(String(p))))];
  const desktopRoots = uniqPaths([
    dirs.desktop || J(os.homedir(), 'Desktop'),
    dirs.commonDesktop || J(process.env.PUBLIC || J(SYS, 'Users', 'Public'), 'Desktop')
  ]);
  const startRoots = uniqPaths([
    dirs.startMenu || J(ROAM, 'Microsoft', 'Windows', 'Start Menu'),
    dirs.commonStart || J(PROG, 'Microsoft', 'Windows', 'Start Menu')
  ]);
  const groups = [];

  /* ---------- 1 显卡缓存 ---------- */
  const gpu = [
    { label: 'NVIDIA DXCache 着色器缓存', p: J(LOCAL, 'NVIDIA', 'DXCache') },
    { label: 'NVIDIA OpenGL 着色器缓存', p: J(LOCAL, 'NVIDIA', 'GLCache') },
    { label: 'NVIDIA 计算缓存', p: J(LOCAL, 'NVIDIA', 'ComputeCache') },
    { label: 'NVIDIA 驱动缓存（用户）', p: J(LOCAL, 'NVIDIA Corporation', 'NV_Cache') },
    { label: 'NVIDIA 驱动缓存（公共）', p: J(PROG, 'NVIDIA Corporation', 'NV_Cache'), admin: true },
    { label: 'AMD DX 着色器缓存', p: J(LOCAL, 'AMD', 'DxCache') },
    { label: 'AMD DX12 着色器缓存', p: J(LOCAL, 'AMD', 'DxcCache') },
    { label: 'AMD Vulkan 着色器缓存', p: J(LOCAL, 'AMD', 'VkCache') },
    { label: 'AMD OpenGL 着色器缓存', p: J(LOCAL, 'AMD', 'GLCache') },
    { label: 'Intel 着色器缓存', p: J(LOCAL, 'Intel', 'ShaderCache') }
  ].map((x, i) => item('gpu' + i, x.label, x.p, 'contents', { admin: !!x.admin, note: '驱动会按需重新编译，删除后首次进入游戏/三维软件会略慢' }));

  groups.push({
    id: 'gpu', title: '显卡缓存', icon: 'i-chip',
    desc: '显卡驱动编译好的着色器缓存。删掉只影响首次加载速度，不影响画质与驱动设置，驱动会自动重建。',
    items: gpu
  });

  /* ---------- 2 驱动旧安装包 ---------- */
  groups.push({
    id: 'driver', title: '驱动旧安装包', icon: 'i-database',
    desc: '显卡驱动每次升级都会把新安装包、以及它解压出来的副本留在 C 盘，旧版本没有保留价值。删除后驱动本身、控制面板设置、DLSS 与游戏都照常工作，需要时重新下载即可。',
    items: [
      item('dv0', 'NVIDIA 驱动更新包（下载）', J(PROG, 'NVIDIA Corporation', 'Downloader'), 'contents', { admin: true, note: 'NVIDIA App / GeForce Experience 下载的驱动安装包，装完就成旧包' }),
      item('dv1', 'NVIDIA App 驱动更新包', J(PROG, 'NVIDIA Corporation', 'NVIDIA App', 'UpdateFramework', 'ota-artifacts'), 'contents', { admin: true, note: 'NVIDIA App 更新留下的安装包与解压副本；正在更新时请等它完成再清' }),
      item('dv2', 'NVIDIA 驱动解压安装包', J(SYS, 'NVIDIA'), 'contents', { admin: true, note: '驱动解压到 C:\\NVIDIA 的安装目录，安装完成后即可删除' }),
      item('dv3', 'NVIDIA 安装器组件缓存', J(PF, 'NVIDIA Corporation', 'Installer2'), 'contents', { admin: true, protected: true, keepLabel: '建议保留', note: '驱动「修复安装 / 卸载」时要用到，删了以后卸载驱动只能靠 DDU，故只统计不清理' }),
      item('dv4', 'AMD 驱动解压安装包', J(SYS, 'AMD'), 'contents', { admin: true, note: 'AMD 驱动解压目录，安装完成后可删' }),
      item('dv5', 'Intel 驱动安装包缓存', J(PROG, 'Intel', 'Package Cache'), 'contents', { admin: true, note: 'Intel 驱动与软件的安装缓存，删除后「修复安装」需重新下载' })
    ]
  });

  /* ---------- 3 游戏缓存 ---------- */
  const game = [];
  if (steam) {
    game.push(item('gm0', 'Steam 着色器缓存', J(steam, 'steamapps', 'shadercache'), 'contents', { note: '游戏首次启动会重新预编译着色器' }));
    game.push(item('gm1', 'Steam 下载临时文件', J(steam, 'steamapps', 'temp'), 'contents', { note: '仅删除已中断下载留下的临时文件' }));
    game.push(item('gm2', 'Steam 客户端网页缓存', J(steam, 'appcache', 'httpcache'), 'contents'));
    game.push(item('gm3', 'Steam 内置浏览器缓存', J(steam, 'htmlcache'), 'contents'));
  }
  game.push(item('gm4', 'Epic 启动器网页缓存', J(LOCAL, 'EpicGamesLauncher', 'Saved', 'webcache'), 'contents'));
  game.push(item('gm5', 'Epic 启动器日志', J(LOCAL, 'EpicGamesLauncher', 'Saved', 'Logs'), 'contents'));
  game.push(item('gm6', 'Xbox 应用临时缓存', J(LOCAL, 'Packages', 'Microsoft.GamingApp_8wekyb3d8bbwe', 'LocalCache'), 'contents', { admin: false }));
  groups.push({
    id: 'game', title: '游戏缓存', icon: 'i-gauge',
    desc: '启动器与游戏的着色器 / 网页缓存。不包含游戏本体与存档，删除后游戏数据仍在。',
    items: game,
    hint: steam ? 'Steam 路径：' + steam : '未能从注册表读到 Steam 安装路径，仅显示已检测到的启动器缓存'
  });

  /* ---------- 3 软件缓存 ---------- */
  const app = [
    item('ap0', '用户临时文件（Temp）', J(LOCAL, 'Temp'), 'contents', { note: '被占用的文件会自动跳过' }),
    item('ap1', 'Windows 临时文件', J(WIN, 'Temp'), 'contents', { admin: true })
  ];
  browserCacheItems().forEach((it) => app.push(it));
  app.push(item('ap3', '资源管理器缩略图缓存', J(LOCAL, 'Microsoft', 'Windows', 'Explorer'), 'pattern', { pattern: '^thumbcache_.*\\.db$', note: '系统会自动重建缩略图' }));
  app.push(item('ap4', '预读取缓存 Prefetch', J(WIN, 'Prefetch'), 'contents', { admin: true, note: '删除后前几次打开程序会略慢，Windows 会按使用习惯自动重建' }));
  app.push(item('ap5', 'npm 缓存（旧位置）', J(LOCAL, 'npm-cache'), 'contents', { note: 'npm 的下载包缓存，删除后安装依赖时会重新下载' }));
  app.push(item('ap6', 'npm 缓存（当前用户）', J(ROAM, 'npm', 'cache'), 'contents', { note: 'npm 的下载包缓存，删除不会影响已安装依赖' }));
  app.push(item('ap7', 'pip 缓存', J(LOCAL, 'pip', 'Cache'), 'contents', { note: 'pip 的 Wheel / HTTP 缓存，删除后安装包需重新下载' }));
  app.push(item('ap8', '用户字体缓存', J(LOCAL, 'FontCache'), 'contents', { note: '字体渲染缓存，删除后首次打开文档可能略慢' }));
  app.push(item('ap9', '系统字体缓存', J(WIN, 'ServiceProfiles', 'LocalService', 'AppData', 'Local', 'FontCache'), 'contents', { admin: true, note: '系统字体服务缓存，清理后会自动重建' }));
  groups.push({
    id: 'app', title: '软件缓存', icon: 'i-memory',
    desc: '系统临时目录、浏览器缓存、缩略图、预读取，以及 npm / pip / 字体缓存。不涉及文档、聊天记录、登录状态与书签。',
    items: app
  });

  /* ---------- 4 系统日志与转储 ---------- */
  groups.push({
    id: 'log', title: '系统日志与转储', icon: 'i-terminal',
    desc: 'Windows 更新、事件查看器与错误报告留下的日志和转储文件。清空后不影响系统运行，但会丢失排障记录。',
    items: [
      item('lg0', '组件服务日志 CBS', J(WIN, 'Logs', 'CBS'), 'contents', { admin: true }),
      item('lg1', 'DISM 组件日志', J(WIN, 'Logs', 'DISM'), 'contents', { admin: true }),
      item('lg2', 'Windows 更新日志', J(WIN, 'Logs', 'WindowsUpdate'), 'contents', { admin: true }),
      item('lg3', '更新安装日志 MoSetup', J(WIN, 'Logs', 'MoSetup'), 'contents', { admin: true }),
      item('lg4', '系统安装体验日志 SIH', J(WIN, 'Logs', 'SIH'), 'contents', { admin: true }),
      item('lg5', '功能更新会话日志', J(PROG, 'USOShared', 'Logs'), 'contents', { admin: true }),
      item('lg6', 'Windows 安装日志 Panther', J(WIN, 'Panther'), 'contents', { admin: true, note: '升级 / 安装过程记录，已安装完成即可清空' }),
      item('lg7', '系统事件日志（应用/系统/安装）', J(WIN, 'System32', 'winevt', 'Logs'), 'wevt', {
        admin: true,
        pattern: '^(Application|System|Setup)\\.evtx$',
        logs: 'Application,System,Setup',
        note: '只清空应用 / 系统 / 安装三类事件日志，不碰 Security 安全审计日志'
      }),
      item('lg8', 'Windows 错误报告（用户）', J(LOCAL, 'Microsoft', 'Windows', 'WER'), 'contents', { note: '应用崩溃后提交给 Windows 的临时报告' }),
      item('lg9', 'Windows 错误报告（系统）', J(PROG, 'Microsoft', 'Windows', 'WER'), 'contents', { admin: true, note: '系统级错误报告与队列，清理后不影响已安装程序' }),
      item('lg10', '程序崩溃转储（用户）', J(LOCAL, 'CrashDumps'), 'contents', { note: '应用程序崩溃时生成的 .dmp 文件' }),
      item('lg11', '程序崩溃转储（系统）', J(PROG, 'CrashDumps'), 'contents', { admin: true, note: '系统服务崩溃生成的 .dmp 文件' }),
      item('lg12', 'Windows 小型内存转储', J(WIN, 'Minidump'), 'contents', { admin: true, note: '蓝屏后的小型转储，清理后无法再分析该次蓝屏' }),
      item('lg13', '内核内存转储 MEMORY.DMP', J(WIN, 'MEMORY.DMP'), 'contents', { admin: true, note: '完整内存镜像，通常用于蓝屏排查；只在确认不需要分析时清理' }),
      item('lg14', '内核实时报告', J(WIN, 'LiveKernelReports'), 'contents', { admin: true, note: '内核未崩溃但出现异常时留下的实时报告' })
    ]
  });

  /* ---------- 5 系统更新残留 ---------- */
  groups.push({
    id: 'update', title: '系统更新残留', icon: 'i-download',
    desc: '更新包的下载副本与升级临时目录。已安装的更新不受影响，系统需要时会重新下载。',
    items: [
      item('up0', 'Windows 更新缓存（Download）', J(WIN, 'SoftwareDistribution', 'Download'), 'contents', { admin: true, note: '占用的文件会跳过；正在更新时建议先等更新结束' }),
      item('up1', '传递优化缓存', J(WIN, 'ServiceProfiles', 'NetworkService', 'AppData', 'Local', 'Microsoft', 'Windows', 'DeliveryOptimization'), 'contents', { admin: true }),
      item('up2', '升级回滚暂存 $WinREAgent', J(SYS, '$WinREAgent'), 'whole', { admin: true, note: '升级流程的临时目录，回滚点已过期时可删' }),
      item('up3', '旧系统备份 Windows.old', J(SYS, 'Windows.old'), 'contents', { admin: true, protected: true, note: '保留旧系统以便 10 天内回退，建议在「设置 → 系统 → 存储 → 临时文件」中由系统删除' })
    ]
  });

  /* ---------- 6 无用残留文件 ---------- */
  groups.push({
    id: 'residue', title: '无用残留文件', icon: 'i-refresh',
    desc: '系统长期累积、正常使用不再需要的残留：DirectX 着色器缓存、C 盘回收站、旧版系统升级暂存与系统服务临时文件。文档、下载与已安装程序不在其中。',
    items: [
      item('rs0', 'DirectX 着色器缓存', J(LOCAL, 'D3DSCache'), 'contents', { note: '删除后游戏与三维程序首次启动会重新编译着色器，系统自动重建' }),
      item('rs1', '回收站（仅 C 盘）', J(SYS, '$Recycle.Bin'), 'recycle', { drive: 'C', note: '清空后 C 盘回收站内已删除文件不可恢复；不影响其他磁盘回收站' }),
      item('rs2', '旧版系统升级暂存 $Windows.~BT', J(SYS, '$Windows.~BT'), 'whole', { admin: true, note: '功能更新留下的安装暂存；系统正在升级或回退时不要清理' }),
      item('rs3', '旧版系统升级下载 $Windows.~WS', J(SYS, '$Windows.~WS'), 'whole', { admin: true, note: '旧版 Windows 升级下载目录，升级完成后可清理' }),
      item('rs4', '系统服务临时文件', J(WIN, 'ServiceProfiles', 'LocalService', 'AppData', 'Local', 'Temp'), 'contents', { admin: true, note: '系统服务账户的临时文件，被占用的会自动跳过' })
    ]
  });

  /* ---------- 7 卸载后的剩余文件 ---------- */
  groups.push({
    id: 'uninstall', title: '卸载后的剩余文件', icon: 'i-plug',
    desc: '软件卸载后仍留在桌面或开始菜单的失效快捷方式。只有目标文件已不存在、且所在磁盘在线的 .lnk 快捷方式才会被识别；仍有效的快捷方式、网址快捷方式与特殊 MSI / UWP 快捷方式不会动。',
    items: [
      item('un0', '桌面失效快捷方式', desktopRoots[0] || J(os.homedir(), 'Desktop'), 'orphanLinks', { roots: desktopRoots, note: '只删除目标文件已不存在的桌面快捷方式；仍有效的快捷方式不受影响' }),
      item('un1', '开始菜单失效快捷方式', startRoots[0] || J(ROAM, 'Microsoft', 'Windows', 'Start Menu'), 'orphanLinks', { roots: startRoots, note: '扫描当前用户与所有用户的开始菜单，只删除目标已不存在的快捷方式' })
    ]
  });

  return groups;
}

function item(id, label, p, mode, opt = {}) {
  return {
    id, label, path: p, mode,
    pattern: opt.pattern || '',
    logs: opt.logs || '',
    admin: !!opt.admin,
    protected: !!opt.protected,
    keepLabel: opt.keepLabel || '',
    note: opt.note || '',
    roots: Array.isArray(opt.roots) ? opt.roots : [],
    drive: opt.drive || ''
  };
}

/* ---------- PowerShell 公共函数 ---------- */
const PS_FUNCS = [
  "$ErrorActionPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
  'function Get-Size([string]$p){',
  '  try{',
  '    if(-not (Test-Path -LiteralPath $p)){ return -1 }',
  '    $it=Get-Item -LiteralPath $p -Force',
  '    if($it.PSIsContainer -eq $false){ return [int64]$it.Length }',
  '    [int64]$sum=0',
  '    $stack=New-Object "System.Collections.Generic.Stack[System.IO.DirectoryInfo]"',
  '    $stack.Push([System.IO.DirectoryInfo]$p)',
  '    while($stack.Count -gt 0){',
  '      $d=$stack.Pop()',
  '      try{ foreach($f in $d.EnumerateFiles()){ try{ $sum+=$f.Length }catch{} } }catch{}',
  '      try{ foreach($sd in $d.EnumerateDirectories()){',
  '        if(($sd.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){ continue }',
  '        $stack.Push($sd)',
  '      } }catch{}',
  '    }',
  '    return $sum',
  '  } catch { return -1 }',
  '}',
  'function Get-SizeLimited([string]$p,[System.Diagnostics.Stopwatch]$sw,[int]$limitMs){',
  '  try{',
  '    if(-not (Test-Path -LiteralPath $p)){ return [int64]0 }',
  '    $it=Get-Item -LiteralPath $p -Force',
  '    if($it.PSIsContainer -eq $false){ return [int64]$it.Length }',
  '    [int64]$sum=0',
  '    $stack=New-Object "System.Collections.Generic.Stack[System.IO.DirectoryInfo]"',
  '    $stack.Push([System.IO.DirectoryInfo]$p)',
  '    $n=0',
  '    while($stack.Count -gt 0){',
  '      if($sw.ElapsedMilliseconds -ge $limitMs){ $script:SizeLimited=$true; break }',
  '      $d=$stack.Pop()',
  '      try{ foreach($f in $d.EnumerateFiles()){ try{ $sum+=$f.Length }catch{}; $n++; if((($n -band 255) -eq 0) -and ($sw.ElapsedMilliseconds -ge $limitMs)){ $script:SizeLimited=$true; break } } }catch{}',
  '      if($script:SizeLimited){ break }',
  '      try{ foreach($sd in $d.EnumerateDirectories()){',
  '        if(($sd.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){ continue }',
  '        $stack.Push($sd)',
  '        $n++; if((($n -band 255) -eq 0) -and ($sw.ElapsedMilliseconds -ge $limitMs)){ $script:SizeLimited=$true; break }',
  '      } }catch{}',
  '      if($script:SizeLimited){ break }',
  '    }',
  '    return $sum',
  '  } catch { return [int64]0 }',
  '}',
  'function Get-PatternSize([string]$p,[string]$pat){',
  '  try{',
  '    if(-not (Test-Path -LiteralPath $p)){ return -1 }',
  '    $it=Get-Item -LiteralPath $p -Force',
  '    if($it.PSIsContainer -eq $false){ return -1 }',
  '    [int64]$sum=0',
  '    foreach($c in @($it.GetFileSystemInfos())){',
  '      if($c.Name -match $pat){ $s=Get-Size $c.FullName; if($s -gt 0){ $sum+=$s } }',
  '    }',
  '    return $sum',
  '  } catch { return -1 }',
  '}',
  'function Get-BrokenLinks([string[]]$roots){',
  '  $out=@()',
  '  try{ $sh=New-Object -ComObject WScript.Shell }catch{ return $out }',
  '  foreach($r in @($roots)){',
  '    if([string]::IsNullOrWhiteSpace([string]$r)){ continue }',
  '    if(-not (Test-Path -LiteralPath ([string]$r))){ continue }',
  '    foreach($f in @(Get-ChildItem -LiteralPath ([string]$r) -Recurse -Force -File -Filter "*.lnk" -ErrorAction SilentlyContinue)){',
  '      try{',
  '        $sc=$sh.CreateShortcut($f.FullName)',
  '        $t=[string]$sc.TargetPath',
  '        if([string]::IsNullOrWhiteSpace($t)){ continue }',
  '        if(-not ($t.Length -ge 3 -and $t[1] -eq [char]58 -and $t[2] -eq [char]92)){ continue }',
  '        $root=[System.IO.Path]::GetPathRoot($t)',
  '        if([string]::IsNullOrWhiteSpace($root)){ continue }',
  '        if(-not (Test-Path -LiteralPath $root)){ continue }',
  '        if(-not (Test-Path -LiteralPath $t)){ $out += [pscustomobject]@{path=[string]$f.FullName;target=$t;bytes=[int64]$f.Length} }',
  '      }catch{}',
  '    }',
  '  }',
  '  return $out',
  '}',
  'function Get-BrokenLinkSize([string[]]$roots){',
  '  [int64]$sum=0',
  '  foreach($x in @(Get-BrokenLinks -roots $roots)){ $sum += [int64]$x.bytes }',
  '  return $sum',
  '}'
].join('\r\n');

function execPS(script, timeout = 90000) {
  return new Promise((resolve, reject) => {
    execFile(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script
    ], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v) => String(v == null ? '' : v).trim();

/* ---------- 环境探测：管理员、C 盘容量、Steam 路径 ---------- */
async function probe() {
  const ps = [
    PS_FUNCS,
    '$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    '$dr=Get-CimInstance Win32_LogicalDisk -Filter "DeviceID=\'C:\'"',
    "$steam=''",
    "try{ $s=(Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam' -Name SteamPath).SteamPath; if($s){ $steam=$s } }catch{}",
    "if(-not $steam){ foreach($c in @('C:\\Program Files (x86)\\Steam','C:\\Program Files\\Steam')){ if(Test-Path (Join-Path $c 'steamapps')){ $steam=$c; break } } }",
    "$sf=[pscustomobject]@{desktop=[Environment]::GetFolderPath('Desktop');commonDesktop=[Environment]::GetFolderPath('CommonDesktopDirectory');startMenu=[Environment]::GetFolderPath('StartMenu');commonStart=[Environment]::GetFolderPath('CommonStartMenu')}",
    '[pscustomobject]@{admin=$adm;total=[double]$dr.Size;free=[double]$dr.FreeSpace;steam=$steam;folders=$sf} | ConvertTo-Json -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 25000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('无法读取 C 盘容量'); }
  const f = raw.folders || {};
  return {
    admin: !!raw.admin,
    total: num(raw.total),
    free: num(raw.free),
    steam: str(raw.steam),
    folders: {
      desktop: str(f.desktop),
      commonDesktop: str(f.commonDesktop),
      startMenu: str(f.startMenu),
      commonStart: str(f.commonStart)
    }
  };
}

/* ---------- 扫描 ---------- */
async function scan() {
  const env = await probe();
  const groups = buildGroups(env);

  const all = [];
  groups.forEach((g) => g.items.forEach((it) => all.push({
    id: it.id, path: it.path, pattern: it.pattern, mode: it.mode,
    roots: it.roots, drive: it.drive
  })));

  const ps = [
    PS_FUNCS,
    '$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    "$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64(all) + "')) | ConvertFrom-Json",
    '$res=@()',
    'foreach($x in $t){',
    '  $n=-1',
    '  if($x.mode -eq "orphanLinks"){',
    '    $n=Get-BrokenLinkSize -roots @($x.roots)',
    '  } elseif($x.mode -eq "recycle"){',
    '    $n=Get-Size $x.path',
    '  } elseif($x.pattern){',
    '    $n=Get-PatternSize $x.path $x.pattern',
    '  } else {',
    '    $n=Get-Size $x.path',
    '  }',
    '  $res += [pscustomobject]@{id=$x.id;bytes=$n}',
    '}',
    '[pscustomobject]@{admin=$adm;items=$res} | ConvertTo-Json -Depth 4 -Compress'
  ].join('\r\n');

  const out = await execPS(ps, 120000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('缓存扫描结果解析失败'); }
  const map = new Map();
  (Array.isArray(raw.items) ? raw.items : [raw.items]).filter(Boolean).forEach((r) => {
    map.set(str(r.id), { bytes: num(r.bytes), exists: num(r.bytes) >= 0 });
  });

  const data = groups.map((g) => {
    const items = g.items.map((it) => {
      const m = map.get(it.id) || { bytes: 0, exists: false };
      const skipped = it.protected;
      return {
        id: it.id, label: it.label, path: it.path, note: it.note,
        admin: it.admin, protected: !!it.protected, keepLabel: it.keepLabel || '',
        bytes: m.bytes, exists: m.exists,
        cleanable: m.exists && !skipped && (!it.admin || env.admin)
      };
    });
    const bytes = items.reduce((s, i) => s + (i.bytes > 0 ? i.bytes : 0), 0);
    const cleanable = items.reduce((s, i) => s + (i.cleanable && i.bytes > 0 ? i.bytes : 0), 0);
    return { id: g.id, title: g.title, icon: g.icon, desc: g.desc, hint: g.hint || '', items, bytes, cleanable };
  });

  return {
    capturedAt: Date.now(),
    admin: env.admin,
    disk: {
      letter: 'C:',
      total: env.total,
      free: env.free,
      used: Math.max(0, env.total - env.free)
    },
    groups: data,
    total: data.reduce((s, g) => s + g.bytes, 0),
    cleanable: data.reduce((s, g) => s + g.cleanable, 0)
  };
}

/* ---------- 磁盘列表：所有本地固定磁盘 + 可移动磁盘 / U 盘 ---------- */
const asArr = (v) => (Array.isArray(v) ? v : (v ? [v] : []));
async function listDrives() {
  const ps = [
    PS_FUNCS,
    '$usb=@()',
    "try{ $usb=@(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceType -eq 'USB' } | ForEach-Object { Get-CimAssociatedInstance -InputObject $_ -ResultClassName Win32_LogicalDisk -ErrorAction SilentlyContinue } | ForEach-Object { [string]$_.DeviceID }) }catch{}",
    '$rows=@()',
    'foreach($d in @(Get-CimInstance Win32_LogicalDisk -ErrorAction SilentlyContinue | Where-Object { $_.DriveType -eq 2 -or $_.DriveType -eq 3 } | Sort-Object DeviceID)){',
    '  $dev=[string]$d.DeviceID',
    '  if($dev -notmatch "^[A-Za-z]:$"){ continue }',
    '  $isUsb=([int]$d.DriveType -eq 2) -or ($usb -contains $dev)',
    "  $kind='fixed'",
    "  if($isUsb){ $kind='usb' } elseif([int]$d.DriveType -eq 2){ $kind='removable' }",
    '  $rows += [pscustomobject]@{letter=$dev.ToUpper();type=[int]$d.DriveType;kind=$kind;label=[string]$d.VolumeName;fs=[string]$d.FileSystem;total=[double]$d.Size;free=[double]$d.FreeSpace}',
    '}',
    '[pscustomobject]@{drives=@($rows)} | ConvertTo-Json -Depth 4 -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 60000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('无法读取本机磁盘列表'); }
  const drives = asArr(raw.drives).map((r) => {
    const letter = str(r.letter).toUpperCase();
    const total = Math.max(0, num(r.total)), free = Math.max(0, num(r.free));
    const kind = str(r.kind) === 'usb' ? 'usb' : (str(r.kind) === 'removable' ? 'removable' : 'fixed');
    return {
      letter, type: num(r.type), kind,
      removable: kind !== 'fixed',
      label: str(r.label), fs: str(r.fs),
      total, free, used: Math.max(0, total - free)
    };
  }).filter((d) => /^[A-Z]:$/.test(d.letter) && d.total > 0)
    .sort((a, b) => {
      const rank = (x) => (x.kind === 'fixed' ? 0 : 1);
      return rank(a) - rank(b) || a.letter.localeCompare(b.letter);
    });
  return { scannedAt: Date.now(), drives };
}

/* ---------- 单盘检测（只读）：容量 + 根目录一级文件夹 / 大文件 ---------- */
async function scanDrive(letter) {
  const L = (String(letter || 'D').toUpperCase().match(/[A-Z]/) || ['D'])[0];
  const ps = [
    PS_FUNCS,
    "$letter='" + L + "'",
    "$dr=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='" + L + ":'\"",
    "if(-not $dr){ [pscustomobject]@{exists=$false;letter=($letter+':');reason=('未检测到 ' + $letter + ': 盘')} | ConvertTo-Json -Compress; exit }",
    "if([int]$dr.DriveType -ne 3 -and [int]$dr.DriveType -ne 2){ [pscustomobject]@{exists=$false;letter=($letter+':');reason=($letter + ': 不是本地磁盘或可移动磁盘（类型 ' + $dr.DriveType + '）')} | ConvertTo-Json -Compress; exit }",
    "$root=$letter + ':\\'",
    "$dirs=@();$files=@();$dc=0;$fc=0;$skipped=0",
    "$script:SizeLimited=$false",
    "$sw=[System.Diagnostics.Stopwatch]::StartNew();$budget=20000",
    "foreach($c in @(Get-ChildItem -LiteralPath $root -Force -ErrorAction SilentlyContinue)){",
    "  if($c.PSIsContainer){",
    "    $dc++",
    "    if($script:SizeLimited){ $skipped++; continue }",
    "    $part=$false",
    "    $s=Get-SizeLimited $c.FullName $sw $budget",
    "    if($script:SizeLimited){ $part=$true }",
    "    if($s -lt 0){ $s=0 }",
    "    $dirs += [pscustomobject]@{name=[string]$c.Name;path=[string]$c.FullName;bytes=[int64]$s;partial=$part}",
    "  } else {",
    "    $fc++",
    "    $files += [pscustomobject]@{name=[string]$c.Name;path=[string]$c.FullName;bytes=[int64]$c.Length}",
    "  }",
    "}",
    "$dirs=@($dirs | Sort-Object bytes -Descending | Select-Object -First 40)",
    "$files=@($files | Sort-Object bytes -Descending | Select-Object -First 25)",
    "$drv=[pscustomobject]@{exists=$true;letter=($letter+':');label=[string]$dr.VolumeName;fs=[string]$dr.FileSystem;total=[double]$dr.Size;free=[double]$dr.FreeSpace;removable=([int]$dr.DriveType -eq 2)}",
    "$partial=([bool]$script:SizeLimited)",
    "[pscustomobject]@{exists=$true;drive=$drv;folderCount=$dc;fileCount=$fc;partial=$partial;skippedFolders=$skipped;scanBudgetMs=$budget;folders=$dirs;files=$files} | ConvertTo-Json -Depth 5 -Compress"
  ].join('\r\n');

  const out = await execPS(ps, 45000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error(L + ' 盘检测结果解析失败'); }
  if (!raw.exists) {
    const reason = str(raw.reason) || ('未检测到 ' + L + ' 盘');
    return { exists: false, letter: L + ':', reason, drive: { exists: false, letter: L + ':', reason }, folderCount: 0, fileCount: 0, folders: [], files: [] };
  }
  const d = raw.drive || {};
  const total = num(d.total), free = num(d.free);
  const mapRow = (r) => ({ name: str(r.name), path: str(r.path), bytes: num(r.bytes), partial: !!r.partial });
  return {
    exists: true, letter: L + ':', scannedAt: Date.now(),
    drive: { exists: true, letter: str(d.letter) || (L + ':'), label: str(d.label), fs: str(d.fs), total, free, used: Math.max(0, total - free), removable: !!d.removable },
    folderCount: num(raw.folderCount), fileCount: num(raw.fileCount),
    partial: !!raw.partial, skippedFolders: num(raw.skippedFolders), scanBudgetMs: num(raw.scanBudgetMs),
    folders: asArr(raw.folders).map(mapRow).filter((x) => x.name),
    files: asArr(raw.files).map(mapRow).filter((x) => x.name)
  };
}

/* ---------- 单盘扩展：已装软件、一键卸载、无用文件、卸载残留 ---------- */
const driveLetter = (letter) => (String(letter || 'D').toUpperCase().match(/[A-Z]/) || ['D'])[0];

function expandEnvStr(s) {
  return String(s || '').replace(/%([^%]+)%/g, (m, k) => {
    const v = process.env[k] || process.env[k.toUpperCase()];
    return v == null ? m : v;
  });
}

/* 解析 Windows 卸载命令行：引号包裹的 exe 或首个 .exe 结尾的路径 + 其余参数 */
function parseWinCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return { exe: '', args: [] };
  let exe = '', rest = '';
  if (s[0] === '"') {
    const i = s.indexOf('"', 1);
    if (i > 0) { exe = s.slice(1, i); rest = s.slice(i + 1).trim(); }
    else exe = s.slice(1);
  } else {
    const m = s.match(/^(.+?\.exe)(?=\s|$)/i);
    if (m) { exe = m[1]; rest = s.slice(m[0].length).trim(); }
    else { const sp = s.indexOf(' '); exe = sp > 0 ? s.slice(0, sp) : s; rest = sp > 0 ? s.slice(sp + 1).trim() : ''; }
  }
  const args = [];
  let cur = '', q = false, has = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '"') { q = !q; has = true; continue; }
    if (!q && /\s/.test(ch)) { if (has || cur) { args.push(cur); cur = ''; has = false; } continue; }
    cur += ch;
  }
  if (has || cur) args.push(cur);
  return { exe, args };
}

function resolveCommandExe(exe) {
  const s = expandEnvStr(exe).trim();
  if (!s) return '';
  if (/^[A-Za-z]:\\/.test(s) || s.startsWith('\\\\')) return s;
  const base = path.win32.basename(s);
  const cand = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', base);
  if (fs.existsSync(cand)) return cand;
  return s;
}

const DRIVE_PROTECTED_TOP = new Set([
  '$recycle.bin', 'system volume information', 'windows', 'windowsapps', 'wpsystem',
  'programdata', 'users', 'onedrivetemp', '$windows.~bt', '$windows.~ws', '$winreagent'
]);
const DRIVE_CONTAINER_TOP = new Set(['program files', 'program files (x86)']);

/* 将待删除路径限制在指定盘符下的普通子路径，禁止盘根、系统目录与容器目录本身 */
function safeDrivePath(letter, p) {
  const L = driveLetter(letter);
  const raw = String(p || '').trim();
  if (!raw) return '';
  const norm = path.win32.normalize(raw);
  if (norm.slice(0, 3).toUpperCase() !== L + ':\\') return '';
  const parts = norm.slice(3).split('\\').filter(Boolean);
  if (!parts.length) return '';
  const first = parts[0].toLowerCase();
  if (first === '$recycle.bin' || first === 'system volume information') return '';
  if (DRIVE_PROTECTED_TOP.has(first)) return '';
  if (DRIVE_CONTAINER_TOP.has(first) && parts.length < 2) return '';
  const out = norm.replace(/\\+$/, '');
  return out.length >= 5 ? out : '';
}

const UNINSTALL_REG_KEYS = [
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
];

async function scanDriveAppsRaw(L) {
  const ps = [
    PS_FUNCS,
    "$L='" + L + "'",
    "$root=$L + ':\\'",
    "if(-not (Test-Path -LiteralPath $root)){ [pscustomobject]@{exists=$false;apps=@()} | ConvertTo-Json -Depth 4 -Compress; exit }",
    "$apps=@()",
    "$keys=@(" + UNINSTALL_REG_KEYS.map((k) => "'" + k + "'").join(',') + ")",
    "foreach($k in $keys){",
    "  if(-not (Test-Path -LiteralPath $k)){ continue }",
    "  foreach($sub in @(Get-ChildItem -LiteralPath $k -ErrorAction SilentlyContinue)){",
    "    $p=Get-ItemProperty -LiteralPath $sub.PSPath -ErrorAction SilentlyContinue",
    "    if(-not $p){ continue }",
    "    $name=[string]$p.DisplayName",
    "    if([string]::IsNullOrWhiteSpace($name)){ continue }",
    "    if($p.SystemComponent -eq 1){ continue }",
    "    if(-not [string]::IsNullOrWhiteSpace([string]$p.ParentKeyName)){ continue }",
    "    $loc=([string]$p.InstallLocation).Trim().Trim([char]34).Trim()",
    "    $un=([string]$p.UninstallString).Trim()",
    "    $q=([string]$p.QuietUninstallString).Trim()",
    "    $exe=''",
    "    if($un.Length -gt 0){",
    "      if($un -match '^\"([^\"]+)\"'){ $exe=$Matches[1] } elseif($un -match '^([^\\s]+\\.exe)'){ $exe=$Matches[1] }",
    "    }",
    "    $onDrive=$false",
    "    if($loc -match ('^' + $L + ':')){ $onDrive=$true }",
    "    if($exe -match ('^' + $L + ':')){ $onDrive=$true }",
    "    if(-not $onDrive){ continue }",
    "    if((-not $loc) -and ($exe -match ('^' + $L + ':'))){ try{ $loc=Split-Path -Parent $exe }catch{} }",
    "    [int64]$sz=0",
    "    if($p.EstimatedSize){ try{ $sz=([int64]$p.EstimatedSize) * 1024 }catch{} }",
    "    $apps += [pscustomobject]@{reg=[string]$sub.PSPath;name=$name;ver=[string]$p.DisplayVersion;publisher=[string]$p.Publisher;loc=$loc;un=$un;quiet=$q;exe=$exe;size=$sz;date=[string]$p.InstallDate}",
    "  }",
    "}",
    "[pscustomobject]@{exists=$true;apps=$apps} | ConvertTo-Json -Depth 4 -Compress"
  ].join('\r\n');
  const out = await execPS(ps, 60000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('无法读取 ' + L + ' 盘已安装软件列表'); }
  const entries = [];
  const seen = new Set();
  asArr(raw.apps).forEach((r) => {
    const name = str(r.name), reg = str(r.reg);
    if (!name || !reg) return;
    const cmd = parseWinCommand(str(r.un));
    let exe = expandEnvStr(cmd.exe).trim();
    let loc = str(r.loc).replace(/^["']+|["']+$/g, '').replace(/[\\/]+$/, '');
    if (!(loc.length > 4 && loc.slice(0, 3).toUpperCase() === L + ':\\')) loc = '';
    if (!loc && /^[A-Za-z]:\\/.test(exe) && exe.slice(0, 1).toUpperCase() === L) loc = path.win32.dirname(exe).replace(/[\\/]+$/, '');
    const hasUninstaller = !!(str(r.un) && exe);
    const dedupe = (name + '|' + loc + '|' + exe).toLowerCase();
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    entries.push({
      id: crypto.createHash('sha1').update(reg + '|' + name).digest('hex').slice(0, 12),
      reg, name,
      version: str(r.ver),
      publisher: str(r.publisher),
      location: loc,
      uninstall: str(r.un),
      exe,
      args: cmd.args,
      size: Math.max(0, num(r.size)),
      date: str(r.date),
      hasUninstaller,
      exists: true
    });
  });
  return { exists: raw.exists !== false, entries };
}

async function scanDriveApps(letter) {
  const L = driveLetter(letter);
  const res = await scanDriveAppsRaw(L);
  const apps = res.entries.map((e) => ({
    id: e.id, name: e.name, version: e.version, publisher: e.publisher, location: e.location,
    size: e.size, date: e.date, hasUninstaller: e.hasUninstaller
  }));
  return { exists: res.exists, letter: L + ':', scannedAt: Date.now(), count: apps.length, apps };
}

/* 一键卸载：重新读取注册表校验条目后，启动该软件登记的官方卸载程序（交互式，不静默） */
async function uninstallDriveApp(letter, id) {
  const L = driveLetter(letter);
  const res = await scanDriveAppsRaw(L);
  if (!res.exists) return { ok: false, error: '未检测到 ' + L + ': 盘' };
  const app = res.entries.find((e) => e.id === String(id || ''));
  if (!app) return { ok: false, error: '未找到该软件，可能已卸载或列表已过期，请重新检测' };
  if (!app.hasUninstaller) return { ok: false, error: '该软件未登记卸载程序，请使用它自带的卸载器手动卸载' };
  const exe = resolveCommandExe(app.exe);
  if (!exe) return { ok: false, error: '无法识别卸载程序路径' };
  if (/^[A-Za-z]:\\/.test(exe) && !fs.existsSync(exe)) return { ok: false, error: '卸载程序不存在：' + exe };
  const started = await new Promise((resolve) => {
    let done = false;
    let child;
    try {
      child = spawn(exe, app.args, {
        cwd: os.tmpdir(),
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
    } catch (e) {
      resolve({ ok: false, error: '无法启动卸载程序：' + String((e && e.message) || e) });
      return;
    }
    child.once('error', (e) => {
      if (done) return;
      done = true;
      resolve({ ok: false, error: '无法启动卸载程序：' + String((e && e.message) || e) });
    });
    child.once('spawn', () => {
      if (done) return;
      done = true;
      try { child.unref(); } catch { /* ignore */ }
      resolve({ ok: true });
    });
  });
  if (!started.ok) return started;
  return { ok: true, app: { id: app.id, name: app.name, location: app.location }, startedAt: Date.now() };
}

async function scanDriveJunk(letter) {
  const L = driveLetter(letter);
  const ps = [
    PS_FUNCS,
    "$L='" + L + "'",
    "$root=$L + ':\\'",
    "$exists=Test-Path -LiteralPath $root",
    "$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "$raw=@()",
    "$script:JunkSw=[System.Diagnostics.Stopwatch]::StartNew();$script:SizeLimited=$false",
    "function Add-Entry([string]$key,[string]$cat,[string]$label,[string]$path,[string]$mode,[string]$note,[bool]$prot,[bool]$needAdm){",
    "  if([string]::IsNullOrWhiteSpace($path)){ return }",
    "  if(-not (Test-Path -LiteralPath $path)){ return }",
    "  $s=Get-SizeLimited $path $script:JunkSw 20000; if($s -lt 0){ $s=0 }",
    "  if(($s -le 0) -and ($mode -ne 'driveRecycle') -and ($mode -ne 'protected')){ return }",
    "  $script:raw += [pscustomobject]@{key=$key;cat=$cat;label=$label;path=$path;bytes=[int64]$s;mode=$mode;note=$note;protected=$prot;admin=$needAdm}",
    "}",
    "if($exists){",
    "  Add-Entry 'recycle' 'junk' ($L + ' 盘回收站') ($root + '$RECYCLE.BIN') 'driveRecycle' ('清空 ' + $L + ' 盘回收站（仅 ' + $L + ' 盘，不影响其他磁盘）；清空后不可恢复') $false $false",
    "  Add-Entry 'temp1' 'junk' ($L + ' 盘临时目录（' + $L + ':\\Temp）') ($root + 'Temp') 'contents' '临时文件目录，只删除其中的内容并保留目录本身' $false $false",
    "  Add-Entry 'temp2' 'junk' ($L + ' 盘临时目录（' + $L + ':\\Tmp）') ($root + 'Tmp') 'contents' '临时文件目录，只删除其中的内容并保留目录本身' $false $false",
    "  Add-Entry 'winbt' 'junk' '旧系统升级暂存（$Windows.~BT）' ($root + '$Windows.~BT') 'whole' '系统升级遗留的暂存目录，可删除；删除后无法继续该次升级或回退' $false $true",
    "  Add-Entry 'winws' 'junk' '旧系统升级暂存（$Windows.~WS）' ($root + '$Windows.~WS') 'whole' '系统升级遗留的暂存目录，可删除；删除后无法继续该次升级或回退' $false $true",
    "  Add-Entry 'winre' 'junk' '系统恢复环境暂存（$WinREAgent）' ($root + '$WinREAgent') 'whole' '系统更新后遗留的恢复环境暂存目录，可删除；需要时会由系统重新生成' $false $true",
    "  Add-Entry 'winold' 'junk' '旧系统备份（Windows.old）' ($root + 'Windows.old') 'protected' '保留旧系统用于 10 天内回退；本页只统计，不删除' $true $true",
    "  foreach($d in @(Get-ChildItem -LiteralPath $root -Directory -Force -ErrorAction SilentlyContinue)){",
    "    $sa=Join-Path $d.FullName 'steamapps'",
    "    if(-not (Test-Path -LiteralPath $sa)){ continue }",
    "    $p1=Join-Path $sa 'shadercache'",
    "    if(Test-Path -LiteralPath $p1){ Add-Entry ('steam-' + $d.Name + '-shadercache') 'junk' ('Steam 着色器缓存 · ' + $d.Name) $p1 'contents' 'Steam 游戏的着色器缓存，删除后首次启动游戏会重新生成，不影响存档' $false $false }",
    "    $p2=Join-Path $sa 'temp'",
    "    if(Test-Path -LiteralPath $p2){ Add-Entry ('steam-' + $d.Name + '-temp') 'junk' ('Steam 下载临时缓存 · ' + $d.Name) $p2 'contents' 'Steam 下载 / 解压产生的临时文件，删除后不影响已安装游戏与存档' $false $false }",
    "  }",
    "  $cut=(Get-Date).AddDays(-180)",
    "  $exts=@('.exe','.msi','.iso','.zip','.rar','.7z','.cab')",
    "  $scanDirs=@($root)",
    "  foreach($n in @('Downloads','下载','安装包','软件安装包')){ $q=Join-Path $root $n; if(Test-Path -LiteralPath $q){ $scanDirs += $q } }",
    "  $idx=0",
    "  foreach($dir in @($scanDirs)){",
    "    foreach($f in @(Get-ChildItem -LiteralPath $dir -File -Force -ErrorAction SilentlyContinue)){",
    "      if($exts -notcontains ([string]$f.Extension).ToLower()){ continue }",
    "      if($f.LastWriteTime -ge $cut){ continue }",
    "      $idx++",
    "      $script:raw += [pscustomobject]@{key=('old-' + $idx);cat='oldfiles';label=[string]$f.Name;path=[string]$f.FullName;bytes=[int64]$f.Length;mode='file';note=('超过 180 天未修改的安装包 / 压缩包，修改日期 ' + $f.LastWriteTime.ToString('yyyy-MM-dd'));protected=$false;admin=$false}",
    "    }",
    "  }",
    "}",
    "[pscustomobject]@{exists=$exists;admin=$adm;items=$raw} | ConvertTo-Json -Depth 4 -Compress"
  ].join('\r\n');
  const out = await execPS(ps, 40000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('无法读取 ' + L + ' 盘无用文件列表'); }
  const items = asArr(raw.items).map((r) => {
    const pathStr = str(r.path);
    return {
      id: 'dj-' + crypto.createHash('sha1').update(str(r.key) + '|' + pathStr).digest('hex').slice(0, 10),
      cat: str(r.cat) || 'junk',
      label: str(r.label),
      path: pathStr,
      bytes: Math.max(0, num(r.bytes)),
      mode: str(r.mode),
      note: str(r.note),
      protected: !!r.protected,
      admin: !!r.admin,
      exists: true
    };
  }).filter((x) => x.label && x.path);
  return { exists: !!raw.exists, letter: L + ':', admin: !!raw.admin, items, scannedAt: Date.now() };
}

/* 清理脚本执行器（独立出来便于用受控临时目录验证；payload: [{id,path,mode,dl}]） */
async function execJunkClean(payload, L) {
  const ps = [
    PS_FUNCS,
    "$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64(payload) + "')) | ConvertFrom-Json",
    'function Clear-Junk([string]$p,[string]$mode,[string]$dl){',
    '  $r=[pscustomobject]@{freed=[int64]0;failed=0;missing=$false}',
    "  if($mode -eq 'driveRecycle'){",
    '    try{',
    '      $before=Get-Size $p; if($before -lt 0){ $before=0 }',
    '      Clear-RecycleBin -DriveLetter $dl -Force -Confirm:$false -ErrorAction Stop',
    '      $after=Get-Size $p; if($after -lt 0){ $after=0 }',
    '      $r.freed=[int64][math]::Max(0,$before-$after)',
    '    }catch{ $r.failed=1 }',
    '    return $r',
    '  }',
    "  if(-not (Test-Path -LiteralPath $p)){ $r.missing=$true; return $r }",
    '  $before=Get-Size $p; if($before -lt 0){ $before=0 }',
    '  $fail=0',
    "  if($mode -eq 'file'){",
    "    try{ Remove-Item -LiteralPath $p -Force -ErrorAction Stop }catch{ $fail++ }",
    "  } elseif($mode -eq 'contents'){",
    '    try{',
    '      foreach($c in @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop)){',
    "        try{ Remove-Item -LiteralPath $c.FullName -Recurse -Force -ErrorAction Stop }catch{ $fail++ }",
    '      }',
    '    }catch{ $fail++ }',
    "  } elseif($mode -eq 'whole'){",
    "    try{ Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop }catch{ $fail++ }",
    '  } else { $fail++ }',
    '  $after=0',
    '  if(Test-Path -LiteralPath $p){ $a=Get-Size $p; if($a -gt 0){ $after=$a } }',
    '  $r.freed=[int64][math]::Max(0,$before-$after); $r.failed=$fail',
    '  return $r',
    '}',
    '$out=@()',
    'foreach($x in @($t)){',
    '  $c=Clear-Junk ([string]$x.path) ([string]$x.mode) ([string]$x.dl)',
    '  $out += [pscustomobject]@{id=[string]$x.id;freed=[int64]$c.freed;failed=[int]$c.failed;missing=[bool]$c.missing}',
    '}',
    "$dr=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='" + L + ":'\"",
    '[pscustomobject]@{admin=$adm;items=$out;total=[double]$dr.Size;free=[double]$dr.FreeSpace} | ConvertTo-Json -Depth 4 -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 240000);
  try { return JSON.parse(out.trim() || '{}'); } catch { throw new Error('清理结果解析失败'); }
}

async function cleanDriveJunk(letter, ids) {
  const L = driveLetter(letter);
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  if (!want.size) return { ok: true, freed: 0, failed: 0, items: [], drive: null };
  const snap = await scanDriveJunk(L);
  if (!snap.exists) return { ok: false, error: '未检测到 ' + L + ': 盘' };
  const allowedModes = new Set(['driveRecycle', 'contents', 'whole', 'file']);
  const targets = snap.items.filter((it) => want.has(it.id) && !it.protected && allowedModes.has(it.mode)
    && it.path.slice(0, 3).toUpperCase() === L + ':\\' && SAFE_GUARD.test(it.path)
    && (it.mode === 'driveRecycle' || it.path.length > 4));
  if (!targets.length) return { ok: true, freed: 0, failed: 0, items: [], drive: null };
  const payload = targets.map((t) => ({ id: t.id, path: t.path, mode: t.mode, dl: L }));
  const raw = await execJunkClean(payload, L);
  const rows = asArr(raw.items).filter(Boolean);
  const byId = new Map(rows.map((r) => [str(r.id), r]));
  const items = targets.map((t) => {
    const r = byId.get(t.id) || {};
    return { id: t.id, label: t.label, freed: num(r.freed), failed: num(r.failed), missing: !!r.missing };
  });
  const total = num(raw.total), free = num(raw.free);
  return {
    ok: true,
    freed: items.reduce((s, i) => s + i.freed, 0),
    failed: items.reduce((s, i) => s + i.failed, 0),
    items,
    drive: total > 0 ? { letter: L + ':', total, free, used: Math.max(0, total - free) } : null
  };
}

async function checkDriveLeftover(letter, p) {
  const L = driveLetter(letter);
  const safe = safeDrivePath(L, p);
  if (!safe) return { exists: false, bytes: 0, path: '', valid: false };
  const b = Buffer.from(safe, 'utf8').toString('base64');
  const ps = [
    PS_FUNCS,
    "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b + "'))",
    '$ex=Test-Path -LiteralPath $p',
    '$s=0',
    'if($ex){ $it=Get-Item -LiteralPath $p -Force; if($it.PSIsContainer){ $s=Get-Size $p; if($s -lt 0){ $s=0 } } else { $s=[int64]$it.Length } }',
    '[pscustomobject]@{exists=$ex;bytes=[int64]$s} | ConvertTo-Json -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 90000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('检查残留文件夹失败'); }
  return { exists: !!raw.exists, bytes: Math.max(0, num(raw.bytes)), path: safe, valid: true };
}

async function removeDriveLeftover(letter, p) {
  const L = driveLetter(letter);
  const safe = safeDrivePath(L, p);
  if (!safe) return { ok: false, error: '路径不在允许清理的范围内' };
  const b = Buffer.from(safe, 'utf8').toString('base64');
  const ps = [
    PS_FUNCS,
    "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b + "'))",
    '$missing=$false; $fail=0; [int64]$before=0; [int64]$freed=0',
    'if(-not (Test-Path -LiteralPath $p)){ $missing=$true } else {',
    '  $it=Get-Item -LiteralPath $p -Force',
    '  if($it.PSIsContainer){',
    '    $s=Get-Size $p; if($s -lt 0){ $s=0 }; $before=$s',
    "    try{ Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop }catch{ $fail++ }",
    '  } else {',
    '    $before=[int64]$it.Length',
    "    try{ Remove-Item -LiteralPath $p -Force -ErrorAction Stop }catch{ $fail++ }",
    '  }',
    '  [int64]$after=0',
    '  if(Test-Path -LiteralPath $p){ $a=Get-Size $p; if($a -gt 0){ $after=$a } }',
    '  $freed=[math]::Max(0,$before-$after)',
    '}',
    "$dr=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='" + L + ":'\"",
    '[pscustomobject]@{missing=$missing;failed=$fail;freed=[int64]$freed;total=[double]$dr.Size;free=[double]$dr.FreeSpace} | ConvertTo-Json -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 120000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('删除残留文件夹失败'); }
  const total = num(raw.total), free = num(raw.free);
  return {
    ok: true,
    missing: !!raw.missing,
    failed: num(raw.failed),
    freed: num(raw.freed),
    drive: total > 0 ? { letter: L + ':', total, free, used: Math.max(0, total - free) } : null
  };
}

/* ---------- 清理 ---------- */
const SAFE_GUARD = /^[A-Za-z]:\\[^\\]/; // 必须是盘符下的子路径，禁止盘根
const FORBIDDEN = new Set([
  path.normalize(SYS).toLowerCase(),
  path.normalize(J(WIN)).toLowerCase(),
  path.normalize(J(WIN, 'System32')).toLowerCase(),
  path.normalize(LOCAL).toLowerCase(),
  path.normalize(ROAM).toLowerCase(),
  path.normalize(os.homedir()).toLowerCase(),
  path.normalize(J(PROG)).toLowerCase()
]);

async function clean(ids) {
  const env = await probe();
  // 用本次探测结果重建一次，确保 id → path / roots 映射与扫描时一致
  const groups = buildGroups(env);
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  const targets = [];
  groups.forEach((g) => g.items.forEach((it) => {
    if (!want.has(it.id) || it.protected) return;
    const norm = path.normalize(it.path);
    if (!SAFE_GUARD.test(norm) || FORBIDDEN.has(norm.toLowerCase()) || norm.length < 8) return;
    if (it.admin && !env.admin) return;
    targets.push(it);
  }));

  if (!targets.length) {
    return { ok: true, freed: 0, removed: 0, failed: 0, needsAdmin: false, items: [], disk: null };
  }

  const payload = targets.map((t) => ({
    id: t.id, path: t.path, mode: t.mode, pattern: t.pattern || '', logs: t.logs || '',
    roots: t.roots || [], drive: t.drive || ''
  }));
  const ps = [
    PS_FUNCS,
    '$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    "$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64(payload) + "')) | ConvertFrom-Json",
    'function Clear-One($p,$mode,$pat,$logs,$roots,$drive){',
    '  $r=[pscustomobject]@{freed=0;failed=0;missing=$false}',
    '  if($mode -eq "orphanLinks"){',
    '    $links=@(Get-BrokenLinks -roots @($roots))',
    '    if(-not $links.Count){ $r.missing=$true; return $r }',
    '    [int64]$before=0; $fail=0',
    '    foreach($l in $links){',
    '      $before += [int64]$l.bytes',
    '      try{ Remove-Item -LiteralPath ([string]$l.path) -Force -ErrorAction Stop }catch{ $fail++ }',
    '    }',
    '    [int64]$after=0',
    '    foreach($l in @(Get-BrokenLinks -roots @($roots))){ $after += [int64]$l.bytes }',
    '    $r.freed=[math]::Max(0,$before-$after); $r.failed=$fail',
    '    return $r',
    '  }',
    '  if(-not (Test-Path -LiteralPath $p)){ $r.missing=$true; return $r }',
    '  $before=Get-Size $p',
    '  $fail=0',
    '  if($mode -eq "recycle"){',
    '    if($before -le 0){ return $r }',
    '    $dl=[string]$drive',
    '    if(-not $dl){ $dl=([string]$p).Substring(0,1) }',
    '    try{ Clear-RecycleBin -DriveLetter $dl -Force -Confirm:$false -ErrorAction Stop }catch{ $fail++ }',
    '    $after=Get-Size $p',
    '    if($after -lt 0){ $after=0 }',
    '    $r.freed=[math]::Max(0,$before-$after); $r.failed=$fail',
    '    return $r',
    '  }',
    '  if($mode -eq "wevt"){',
    '    foreach($ln in @($logs.Split(","))){',
    '      $name=$ln.Trim(); if(-not $name){ continue }',
    '      try{',
    '        & wevtutil.exe clear-log $name | Out-Null',
    '        if($LASTEXITCODE -ne 0){ $fail++ }',
    '      }catch{ $fail++ }',
    '    }',
    '  } elseif($pat){',
    '    try{',
    '      $di=Get-Item -LiteralPath $p -Force',
    '      if($di.PSIsContainer){',
    '        foreach($c in @($di.GetFileSystemInfos())){',
    '          if($c.Name -match $pat){ try{ Remove-Item -LiteralPath $c.FullName -Recurse -Force -ErrorAction Stop }catch{ $fail++ } }',
    '        }',
    '      }',
    '    }catch{ $fail++ }',
    '  } else {',
    '    $it=Get-Item -LiteralPath $p -Force',
    '    if($it.PSIsContainer){',
    '      if($mode -eq "whole"){',
    '        try{ Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop }catch{ $fail++ }',
    '      } else {',
    '        try{ foreach($k in @(Get-ChildItem -LiteralPath $p -Force)){ try{ Remove-Item -LiteralPath $k.FullName -Recurse -Force -ErrorAction Stop }catch{ $fail++ } } }catch{ $fail++ }',
    '      }',
    '    } else {',
    '      try{ Remove-Item -LiteralPath $p -Force -ErrorAction Stop }catch{ $fail++ }',
    '    }',
    '  }',
    '  $after=0',
    '  if(Test-Path -LiteralPath $p){ $after=Get-Size $p }',
    '  $r.freed=[math]::Max(0,$before-$after); $r.failed=$fail',
    '  return $r',
    '}',
    '$out=@()',
    'foreach($x in $t){',
    '  $c=Clear-One $x.path $x.mode $x.pattern $x.logs $x.roots $x.drive',
    '  $out += [pscustomobject]@{id=$x.id;freed=$c.freed;failed=$c.failed;missing=$c.missing}',
    '}',
    '$dr=Get-CimInstance Win32_LogicalDisk -Filter "DeviceID=\'C:\'"',
    '[pscustomobject]@{admin=$adm;items=$out;total=[double]$dr.Size;free=[double]$dr.FreeSpace} | ConvertTo-Json -Depth 4 -Compress'
  ].join('\r\n');

  const out = await execPS(ps, 180000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('清理结果解析失败'); }
  const rows = (Array.isArray(raw.items) ? raw.items : [raw.items]).filter(Boolean);
  const byId = new Map(rows.map((r) => [str(r.id), r]));

  const items = targets.map((t) => {
    const r = byId.get(t.id) || {};
    return {
      id: t.id, label: t.label, freed: num(r.freed),
      failed: num(r.failed), missing: !!r.missing
    };
  });

  const freed = items.reduce((s, i) => s + i.freed, 0);
  const failed = items.reduce((s, i) => s + i.failed, 0);
  const needAdmin = !env.admin && groups.some((g) => g.items.some((it) => want.has(it.id) && it.admin && !it.protected));

  return {
    ok: true,
    freed,
    removed: items.filter((i) => i.freed > 0).length,
    failed,
    needsAdmin: needAdmin,
    blocked: !env.admin ? targets.length : 0,
    items,
    disk: {
      letter: 'C:',
      total: num(raw.total),
      free: num(raw.free),
      used: Math.max(0, num(raw.total) - num(raw.free))
    }
  };
}

/* 回收站总览：只读读取每个本地磁盘 / 可移动磁盘回收站的占用与文件数（单次遍历） */
async function scanRecycleBins() {
  const ps = [
    PS_FUNCS,
    '$out=@()',
    'foreach($d in @(Get-CimInstance Win32_LogicalDisk | Where-Object { ($_.DriveType -eq 2 -or $_.DriveType -eq 3) -and ($_.Size -gt 0) } | Sort-Object DeviceID)){',
    '  $L=[string]$d.DeviceID',
    "  $root=$L + '\\'",
    "  $p=$root + '$Recycle.Bin'",
    '  $ex=Test-Path -LiteralPath $p',
    '  $s=[int64]0; $n=[int64]0',
    '  if($ex){',
    '    $script:SizeLimited=$false; $sw=[System.Diagnostics.Stopwatch]::StartNew()',
    '    $s=Get-SizeLimited $p $sw 12000; if($s -lt 0){ $s=0 }',
    '    try{',
    '      $stack=New-Object "System.Collections.Generic.Stack[System.IO.DirectoryInfo]"',
    '      $stack.Push([System.IO.DirectoryInfo]$p)',
    '      while($stack.Count -gt 0){',
    '        $cur=$stack.Pop()',
    "        try{ foreach($f in $cur.EnumerateFiles()){ if($f.Name -ne 'desktop.ini'){ $n++ } } }catch{}",
    '        try{ foreach($sd in $cur.EnumerateDirectories()){ if(($sd.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){ continue }; $stack.Push($sd) } }catch{}',
    '      }',
    '    }catch{}',
    '  }',
    '  $out += [pscustomobject]@{letter=$L;path=$p;exists=[bool]$ex;bytes=[int64]$s;count=[int64]$n;limited=[bool]$script:SizeLimited}',
    '}',
    '[pscustomobject]@{items=$out} | ConvertTo-Json -Depth 4 -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 45000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('无法读取回收站信息'); }
  const items = asArr(raw.items).map((r) => {
    const letter = str(r.letter).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
    return {
      letter: letter ? letter + ':' : '',
      path: str(r.path),
      exists: !!r.exists,
      bytes: Math.max(0, num(r.bytes)),
      count: Math.max(0, Math.round(num(r.count))),
      limited: !!r.limited
    };
  }).filter((x) => x.letter);
  const totals = items.reduce((acc, x) => {
    if (x.exists) { acc.bytes += x.bytes; acc.count += x.count; }
    return acc;
  }, { bytes: 0, count: 0 });
  return { items, totalBytes: totals.bytes, totalCount: totals.count, scannedAt: Date.now() };
}

/* 清空回收站：只清空指定盘符（'C' / 'D' ...）对应的系统回收站文件，不影响未指定的磁盘；
   记录 Clear-RecycleBin 的错误信息，并在失败时尝试直接清理，返回各盘释放量、错误与最新容量 */
async function cleanRecycleBins(letters) {
  const Ls = [...new Set((Array.isArray(letters) ? letters : []).map((x) => driveLetter(x)))];
  if (!Ls.length) return { ok: true, freed: 0, failed: 0, items: [] };
  const ps = [
    PS_FUNCS,
    "$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "$ls=@([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64(Ls) + "')) | ConvertFrom-Json)",
    '$out=@()',
    'foreach($l in @($ls)){',
    "  $l=[string]$l; if($l -notmatch '^[A-Z]$'){ continue }",
    "  $p=($l + ':\\') + '$Recycle.Bin'",
    "  $r=[pscustomobject]@{letter=($l + ':');path=$p;bytesBefore=[int64]0;freed=[int64]0;failed=0;exists=$false;total=[double]0;free=[double]0;error=''}",
    '  $dr=Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID=\'" + $l + ":\'")',
    '  if($dr){ $r.total=[double]$dr.Size; $r.free=[double]$dr.FreeSpace }',
    '  if(-not (Test-Path -LiteralPath $p)){ $out += $r; continue }',
    '  $r.exists=$true',
    '  $before=Get-Size $p; if($before -lt 0){ $before=0 }; $r.bytesBefore=$before',
    '  $cnt=0',
    '  try{',
    '    $stack=New-Object "System.Collections.Generic.Stack[System.IO.DirectoryInfo]"',
    '    $stack.Push([System.IO.DirectoryInfo]$p)',
    '    while($stack.Count -gt 0){',
    '      $cur=$stack.Pop()',
    "      try{ foreach($f in $cur.EnumerateFiles()){ if($f.Name -ne 'desktop.ini'){ $cnt++ } } }catch{}",
    '      try{ foreach($sd in $cur.EnumerateDirectories()){ if(($sd.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){ continue }; $stack.Push($sd) } }catch{}',
    '    }',
    '  }catch{}',
    '  if($cnt -le 0){ $out += $r; continue }',
    '  try{ Clear-RecycleBin -DriveLetter $l -Force -Confirm:$false -ErrorAction Stop }catch{ $r.error=[string]$_.Exception.Message }',
    '  $after=Get-Size $p; if($after -lt 0){ $after=0 }',
    '  $r.freed=[int64][math]::Max(0,$before-$after)',
    '  $cntAfter=0',
    '  try{',
    '    $stack2=New-Object "System.Collections.Generic.Stack[System.IO.DirectoryInfo]"',
    '    $stack2.Push([System.IO.DirectoryInfo]$p)',
    '    while($stack2.Count -gt 0){',
    '      $cur2=$stack2.Pop()',
    "      try{ foreach($f2 in $cur2.EnumerateFiles()){ if($f2.Name -ne 'desktop.ini'){ $cntAfter++ } } }catch{}",
    '      try{ foreach($sd2 in $cur2.EnumerateDirectories()){ if(($sd2.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){ continue }; $stack2.Push($sd2) } }catch{}',
    '    }',
    '  }catch{}',
    '  if($cntAfter -gt 0){',
    '    try{',
    '      foreach($sd3 in @(Get-ChildItem -LiteralPath $p -Force -Directory -ErrorAction SilentlyContinue)){',
    '        foreach($ch in @(Get-ChildItem -LiteralPath $sd3.FullName -Force -ErrorAction SilentlyContinue)){',
    "          if($ch.Name -ne 'desktop.ini'){ try{ Remove-Item -LiteralPath $ch.FullName -Recurse -Force -ErrorAction Stop }catch{} }",
    '        }',
    '      }',
    '    }catch{}',
    '    $cntAfter=0',
    '    try{',
    '      $stack3=New-Object "System.Collections.Generic.Stack[System.IO.DirectoryInfo]"',
    '      $stack3.Push([System.IO.DirectoryInfo]$p)',
    '      while($stack3.Count -gt 0){',
    '        $cur3=$stack3.Pop()',
    "        try{ foreach($f3 in $cur3.EnumerateFiles()){ if($f3.Name -ne 'desktop.ini'){ $cntAfter++ } } }catch{}",
    '        try{ foreach($sd4 in $cur3.EnumerateDirectories()){ if(($sd4.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){ continue }; $stack3.Push($sd4) } }catch{}',
    '      }',
    '    }catch{}',
    '    $after=Get-Size $p; if($after -lt 0){ $after=0 }',
    '    $r.freed=[int64][math]::Max(0,$before-$after)',
    '  }',
    '  if($cntAfter -gt 0){ $r.failed=1 }',
    '  $dr2=Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID=\'" + $l + ":\'")',
    '  if($dr2){ $r.total=[double]$dr2.Size; $r.free=[double]$dr2.FreeSpace }',
    '  $out += $r',
    '}',
    '[pscustomobject]@{admin=$adm;items=$out} | ConvertTo-Json -Depth 4 -Compress'
  ].join('\r\n');
  const out = await execPS(ps, 240000);
  let raw = {};
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('清空回收站结果解析失败'); }
  const items = asArr(raw.items).map((r) => {
    const letter = str(r.letter).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
    const total = num(r.total), free = num(r.free);
    return {
      letter: letter ? letter + ':' : '',
      path: str(r.path),
      exists: !!r.exists,
      bytesBefore: Math.max(0, num(r.bytesBefore)),
      freed: Math.max(0, num(r.freed)),
      failed: num(r.failed) > 0,
      error: str(r.error).slice(0, 300),
      drive: total > 0 ? { letter: letter + ':', total, free, used: Math.max(0, total - free) } : null
    };
  }).filter((x) => x.letter);
  return {
    ok: true,
    admin: !!raw.admin,
    freed: items.reduce((s, x) => s + x.freed, 0),
    failed: items.filter((x) => x.failed).length,
    items
  };
}

module.exports = {
  scan, clean, scanDrive, listDrives,
  scanDriveApps, uninstallDriveApp, scanDriveJunk, cleanDriveJunk,
  checkDriveLeftover, removeDriveLeftover,
  scanRecycleBins, cleanRecycleBins,
  _internals: { buildGroups, SAFE_GUARD, FORBIDDEN, parseWinCommand, safeDrivePath, execJunkClean }
};
