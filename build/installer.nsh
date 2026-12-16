; 卸载时若检测到 %TEMP%\realsys-wipe-data.flag（由主程序在一键卸载/清除数据时写入），
; 则一并清掉本机用户数据目录；随后切到 %TEMP%，确保安装目录不被占用后再尝试移除。
!macro customUnInstall
  SetOutPath "$TEMP"
  IfFileExists "$TEMP\realsys-wipe-data.flag" 0 skipWipeData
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
