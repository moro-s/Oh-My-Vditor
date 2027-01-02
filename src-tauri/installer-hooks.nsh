; Per-user offline setup. Never start an updater or change system runtime settings.
!define /file OMV_MINIMUM "${__FILEDIR__}\webview-min.txt"
!define OMV_RUNTIME_KEY "Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!macro OMV_Stop CODE MESSAGE
  MessageBox MB_ICONSTOP|MB_OK "${MESSAGE}" /SD IDOK
  SetErrorLevel ${CODE}
  Quit
!macroend

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  !ifdef OMV_PROBE
    ReadEnvStr $R0 "OMV_PROBE_RUNTIME"
    StrCpy $R1 ""
  !else
    SetRegView 64
    ReadRegStr $R0 HKLM "SOFTWARE\WOW6432Node\${OMV_RUNTIME_KEY}" "pv"
    ReadRegStr $R1 HKCU "Software\${OMV_RUNTIME_KEY}" "pv"
  !endif
  ; NSIS integer comparison takes the major component of the dotted version.
  ${If} $R0 < ${OMV_MINIMUM}
  ${AndIf} $R1 < ${OMV_MINIMUM}
    !insertmacro OMV_Stop 21 "需要 Microsoft Edge WebView2 Runtime ${OMV_MINIMUM} 或更高版本。$\r$\n请在联网电脑上从 Microsoft 下载 Evergreen 独立安装程序 (x64)，复制到本机安装后重试。$\r$\nhttps://developer.microsoft.com/microsoft-edge/webview2/"
  ${EndIf}
  ClearErrors
  GetTempFileName $R2 "$INSTDIR"
  IfErrors omv_unwritable
  Delete "$R2"
  IfErrors omv_unwritable
  System::Call 'kernel32::GetDiskFreeSpaceExW(w "$INSTDIR", *l .r0, p 0, p 0) i.R3'
  IntCmp $R3 0 omv_unwritable
  !ifdef OMV_PROBE
    ReadEnvStr $0 "OMV_PROBE_SPACE"
  !endif
  System::Int64Op $0 < 67108864
  Pop $R3
  ${If} $R3 != 0
    !insertmacro OMV_Stop 22 "安装目录可用空间不足。请至少留出 64 MiB 后重试。"
  ${EndIf}
  IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 omv_ready
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.R4'
  ${If} $R4 == -1
    !insertmacro OMV_Stop 24 "无法写入已有程序。请关闭 Oh-My-Vditor 并检查文件权限后重试。"
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p R4)'
  Goto omv_ready
  omv_unwritable:
    !insertmacro OMV_Stop 23 "无法写入安装目录。请检查路径和权限，选择当前用户可写的本机目录。"
  omv_ready:
  IfSilent omv_done
  MessageBox MB_ICONQUESTION|MB_OKCANCEL "即将安装 Oh-My-Vditor ${VERSION}（仅当前用户）$\r$\n目录：$INSTDIR$\r$\n已检测到 WebView2，安装过程无需联网。" IDOK omv_done
  SetErrorLevel 2
  Quit
  omv_done:
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $0
  ClearErrors
!macroend
