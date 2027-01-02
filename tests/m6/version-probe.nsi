; RC01 only. Exercise the Tauri comparator in a disposable registry namespace.
Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Oh-My-Vditor RC01 probe"
OutFile "$%RC_OUTPUT%"
!addplugindir "$%RC_PLUGINS%"
!include LogicLib.nsh
!define VERSION "$%RC_VERSION%"
!define KEY "Software\OhMyVditor-RC01\$%RC_ID%\Uninstall\Oh-My-Vditor"
VIProductVersion "$%RC_NUMERIC%"
VIAddVersionKey "ProductName" "Oh-My-Vditor"
VIAddVersionKey "FileDescription" "RC01 version probe"
VIAddVersionKey "LegalCopyright" "Oh-My-Vditor"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"

Section
  ReadRegStr $0 HKCU "${KEY}" "DisplayVersion"
  nsis_tauri_utils::SemverCompare "${VERSION}" $0
  Pop $1
  ${If} $1 == 1
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${KEY}" "Payload" "upgraded"
  ${EndIf}
  WriteRegStr HKCU "${KEY}" "Compare" "$1"
SectionEnd
