const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /* 当前运行平台：渲染层据此在非 Windows 上隐藏/禁用 Windows 专属功能 */
  platform: (function () {
    var os = process.platform;
    var arch = process.arch;
    var name = os === 'win32' ? 'Windows' : os === 'darwin' ? 'macOS' : os === 'linux' ? 'Linux' : os;
    var archName = arch === 'x64' ? '64 位' : arch === 'ia32' ? '32 位' : arch === 'arm64' ? 'ARM64' : arch;
    return {
      os: os,
      arch: arch,
      isWindows: os === 'win32',
      isMac: os === 'darwin',
      isLinux: os === 'linux',
      label: name,
      archLabel: archName
    };
  })(),
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),

  /* ---------- 卸载 ----------
     mode: 'keep' 仅卸载程序 | 'wipe' 连同历史记录 | 不传则由弹窗选择
     返回 { ok, mode } 或 { ok:false, error }                    */
  uninstall: (mode) => ipcRenderer.invoke('app:uninstall', mode),
  /* 一键卸载：确认一次即移除程序、快捷方式、卸载项与本机全部数据
     返回 { ok:true, mode:'oneclick', kind } 或 { ok:false, error }        */
  oneClickUninstall: () => ipcRenderer.invoke('app:oneclick-uninstall'),
  // 'installed' | 'portable' | 'none'
  installKind: () => ipcRenderer.invoke('app:install-kind'),

  /* ---------- 启动项 ----------
     scan()      → { admin, items:[{id,name,command,exe,kind,scope,location,enabled}] } 或 { error }
     toggle(id, enable) → { ok } 或 { ok:false, code:'denied'|'stale'|'error', error } */
  startupScan: () => ipcRenderer.invoke('startup:scan'),
  startupToggle: (id, enabled) => ipcRenderer.invoke('startup:toggle', id, enabled),
  startupOpenFolder: () => ipcRenderer.invoke('startup:open-folder'),
  relaunchAdmin: () => ipcRenderer.invoke('app:relaunch-admin'),

  /* ---------- 系统信息 ----------
     scan() → { ok:true, data:{computer,os,cpu,memory,gpus,disks,volumes,storage,network,touch} }
            或 { ok:false, error }                                       */
  sysScan: () => ipcRenderer.invoke('sys:scan'),

  /* ---------- C 盘清理 ----------
     scan() → { ok:true, data:{ admin, disk:{total,free,used}, groups:[{id,title,items:[{id,label,path,bytes,cleanable}]}], total, cleanable } }
     clean(ids) → { ok:true, freed, removed, failed, needsAdmin, disk }  */
  diskScan: () => ipcRenderer.invoke('disk:scan'),
  diskClean: (ids) => ipcRenderer.invoke('disk:clean', ids),
  /* 多磁盘检测与清理（本地固定磁盘 + 可移动磁盘 / U 盘）
     driveList() → { ok:true, data:{ drives:[{letter:'D:',type,kind:'fixed'|'usb'|'removable',removable,label,fs,total,free,used}] } } 或 { ok:false, error }
     driveScan(letter) → { ok:true, data:{ exists, letter, drive:{exists,letter,label,fs,total,free,used,removable}, folderCount, fileCount, folders:[{name,path,bytes}], files:[{name,path,bytes}] } } 或 { ok:false, error }
     driveApps(letter) → { ok:true, data:{ exists, letter, count, apps:[{id,name,version,publisher,location,size,hasUninstaller}] } }
     driveUninstall(letter, id) → { ok:true, app:{id,name,location}, startedAt } 或 { ok:false, error }
     driveJunk(letter) → { ok:true, data:{ exists, letter, admin, items:[{id,cat,label,path,bytes,mode,note,protected,admin}] } }
     driveClean(letter, ids) → { ok:true, freed, failed, items:[{id,freed,failed,missing}], drive:{letter,total,free,used}|null }
     driveLeftoverCheck(letter, path) → { ok:true, data:{ exists, bytes, path, valid } }
     driveLeftoverRemove(letter, path) → { ok:true, missing, failed, freed, drive } 或 { ok:false, error }
     recycleScan() → { ok:true, data:{ items:[{letter,path,exists,bytes,count,limited}], totalBytes, totalCount, scannedAt } } 或 { ok:false, error }
     recycleClean(letters) → { ok:true, freed, failed, items:[{letter,path,exists,bytesBefore,freed,failed,error,drive}] } 或 { ok:false, error } */
  driveList: () => ipcRenderer.invoke('disk:list-drives'),
  driveScan: (letter) => ipcRenderer.invoke('disk:drive-scan', letter || 'D'),
  driveApps: (letter) => ipcRenderer.invoke('disk:drive-apps', letter || 'D'),
  driveUninstall: (letter, id) => ipcRenderer.invoke('disk:drive-uninstall', letter || 'D', id),
  driveJunk: (letter) => ipcRenderer.invoke('disk:drive-junk', letter || 'D'),
  driveClean: (letter, ids) => ipcRenderer.invoke('disk:drive-clean', letter || 'D', ids),
  driveLeftoverCheck: (letter, p) => ipcRenderer.invoke('disk:drive-leftover-check', letter || 'D', p),
  driveLeftoverRemove: (letter, p) => ipcRenderer.invoke('disk:drive-leftover-remove', letter || 'D', p),
  recycleScan: () => ipcRenderer.invoke('disk:recycle-scan'),
  recycleClean: (letters) => ipcRenderer.invoke('disk:recycle-clean', Array.isArray(letters) ? letters : []),

  /* ---------- 优化方案 ----------
     scan() → { ok:true, data:{items:[{id,cat,title,desc,status,current,target,backedUp}],planName,backupCount} }
     apply(ids) / restore(ids) → { ok, applied|restored, failed, skipped, backupCount } */
  tuneScan: () => ipcRenderer.invoke('tuneup:scan'),
  tuneApply: (ids) => ipcRenderer.invoke('tuneup:apply', ids),
  tuneRestore: (ids) => ipcRenderer.invoke('tuneup:restore', ids),

  /* ---------- 游戏识别与逐游戏优化 ---------- */
  gameScan: () => ipcRenderer.invoke('game:scan'),
  gameProfile: (id) => ipcRenderer.invoke('game:profile', id),
  gameSaveProfile: (id, values) => ipcRenderer.invoke('game:save-profile', id, values),
  gameExportPlan: (id, values, name) => ipcRenderer.invoke('game:export-plan', id, values, name),
  gameOpenExe: (exe) => ipcRenderer.invoke('game:open-exe', exe),
  gameSaves: (id) => ipcRenderer.invoke('game:saves', id),
  gameCleanSave: (id) => ipcRenderer.invoke('game:clean-save', id),
  gameCleanableSaves: () => ipcRenderer.invoke('game:cleanable-saves'),

  /* ---------- 内存回收 ----------
     返回 { ok:true, mainFreed } 或 { ok:false, error } */
  reclaimMemory: () => ipcRenderer.invoke('app:reclaim-memory'),

  /* ---------- 在线更新 ----------
     check(opts)     → { ok, configured, current, latest, hasUpdate, notes, size, file, ... } 或 { ok:false, error }
     download()      → { ok, file, size } 或 { ok:false, error }
     install()       → { ok, installing:true } 或 { ok:false, error }
     onProgress(cb)  → 返回取消订阅函数，事件 { phase:'download'|'verify'|'install', received, total, percent } */
  appVersion: () => ipcRenderer.invoke('app:version'),
  updateCheck: (opts) => ipcRenderer.invoke('update:check', opts || {}),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, data) => { try { cb(data || {}); } catch { /* 忽略 */ } };
    ipcRenderer.on('update:progress', handler);
    return () => { try { ipcRenderer.removeListener('update:progress', handler); } catch { /* 忽略 */ } };
  },

  /* ---------- 云端账户与历史同步 ----------
     getState()          → { ok:true, user:{id,email,phone,name}|null } 或 { ok:false, error, offline? }
     open('login'|'history') → 在应用内打开账户中心窗口（登录/注册或查看云端历史）
     logout()            → { ok:true } 或 { ok:false, error }
     push(records)       → { ok:true, pushed, inserted } 或 { ok:false, error, code? }
     list(opts)          → { ok:true, records, total } 或 { ok:false, error }
     remove(id)          → { ok:true } 或 { ok:false, error }
     onState(cb)         → 返回取消订阅函数，登录/退出后主进程推送最新状态 */
  cloud: {
    getState: () => ipcRenderer.invoke('cloud:state'),
    open: (target) => ipcRenderer.invoke('cloud:open', target === 'history' ? 'history' : 'login'),
    logout: () => ipcRenderer.invoke('cloud:logout'),
    push: (records) => ipcRenderer.invoke('cloud:push', records),
    list: (opts) => ipcRenderer.invoke('cloud:list', opts || {}),
    remove: (id) => ipcRenderer.invoke('cloud:delete', id),
    openSite: () => ipcRenderer.invoke('cloud:open-site'),
    onState: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const handler = (_e, state) => { try { cb(state || {}); } catch (err) { /* 忽略 */ } };
      ipcRenderer.on('cloud:state', handler);
      return () => { try { ipcRenderer.removeListener('cloud:state', handler); } catch (err) { /* 忽略 */ } };
    }
  },

  /* ---------- 主题 ---------- */
  setTheme: (theme) => ipcRenderer.send('app:theme', theme)
});
