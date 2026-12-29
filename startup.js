'use strict';
/* ============================================================
   启动项扫描 / 开关
   数据来源（与任务管理器「启动」页一致）：
     · 注册表 Run 键：HKCU、HKLM、HKLM\WOW6432Node
     · 启动文件夹：当前用户、所有用户
   启用状态来自 Explorer\StartupApproved：值首字节为奇数表示已禁用
   （02/06 启用，03/09 禁用，由系统写入）。
   开关即改写该二进制值，不删除原启动项，随时可还原。
   ============================================================ */
const { execFile } = require('child_process');
const { PS_EXE } = require('./wincompat');
const path = require('path');

const BS = String.fromCharCode(92);
const UNINSTALL_ROOTS = [
  'HKCU:' + BS + ['Software', 'Microsoft', 'Windows', 'CurrentVersion', 'Uninstall'].join(BS),
  'HKLM:' + BS + ['Software', 'Microsoft', 'Windows', 'CurrentVersion', 'Uninstall'].join(BS),
  'HKLM:' + BS + ['Software', 'WOW6432Node', 'Microsoft', 'Windows', 'CurrentVersion', 'Uninstall'].join(BS)
];

const PS_LINES = [
  "$ErrorActionPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
  '$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  'function ReadApproved($hive,$path){',
  '  $o=@{}',
  '  $k=Get-Item ("Registry::HKEY_"+$hive+"\\"+$path)',
  '  if($k){ foreach($n in $k.GetValueNames()){ $b=$k.GetValue($n); if($b -is [byte[]] -and $b.Length -gt 0){ $o[$n]=[int]$b[0] } } }',
  '  return $o',
  '}',
  '$res=@()',
  '$runSets=@(',
  "  @('CURRENT_USER','Software\\Microsoft\\Windows\\CurrentVersion\\Run','user','HKCU · Run','Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'),",
  "  @('LOCAL_MACHINE','Software\\Microsoft\\Windows\\CurrentVersion\\Run','machine','HKLM · Run','Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'),",
  "  @('LOCAL_MACHINE','Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run','machine','HKLM · Run (32 位)','Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32')",
  ')',
  'foreach($s in $runSets){',
  '  $ap=ReadApproved $s[0] $s[4]',
  '  $k=Get-Item ("Registry::HKEY_"+$s[0]+"\\"+$s[1])',
  '  if($k){ foreach($n in $k.GetValueNames()){',
  "    if([string]::IsNullOrWhiteSpace($n)){continue}",
  '    $cmd=[string]$k.GetValue($n)',
  '    $en=$true; if($ap.ContainsKey($n)){ $en = (($ap[$n] -band 1) -eq 0) }',
  "    $res += [pscustomobject]@{kind='registry';scope=$s[2];location=$s[3];name=$n;approval=$n;command=$cmd;enabled=$en;apHive=$s[0];apPath=$s[4]}",
  '  }}',
  '}',
  '$folders=@(',
  "  @((Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\Startup'),'user','启动文件夹 · 当前用户','CURRENT_USER','Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'),",
  "  @((Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs\\Startup'),'machine','启动文件夹 · 所有用户','LOCAL_MACHINE','Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder')",
  ')',
  'foreach($f in $folders){',
  '  $ap=ReadApproved $f[3] $f[4]',
  '  if(Test-Path -LiteralPath $f[0]){',
  '    Get-ChildItem -LiteralPath $f[0] -File -ErrorAction SilentlyContinue | ForEach-Object {',
  "      if($_.Name -eq 'desktop.ini'){return}",
  '      $en=$true; if($ap.ContainsKey($_.Name)){ $en=(($ap[$_.Name] -band 1) -eq 0) }',
  "      $res += [pscustomobject]@{kind='folder';scope=$f[1];location=$f[2];name=$_.BaseName;approval=$_.Name;command=$_.FullName;enabled=$en;apHive=$f[3];apPath=$f[4]}",
  '    }',
  '  }',
  '}',
  'function ResolveExe($kind,$cmd){',
  '  $c=[string]$cmd',
  "  if($kind -eq 'folder' -and $c -match '\\.lnk$'){",
  '    try{ $s=(New-Object -ComObject WScript.Shell).CreateShortcut($c); if($s.TargetPath){ return [string]$s.TargetPath } }catch{}',
  '  }',
  '  $m=[regex]::Match($c,\'^"([^"]+)"\'); if($m.Success){ return $m.Groups[1].Value }',
  "  $m2=[regex]::Match($c,'^(.+?\\.(?:exe|com|bat|cmd|vbs|ps1))(?=\\s|$)'); if($m2.Success){ return $m2.Groups[1].Value.Trim() }",
  "  return (($c -split '\\s+')[0])",
  '}',
  'foreach($r in $res){',
  '  $exe=ResolveExe $r.kind $r.command',
  "  $desc='';$co=''",
  '  if($exe -and (Test-Path -LiteralPath $exe -PathType Leaf)){',
  '    try{ $vi=(Get-Item -LiteralPath $exe).VersionInfo; $desc=[string]$vi.FileDescription; $co=[string]$vi.CompanyName }catch{}',
  '  }',
  /* 已安装程序清单：把启动项 exe 反查成「应用与功能」里显示的产品名（多数为中文） */
  '$roots=@(' + UNINSTALL_ROOTS.map((r) => '"' + r + '"').join(',') + ')',
  '$apps=@()',
  'foreach($root in $roots){',
  '  Get-ChildItem -Path $root -ErrorAction SilentlyContinue | ForEach-Object {',
  '    $p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue',
  '    if($p.DisplayName){ $apps += [pscustomobject]@{n=[string]$p.DisplayName; l=[string]$p.InstallLocation; i=[string]$p.DisplayIcon} }',
  '  }',
  '}',
  '  $r | Add-Member -NotePropertyName exe -NotePropertyValue $exe -Force',
  '  $r | Add-Member -NotePropertyName desc -NotePropertyValue $desc -Force',
  '  $cnApp=""',
  '  if($exe){',
  '    $el=$exe.ToLower()',
  '    foreach($a in $apps){',
  '      $icon=([string]$a.i -split ",")[0].Trim().Trim([char]34)',
  '      if($icon -and $icon.ToLower() -eq $el){ $cnApp=$a.n; break }',
  '    }',
  '    if(-not $cnApp){',
  '      foreach($a in $apps){',
  '        $loc=([string]$a.l).Trim().Trim([char]34)',
  '        if($loc.Length -gt 3){ $pre=$loc.TrimEnd([char]92) + [char]92; if($el.StartsWith($pre.ToLower())){ $cnApp=$a.n; break } }',
  '      }',
  '    }',
  '  }',
  '  $r | Add-Member -NotePropertyName appName -NotePropertyValue $cnApp -Force',
  '  $r | Add-Member -NotePropertyName company -NotePropertyValue $co -Force',
  '}',
  '[pscustomobject]@{admin=$admin;items=$res} | ConvertTo-Json -Depth 5 -Compress'
];

const PS_SCRIPT = PS_LINES.join('\r\n');

function execP(file, args, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024
    }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

/* 从命令行里取出可执行文件路径，用于展示与推断图标 */
function exeOf(command) {
  const c = String(command || '').trim();
  if (!c) return '';
  const quoted = c.match(/^"([^"]+)"/);
  if (quoted) return quoted[1];
  // 未加引号的路径可能带空格：截到第一个可执行扩展名为止
  const loose = c.match(/^(.+?\.(?:exe|com|bat|cmd|vbs|ps1|lnk|url))(?=\s|$)/i);
  if (loose) return loose[1].trim();
  return c.split(/\s+/)[0];
}

const cache = new Map();

/* 中文显示名对照表（人工维护的常见软件译名，仅用于显示，不改动系统里的原始键名）。
   优先级：程序文件自带的文件描述（含中文时）> 本表 > 原始名称。
   未命中任何一条时保留系统原始名称，避免编造或错认。 */
const NAME_MAP = [
  [/wechat|weixin|微信/, '微信'],
  [/tim(wp)?\.exe|腾讯tim|^tim$/, 'TIM'],
  [/qqnt|tencentqq|^qq$/, 'QQ'],
  [/wemeet|tencentmeeting|腾讯会议/, '腾讯会议'],
  [/dingtalk|钉钉/, '钉钉'],
  [/feishu|lark|飞书/, '飞书'],
  [/baidunetdisk|netdisk|百度网盘/, '百度网盘'],
  [/thunder|xunlei|迅雷/, '迅雷'],
  [/cloudmusic|netease|网易云音乐/, '网易云音乐'],
  [/qqmusic|qq音乐/, 'QQ音乐'],
  [/sogou|搜狗/, '搜狗输入法'],
  [/iflytek|讯飞/, '讯飞输入法'],
  [/wps|kingsoft|金山/, 'WPS Office'],
  [/sunlogin|向日葵/, '向日葵远程控制'],
  [/todesk/, 'ToDesk 远程控制'],
  [/anydesk/, 'AnyDesk 远程控制'],
  [/teamviewer/, 'TeamViewer 远程控制'],
  [/huorong|火绒/, '火绒安全'],
  [/360(se|safe|tray|安全)/, '360 安全卫士'],
  [/wallpaper.?engine|壁纸引擎/, '壁纸引擎'],
  [/aliyundrive|阿里云盘/, '阿里云盘'],
  [/quark|夸克/, '夸克网盘'],
  [/onenote|onedrive/, 'OneDrive'],
  [/microsoftedge|msedge|edge/, 'Microsoft Edge'],
  [/chrome/, 'Google Chrome'],
  [/firefox/, 'Mozilla Firefox'],
  [/steam/, 'Steam 客户端'],
  [/epicgames|epic.?launcher/, 'Epic 游戏商城'],
  [/discord/, 'Discord'],
  [/telegram/, 'Telegram'],
  [/spotify/, 'Spotify'],
  [/nvidia/, 'NVIDIA 显卡驱动'],
  [/realtek/, 'Realtek 声卡驱动'],
  [/intel/, 'Intel 驱动助手'],
  [/amd|radeon/, 'AMD 显卡驱动'],
  [/obs64|obs-studio|^obs/, 'OBS 录屏'],
  [/potplayer|daum/, 'PotPlayer 播放器'],
  [/bandicam/, 'Bandicam 录屏'],
  [/everything/, 'Everything 文件搜索'],
  [/clash|nyanpasu/, 'Clash 代理工具'],
  [/synology|群晖/, '群晖客户端'],
  [/pan\.baidu|bdnetdisk/, '百度网盘'],
  [/zoom/, 'Zoom'],
  [/wemeetapp/, '腾讯会议']
];

/* 细化对照：同一厂商下多个启动项会共享同一产品名（如 iCloud 系列），
   这里按 exe / 键名细分，避免列表出现多条一模一样的名字。 */
const SPECIFIC_MAP = [
  [/iclouddrive|icloud云盘/, 'iCloud 云盘'],
  [/icloudphoto(s|streams)?|photostream|applephotostream/, 'iCloud 照片'],
  [/appleiedav|iedav/, 'iCloud 书签同步'],
  [/icloudservices|icloudservice/, 'iCloud 服务'],
  [/securityhealth|windows.?security/, 'Windows 安全中心'],
  [/translucenttb/, 'TranslucentTB 任务栏美化'],
  [/batteryhub|battery.?hub/, '电池管理（Battery Hub）'],
  [/lume/, 'Lume 显示器调节'],
  [/tailscale/, 'Tailscale 虚拟组网'],
  [/rainmeter/, 'Rainmeter 桌面小部件'],
  [/radminvpn|radmin/, 'Radmin VPN 虚拟局域网'],
  [/ttvoice/, 'TT 语音']
];

function zhLabel(name, exe, desc, appName) {
  const a = String(appName || '').trim();
  const hay = (String(name || '') + ' ' + String(exe || '') + ' ' + a).toLowerCase();
  for (const [re, cn] of SPECIFIC_MAP) { if (re.test(hay)) return cn; }
  if (/[\u4e00-\u9fa5]/.test(a)) return a;
  const d = String(desc || '').trim();
  if (/[\u4e00-\u9fa5]/.test(d)) return d;
  for (const [re, cn] of NAME_MAP) { if (re.test(hay)) return cn; }
  if (/[\u4e00-\u9fa5]/.test(String(name || ''))) return String(name).trim();
  return a || '';
}

function toItem(raw) {
  const id = raw.kind + '|' + raw.scope + '|' + raw.name;
  const name = String(raw.name || '').slice(0, 80);
  const exe = String(raw.exe || '').trim() || exeOf(raw.command);
  const item = {
    id,
    name,
    command: String(raw.command || ''),
    exe,
    cnName: zhLabel(name, exe, raw.desc, raw.appName),
    desc: String(raw.desc || '').slice(0, 120),
    company: String(raw.company || '').slice(0, 80),
    kind: raw.kind === 'folder' ? 'folder' : 'registry',
    scope: raw.scope === 'machine' ? 'machine' : 'user',
    location: String(raw.location || ''),
    enabled: !!raw.enabled
  };
  cache.set(id, { approval: raw.approval, apHive: raw.apHive, apPath: raw.apPath });
  return item;
}

async function scan() {
  cache.clear();
  const out = await execP(PS_EXE, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT
  ], 25000);
  let data = null;
  try { data = JSON.parse(out.trim() || '{}'); } catch { throw new Error('启动项数据解析失败'); }
  const list = Array.isArray(data.items) ? data.items : (data.items ? [data.items] : []);
  const items = list.map(toItem).filter((it) => it.name);
  items.sort((a, b) => (a.enabled === b.enabled
    ? (a.scope === b.scope ? (a.cnName || a.name).localeCompare(b.cnName || b.name, 'zh-CN') : (a.scope === 'user' ? -1 : 1))
    : (a.enabled ? -1 : 1)));
  return { admin: !!data.admin, items };
}

function hexFor(enabled) {
  return enabled ? '020000000000000000000000' : '030000000000000000000000';
}

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

async function setEnabled(id, enabled) {
  const meta = cache.get(String(id));
  if (!meta) return { ok: false, code: 'stale', error: '扫描结果已过期，请重新扫描后再操作' };
  const root = meta.apHive === 'LOCAL_MACHINE' ? 'HKLM:' : 'HKCU:';
  const keyPath = root + '\\' + meta.apPath;
  const bytes = (enabled ? '0x02' : '0x03') + ',0,0,0,0,0,0,0,0,0,0,0';
  const script = [
    "$ErrorActionPreference='Stop'",
    'try{',
    '  $k=' + psQuote(keyPath),
    '  if(-not (Test-Path -LiteralPath $k)){ New-Item -Path $k -Force | Out-Null }',
    '  $v=[byte[]](' + bytes + ')',
    '  New-ItemProperty -LiteralPath $k -Name ' + psQuote(meta.approval) + ' -PropertyType Binary -Value $v -Force | Out-Null',
    "  'OK'",
    "}catch{ 'ERR:' + $_.Exception.Message }"
  ].join('\r\n');
  try {
    const out = await execP(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script
    ], 15000);
    const text = out.trim();
    if (text === 'OK') return { ok: true, enabled: !!enabled };
    const denied = /拒绝访问|not allowed|Access is denied|未经授权/i.test(text);
    return {
      ok: false,
      code: denied ? 'denied' : 'error',
      error: denied ? '没有权限修改该启动项，请用管理员身份重启后再试'
        : ('写入失败：' + (text.replace(/^ERR:/, '').trim() || '未知错误'))
    };
  } catch (e) {
    return { ok: false, code: 'error', error: '调用系统接口失败：' + String((e && e.message) || e) };
  }
}

function startupFolder() {
  return path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

module.exports = { scan, setEnabled, startupFolder, exeOf, _internals: { PS_SCRIPT, toItem, cache, hexFor } };
