'use strict';
/* ============================================================
   系统信息采集
   全部字段在运行时从本机读取，换一台电脑自动得到该机配置：
     · CIM（WMI）：Win32_ComputerSystem / Processor / PhysicalMemory /
       VideoController / LogicalDisk / NetworkAdapterConfiguration
     · Get-PhysicalDisk：磁盘介质类型（SSD / HDD）与总线
     · 注册表：Windows 版本号、显示版本、UBR、显卡显存（qwMemorySize）
     · Get-PnpDevice：触摸屏是否存在
   不做任何缓存，每次调用都重新采集。
   ============================================================ */
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PS_EXE } = require('./wincompat');

const PS = [
  "$ErrorActionPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
  "$ci=Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'",
  '$cs=Get-CimInstance -ClassName Win32_ComputerSystem',
  '$os=Get-CimInstance -ClassName Win32_OperatingSystem',
  '$cpu=@(Get-CimInstance -ClassName Win32_Processor)[0]',
  '$prod=Get-CimInstance -ClassName Win32_ComputerSystemProduct',
  '$mma=@(Get-CimInstance -ClassName Win32_PhysicalMemoryArray)[0]',
  '$mods=@(Get-CimInstance -ClassName Win32_PhysicalMemory | ForEach-Object {',
  '  [pscustomobject]@{slot=[string]$_.DeviceLocator;bytes=[double]$_.Capacity;speed=[int]$_.Speed;maker=([string]$_.Manufacturer).Trim();part=([string]$_.PartNumber).Trim()}',
  '})',
  '$vram=@{}',
  "Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object {",
  '  $p=Get-ItemProperty $_.PSPath',
  "  if($p.DriverDesc){ $q=0; if($p.'HardwareInformation.qwMemorySize'){ $q=[double]$p.'HardwareInformation.qwMemorySize' }; $vram[$p.DriverDesc.ToLower()]=$q }",
  '}',
  '$gpus=@(Get-CimInstance -ClassName Win32_VideoController | ForEach-Object {',
  '  $n=([string]$_.Name).Trim(); $vb=0',
  '  if($vram.ContainsKey($n.ToLower())){ $vb=$vram[$n.ToLower()] }',
  '  if($vb -le 0){ $vb=[double]$_.AdapterRAM }',
  '  [pscustomobject]@{name=$n;vram=$vb;driver=[string]$_.DriverVersion;date=[string]$_.DriverDate;w=[int]$_.CurrentHorizontalResolution;h=[int]$_.CurrentVerticalResolution;hz=[int]$_.CurrentRefreshRate}',
  '})',
  '$pd=@(); try{ $pd=@(Get-PhysicalDisk | ForEach-Object {',
  '  [pscustomobject]@{model=([string]$_.FriendlyName).Trim();bytes=[double]$_.Size;bus=[string]$_.BusType;media=[string]$_.MediaType;serial=([string]$_.SerialNumber).Trim()}',
  '}) }catch{}',
  '$dd=@(Get-CimInstance -ClassName Win32_DiskDrive | ForEach-Object {',
  '  [pscustomobject]@{model=([string]$_.Model).Trim();bytes=[double]$_.Size;bus=[string]$_.InterfaceType;media="";serial=([string]$_.SerialNumber).Trim()}',
  '})',
  '$vols=@(Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {',
  '  [pscustomobject]@{letter=[string]$_.DeviceID;label=[string]$_.VolumeName;fs=[string]$_.FileSystem;bytes=[double]$_.Size;free=[double]$_.FreeSpace}',
  '})',
  '$nets=@(Get-CimInstance -ClassName Win32_NetworkAdapterConfiguration -Filter "IPEnabled=True" | ForEach-Object {',
  "  [pscustomobject]@{name=([string]\$_.Description).Trim();mac=[string]\$_.MACAddress;ips=@(\$_.IPAddress | Where-Object { \$_ -match '^\\d+\\.' })}",
  '})',
  "$touch=0; try{ $touch=@(Get-PnpDevice -Class HIDClass -Status OK | Where-Object { $_.FriendlyName -match 'Touch Screen|触摸屏' }).Count }catch{}",
  '$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  '$install=""',
  'if($os.InstallDate){ $install=$os.InstallDate.ToString("yyyy-MM-dd HH:mm") }',
  '[pscustomobject]@{',
  '  admin=$adm; user=$env:USERNAME',
  '  computer=[pscustomobject]@{name=[string]$cs.Name;maker=([string]$cs.Manufacturer).Trim();model=([string]$cs.Model).Trim();type=[string]$cs.SystemType;uuid=[string]$prod.UUID}',
  '  os=[pscustomobject]@{caption=[string]$os.Caption;display=[string]$ci.DisplayVersion;build=[string]$ci.CurrentBuild;ubr=[int]$ci.UBR;install=$install;product=[string]$ci.ProductId;arch=[string]$os.OSArchitecture;version=[string]$os.Version}',
  '  cpu=[pscustomobject]@{name=([string]$cpu.Name).Trim();cores=[int]$cpu.NumberOfCores;threads=[int]$cpu.NumberOfLogicalProcessors;mhz=[int]$cpu.MaxClockSpeed;socket=([string]$cpu.SocketDesignation).Trim();l3=[int]$cpu.L3CacheSize}',
  '  memory=[pscustomobject]@{total=[double]$os.TotalVisibleMemorySize*1024;free=[double]$os.FreePhysicalMemory*1024;slots=[int]$mma.MemoryDevices;modules=$mods}',
  '  gpus=$gpus',
  '  disks=$(if($pd.Count -gt 0){$pd}else{$dd})',
  '  volumes=$vols',
  '  network=$nets',
  '  touch=$touch',
  '} | ConvertTo-Json -Depth 6 -Compress'
].join('\r\n');

function execP(timeout = 25000) {
  return new Promise((resolve, reject) => {
    execFile(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS
    ], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
  });
}

const asArr = (v) => (Array.isArray(v) ? v : (v ? [v] : []));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v) => String(v == null ? '' : v).trim();

function bytes(v) { return num(v); }

function readText(p) {
  try { return String(fs.readFileSync(p, 'utf8') || '').trim(); } catch { return ''; }
}

function runQuiet(exe, args) {
  try { return String(execFileSync(exe, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim(); } catch { return ''; }
}

/* macOS / Linux 通用采集：仅使用 Node 内置模块与 POSIX 命令，不依赖 Windows 组件 */
function scanNonWindows() {
  const isMac = process.platform === 'darwin';
  const cpus = os.cpus() || [];
  const first = cpus[0] || {};
  let caption = '';
  let display = '';
  let build = '';
  if (isMac) {
    caption = runQuiet('sw_vers', ['-productName']) || 'macOS';
    display = runQuiet('sw_vers', ['-productVersion']);
    build = runQuiet('sw_vers', ['-buildVersion']);
    if (display) caption += ' ' + display;
  } else {
    const rel = readText('/etc/os-release').split(/\r?\n/).reduce((acc, line) => {
      const i = line.indexOf('=');
      if (i > 0) acc[line.slice(0, i)] = line.slice(i + 1).replace(/^"|"$/g, '');
      return acc;
    }, {});
    caption = rel.PRETTY_NAME || rel.NAME || ('Linux ' + os.release());
    display = rel.VERSION_ID || '';
    build = os.release();
  }

  // 已挂载存储卷：df -kP 为 POSIX 通用格式
  const volumes = [];
  try {
    const out = runQuiet('df', ['-kP']);
    const seen = new Set();
    for (const line of out.split(/\r?\n/).slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 6) continue;
      const kb = Number(parts[1]);
      const avail = Number(parts[3]);
      const mount = parts.slice(5).join(' ');
      if (!mount || !Number.isFinite(kb) || !Number.isFinite(avail)) continue;
      if (/^\/(dev|proc|sys|run|snap|var\/snap|System\/Volumes|private\/var\/run|boot\/efi)(\/|$)/.test(mount)) continue;
      if (seen.has(mount)) continue;
      seen.add(mount);
      volumes.push({
        letter: mount,
        label: mount === '/' ? '系统盘' : (path.basename(mount) || mount),
        fs: '',
        bytes: kb * 1024,
        free: avail * 1024
      });
    }
  } catch { /* 忽略 */ }
  if (!volumes.length) {
    try {
      const st = fs.statfsSync ? fs.statfsSync('/') : null;
      if (st) volumes.push({ letter: '/', label: '系统盘', fs: '', bytes: st.blocks * st.bsize, free: st.bavail * st.bsize });
    } catch { /* 忽略 */ }
  }

  const disks = volumes.map((v) => ({
    model: '存储卷 ' + v.letter, bytes: v.bytes, bus: '', media: '', serial: ''
  }));

  const network = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      const list = ifaces[name] || [];
      const external = list.filter((a) => !a.internal);
      if (!external.length) continue;
      const ips = external.map((a) => a.address).filter(Boolean);
      const mac = (external.find((a) => a.mac && a.mac !== '00:00:00:00:00:00') || {}).mac || '';
      network.push({ name, mac, ips });
    }
  } catch { /* 忽略 */ }

  let maker = '';
  let model = '';
  let uuid = '';
  if (isMac) {
    maker = 'Apple';
    model = runQuiet('sysctl', ['-n', 'hw.model']);
  } else {
    maker = readText('/sys/devices/virtual/dmi/id/sys_vendor');
    model = readText('/sys/devices/virtual/dmi/id/product_name');
    uuid = readText('/sys/devices/virtual/dmi/id/product_uuid');
  }

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const diskTotal = disks.reduce((s, d) => s + d.bytes, 0);
  const volTotal = volumes.reduce((s, v) => s + v.bytes, 0);
  const volFree = volumes.reduce((s, v) => s + v.free, 0);
  let user = '';
  try { user = os.userInfo().username || ''; } catch { user = process.env.USER || process.env.LOGNAME || ''; }
  const isAdmin = typeof process.getuid === 'function' && process.getuid() === 0;

  return {
    capturedAt: Date.now(),
    admin: !!isAdmin,
    user,
    computer: { name: os.hostname(), maker, model: model || os.machine?.() || process.arch, type: process.arch, uuid },
    os: {
      caption, display, build, ubr: 0, install: '', product: process.platform,
      arch: process.arch, version: os.release()
    },
    cpu: {
      name: String(first.model || '').trim(), cores: cpus.length, threads: cpus.length,
      mhz: Math.round(Number(first.speed) || 0), socket: '', l3: 0
    },
    memory: { total: totalMem, free: freeMem, slots: 0, modules: [] },
    gpus: [],
    disks: { items: disks, total: diskTotal },
    volumes,
    storage: { total: volTotal, free: volFree },
    network,
    touch: 0
  };
}

async function scan() {
  if (process.platform !== 'win32') return scanNonWindows();
  const out = await execP();
  let raw;
  try { raw = JSON.parse(out.trim() || '{}'); } catch { throw new Error('系统信息解析失败'); }

  const os = raw.os || {};
  const cpu = raw.cpu || {};
  const mem = raw.memory || {};
  const comp = raw.computer || {};

  const modules = asArr(mem.modules).map((m) => ({
    slot: str(m.slot) || '—',
    bytes: bytes(m.bytes),
    speed: num(m.speed),
    maker: str(m.maker),
    part: str(m.part)
  }));

  const gpus = asArr(raw.gpus).map((g) => ({
    name: str(g.name) || '未知显卡',
    vram: bytes(g.vram),
    driver: str(g.driver),
    date: str(g.date),
    width: num(g.w),
    height: num(g.h),
    hz: num(g.hz)
  })).filter((g) => g.name);

  const disks = asArr(raw.disks).map((d) => ({
    model: str(d.model) || '未知磁盘',
    bytes: bytes(d.bytes),
    bus: str(d.bus),
    media: str(d.media),
    serial: str(d.serial)
  })).filter((d) => d.model);

  const volumes = asArr(raw.volumes).map((v) => ({
    letter: str(v.letter),
    label: str(v.label),
    fs: str(v.fs),
    bytes: bytes(v.bytes),
    free: bytes(v.free)
  })).filter((v) => v.letter);

  const network = asArr(raw.network).map((n) => ({
    name: str(n.name),
    mac: str(n.mac),
    ips: asArr(n.ips).map(str).filter(Boolean)
  })).filter((n) => n.name);

  const diskTotal = disks.reduce((s, d) => s + d.bytes, 0);
  const volTotal = volumes.reduce((s, v) => s + v.bytes, 0);
  const volFree = volumes.reduce((s, v) => s + v.free, 0);

  return {
    capturedAt: Date.now(),
    admin: !!raw.admin,
    user: str(raw.user),
    computer: {
      name: str(comp.name), maker: str(comp.maker), model: str(comp.model),
      type: str(comp.type), uuid: str(comp.uuid)
    },
    os: {
      caption: str(os.caption), display: str(os.display), build: str(os.build),
      ubr: num(os.ubr), install: str(os.install), product: str(os.product),
      arch: str(os.arch), version: str(os.version)
    },
    cpu: {
      name: str(cpu.name), cores: num(cpu.cores), threads: num(cpu.threads),
      mhz: num(cpu.mhz), socket: str(cpu.socket), l3: num(cpu.l3)
    },
    memory: {
      total: bytes(mem.total), free: bytes(mem.free), slots: num(mem.slots),
      modules
    },
    gpus,
    disks: { items: disks, total: diskTotal },
    volumes,
    storage: { total: volTotal, free: volFree },
    network,
    touch: num(raw.touch)
  };
}

module.exports = { scan, _internals: { PS, scanNonWindows } };
