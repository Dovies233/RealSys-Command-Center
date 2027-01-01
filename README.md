# RealSys

Windows / macOS / Linux 桌面系统管理与监控工具，基于 Electron 32 构建，支持在线检查更新。

> 软件名称已简化为 **RealSys**；GitHub 仓库与官网地址仍沿用 RealSys-Command-Center。

- 官网：<https://dovies233.github.io/RealSys/>
- 最新版本下载：<https://github.com/Dovies233/RealSys-Command-Center/releases/latest>
- 当前版本：2.8.2（Windows x64 / ARM64 / Win7·32 位兼容版 / macOS / Linux）
- 平台支持：
  - Windows 10/11 x64（主版本，功能完整）
  - Windows ARM64（功能与 x64 一致，独立更新通道 `latest-win-arm64.json`）
  - Windows 7 SP1 / 8 / 8.1 与 32 位 Windows（Win7 / 32 位兼容版，Electron 22）
  - macOS Intel / Apple Silicon（DMG + ZIP，未签名）
  - Linux x64 / ARM64（AppImage + deb）
  - 非 Windows 版本提供系统信息、监控中心、主题布局与云端同步；启动项、清理、优化、游戏中心、显卡加速、一键卸载与程序内自动更新自动停用，相关 IPC 返回 `UNSUPPORTED_PLATFORM`。
  - iPhone / iPad 的 iOS 系统不支持（Electron 无法运行，且 iOS 沙盒不允许系统清理类能力），不在发布范围内。

## 功能

| 模块 | 代码位置 | 说明 |
| --- | --- | --- |
| 电脑概览 / 系统信息 / 监控中心 | `sysinfo.js`、`main.js` | 展示硬件与系统状态，并可一键回收内存 |
| 一键优化 / 优化方案 | `tuneup.js`、`main.js` | 扫描并应用系统优化项，支持恢复默认；分类可折叠 |
| 启动项管理 | `startup.js`、`main.js` | 查看与启停开机启动项，打开启动文件夹 |
| C 盘清理（已并入磁盘检测） | `diskclean.js`、`main.js`、`app/index.html` | 原「C 盘清理」不再单独占导航项；选择磁盘检测中的 C 盘时，系统缓存、日志与转储、更新残留、无用残留文件、卸载后的剩余文件等分组与磁盘检测分组同页展示，共用「全选可清理 / 清理选中」；包含 DirectX 着色器缓存、C 盘回收站、旧版系统升级暂存与失效快捷方式 |
| 磁盘检测（多盘 / U 盘） | `diskclean.js`、`main.js` | 自动列出本机全部本地固定磁盘与可移动磁盘 / U 盘，插入或拔出磁盘后自动更新列表并切换、检测新磁盘，无需手动刷新；按所选磁盘检测（容量即时显示，文件夹占用最多统计约 20 秒并允许按已读取部分出结果，软件与无用文件独立加载）容量与根目录文件夹 / 大文件排名，读取注册表列出该盘已装软件并启动官方卸载程序一键卸载；自动检索该盘回收站、临时目录、升级暂存、Steam 缓存与长期未改安装包等无用文件，按勾选清理；C 盘同时加载原 C 盘清理分组，一次勾选即可同时清理系统缓存与无用文件；卸载后检查并确认清理残留文件夹；页面最上方固定显示「回收站清理」卡片，按磁盘列出各本地磁盘与 U 盘回收站的文件数与占用空间，可直接清空单个磁盘的回收站或一键清空全部（均需二次确认），清空后立即刷新并提示实际释放空间 |
| 游戏中心 / 显卡加速 | `gameboost.js`、`main.js` | 自动识别本机游戏与游戏启动器（Steam / Epic / WeGame / EA app / Ubisoft Connect / Rockstar / 鹰角启动器 / 网易发烧游戏 等），游戏启动器单独成列可直接启动；游戏列表按所属平台分组排列；游戏配置、存档清理与性能方案导出 |
| 在线更新 | `updater.js`、`preload.js` | 自动检查新版本，用户确认后下载、校验并静默安装 |
| 云端账户与历史同步 | `cloud.js`、`preload.js`、`app/index.html` | 可选功能：设置 → 云端账户 登录后，把系统日志与检测快照保存到 RealSys 云端（仅本人可见），网页端为 `https://realsys-auth.app.workbuddy.host`；主进程隐藏窗口加载已发布的账户中心页面调用云端 SDK，弹窗在持久化分区内完成登录/查看历史；未登录时不上传任何数据 |
| 卸载与清除数据 | `main.js`、`build/installer.nsh` | 支持保留或清除用户数据后卸载 |

界面位于 `app/index.html`（由主进程直接加载）。应用图标采用透明圆角边设计（`build/icon.png`，同步到 `site/assets/app-icon.png`），安装器完成后会通知资源管理器刷新图标缓存。

## Windows 7 / 32 位兼容版

- 适用系统：Windows 7 SP1 / 8 / 8.1（32 位或 64 位）以及 32 位 Windows 10 / 11。64 位 Windows 10 / 11 继续使用主版本（Electron 32，x64）。
- 运行时：兼容版采用 Electron 22.3.27（官方最后一个支持 Windows 7 / 8 / 8.1 的版本）的 32 位（ia32）构建。`wincompat.js` 在 32 位进程运行于 64 位 Windows 时通过 `Sysnative` 启动 64 位 PowerShell，避免注册表与 System32 重定向到 32 位视图；在真正的 32 位系统上仍使用系统自带 PowerShell。
- 前置条件：Windows 7 默认只带 PowerShell 2.0，而本程序依赖 `Get-CimInstance`、`ConvertTo-Json` / `ConvertFrom-Json`、`Clear-RecycleBin` 等命令，需要先安装 Windows Management Framework 5.1（PowerShell 5.1，需 .NET Framework 4.5.2 以上及必要系统更新）。缺少时程序启动后会弹出提示窗口，部分功能不可用。
- 界面兼容：Chromium 108 不支持 CSS `color-mix()`，界面中相关颜色已改为预先计算的 CSS 变量（按深浅主题分别取值），旧版 Chromium 与新版本显示一致。
- 更新兼容：旧版 Electron 没有 `net.fetch`，`updater.js` 自动回退到 `net.request`。兼容版读取 `latest-win7.json` 更新通道，主版本读取 `latest.json`。
- 打包命令（需先准备 Electron 22.3.27 的 win32-ia32 运行时目录）：

```
electron-builder --win nsis --ia32 -c.electronVersion=22.3.27 -c.electronDist=<electron-v22.3.27-win32-ia32 解压目录> -c.nsis.artifactName="RealSys-${version}-win7-x86-setup.exe"
node tools/make-update-feed.js --legacy
```

  产物为 `dist/RealSys-<version>-win7-x86-setup.exe` 与 `dist/latest-win7.json`，与主版本安装包、`latest.json` 一起上传到同一个 GitHub Release。本仓库已封装为 `node tools/build-legacy.js --e22 <e22解压目录>`。

## 多平台构建与发布

| 平台 | 产物 | 本机构建 | CI 自动构建 |
| --- | --- | --- | --- |
| Windows x64 | `RealSys-<v>-setup.exe` | `npm run dist:win:x64` | 本地发布 |
| Windows ARM64 | `RealSys-<v>-win-arm64-setup.exe` | `npm run dist:win:arm64` | `.github/workflows/release.yml` |
| Windows 7 / 32 位 | `RealSys-<v>-win7-x86-setup.exe` | `node tools/build-legacy.js` | 同上 |
| macOS Intel / Apple Silicon | `RealSys-<v>-mac-x64.dmg` / `-mac-arm64.dmg`（及 zip） | 需 macOS 主机 | 同上 |
| Linux x64 / ARM64 | `RealSys-<v>-linux-x64.AppImage` / `.deb`（及 arm64） | 需 Linux 主机或 Docker | 同上 |

- 推送 `v*` 标签后，GitHub Actions 会自动构建 Linux、macOS、Windows ARM64、Windows 7 / 32 位安装包，并追加到同名 Release（不覆盖已有的 Windows x64 包与更新清单）。
- 更新清单：`latest.json`（x64）、`latest-win-arm64.json`（ARM64）、`latest-win7.json`（Win7/32 位与旧版系统）。
- macOS 包未签名与公证，首次打开需在「系统设置 → 隐私与安全性」中放行；Linux AppImage 需 `chmod +x`。
- 非 Windows 的安装包不走程序内自动更新，官网「全平台下载」与「历史版本」直接链接 GitHub Releases 中各平台附件。

## 在线更新机制

1. 程序启动约 3.5 秒后检查一次，之后每 6 小时复查；也可在设置页手动检查。
2. 请求 `update-config.json` 中 `baseUrl` 下的 `latest.json`，与当前版本比较；有更新时仅在顶栏与设置页提示，不自动下载。
3. 用户点击更新后，安装包下载到 `%TEMP%\realsys-updates`，并按 `latest.json` 校验文件大小与 SHA-256。
4. 校验通过后以 `--updated /S /currentuser --force-run` 参数启动 NSIS 安装包并退出旧进程，由安装器完成替换并自动重启。

当前更新源为 GitHub Releases：

```
https://github.com/Dovies233/RealSys-Command-Center/releases/latest/download/
```

该目录下的 `latest.json` 与安装包由 `tools/make-update-feed.js` 生成，需作为同一 Release 的附件上传，且该 Release 必须已发布并设为 Latest。

## 目录结构

```
app/index.html            程序界面（单页）
main.js                   主进程入口与 IPC
cloud.js                  云端账户桥接（隐藏窗口 + 登录/历史弹窗）
wincompat.js              Win7 / 32 位兼容辅助（PowerShell 路径与系统版本判断）
preload.js                预加载脚本
updater.js                在线更新模块
startup.js / sysinfo.js / diskclean.js / tuneup.js / gameboost.js
                         各功能模块
update-config.json        客户端读取的更新源 baseUrl
build/                    图标与 NSIS 安装器脚本
site/                     官网模板、样式、脚本与站点配置
tools/                    更新清单、官网构建脚本与更新说明
index.html                官网构建产物（GitHub Pages 入口，勿直接编辑）
package.json              脚本与 electron-builder 配置
```

## 本地开发

需要 Windows x64 与 Node.js。

```bash
npm install
npm start
```

## 打包与官网构建

```bash
# 打包 NSIS 安装包 → 生成更新清单 → 生成单文件官网（dist-site/）
npm run dist:online

# 仅生成更新清单（需已存在 dist/ 下对应安装包）
npm run feed

# 仅生成官网（读取 site/site.config.json 与 dist/latest.json）
npm run site
```

产物说明：

- `dist/RealSys-<版本>-setup.exe`：NSIS 安装包
- `dist/latest.json`：版本、文件名、大小、SHA-256、发布日期与更新说明
- `dist-site/index.html`：内联样式、脚本与图标的单文件官网，对应仓库根目录 `index.html`
- `dist-site/update-config.json`：写入更新源 `baseUrl` 的配置副本

## 发布新版本

使用一键发布脚本 `tools/release.js`（需已登录 `gh`、工作区干净、Node.js 22+）：

```bash
# 自动把修订号 +1，并用 --notes 提供本次更新说明
npm run release -- --notes "本次更新说明"

# 指定版本号 / 从文件读取更新说明
npm run release -- --version 2.9.0 --notes-file notes.txt

# 只做预检与打印计划，不改任何文件
npm run release -- --dry-run --version 2.9.0 --notes "test"
```

脚本按顺序执行：

1. 更新 `package.json`、`package-lock.json`、`README.md` 的版本号，把更新说明写入 `tools/update-notes.txt`，提交 `Release v<版本>`。
2. 构建 Windows x64、Windows ARM64、Windows 7 / 32 位三个安装包，生成并校验 `latest.json`、`latest-win-arm64.json`、`latest-win7.json`（版本、文件名、大小、SHA-256 必须与安装包一致）。
3. 静默覆盖安装本机桌面端并核验安装目录版本（`--skip-install` 可跳过）。
4. 推送 `main` 与版本标签，触发 GitHub Actions 构建 Linux、macOS 并追加到 Release。
5. 创建或更新 GitHub Release：上传三个 Windows 安装包与三份清单，设为 Latest，并等待 CI 结束后核对全部 8 个 Linux / macOS 附件。
6. 把三份清单与 `versions.json`（通过 GitHub API 分页拉取全部 Release）写入官网项目，执行 `build.js`，再把 `deploy/index.html` 通过 GitHub API 部署到 `Dovies233/RealSys`。

常用选项：`--skip-build`（复用 `dist/` 现有安装包）、`--skip-push`（只做本地提交与构建）、`--skip-site`（不更新官网）、`--no-wait-ci`（不等待 CI）、`--ci-timeout <分钟>`（默认 25）。若中途失败（例如推送阶段网络异常），可执行 `node tools/release.js --version <当前版本> --skip-build --skip-install` 从断点续跑。

> 旧的手工发布流程（`npm run dist:online`、手工建 Release、手工覆盖仓库根目录 `index.html`）已由脚本替代，`dist-site/` 与仓库根目录 `index.html` 也不再是当前官网发布路径（官网源码在独立的 `realsys-website` 项目，部署到 `Dovies233/RealSys` 仓库）。
