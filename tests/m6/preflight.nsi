; Compile only the validation hook. No installation, registry writes or shortcuts.
Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "RC02 preflight"
OutFile "$%OMV_PROBE_EXE%"
!include LogicLib.nsh
!define MAINBINARYNAME "fixture"
!define VERSION "fixture-only"
!define OMV_PROBE
!include "..\..\src-tauri\installer-hooks.nsh"
Section
  ReadEnvStr $INSTDIR "OMV_PROBE_DEST"
  !insertmacro NSIS_HOOK_PREINSTALL
  SetErrorLevel 0
SectionEnd
