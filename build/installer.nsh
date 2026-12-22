; 安装/覆盖安装完成后通知资源管理器刷新快捷方式与任务栏图标缓存，
; 避免更新图标后桌面仍显示旧的直角图标。
!macro customInstall
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend

; 卸载时若检测到 %TEMP%\realsys-wipe-data.flag（由主程序在一键卸载/清除数据时写入），
; 则一并清掉本机用户数据目录；随后切到 %TEMP%，确保安装目录不被占用后再尝试移除。
!macro customUnInstall
  SetOutPath "$TEMP"
  IfFileExists "$TEMP\realsys-wipe-data.flag" 0 skipWipeData
    RMDir /r "$APPDATA\RealSys"
    RMDir /r "$LOCALAPPDATA\RealSys"
    RMDir /r "$APPDATA\realsys"
    RMDir /r "$LOCALAPPDATA\realsys"
    RMDir /r "$APPDATA\RealSys Command Center"
    RMDir /r "$LOCALAPPDATA\RealSys Command Center"
    RMDir /r "$APPDATA\realsys-command-center"
    RMDir /r "$LOCALAPPDATA\realsys-command-center"
    RMDir /r "$LOCALAPPDATA\realsys-command-center-updater"
    Delete "$TEMP\realsys-wipe-data.flag"
    RMDir /r "$TEMP\realsys-updates"
  skipWipeData:
  RMDir "$INSTDIR"
!macroend
