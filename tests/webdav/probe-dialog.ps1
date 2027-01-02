# Scope both answers to the isolated worker and its exact native confirmation.
param([int]$ProcessId,[ValidateSet("Yes","No")]$Answer,[switch]$S3Compatible)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class ProbeDialog {
  delegate bool Visit(IntPtr window,IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb,IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr win,out int process);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr win,StringBuilder title,int len);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr win,int id);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr win,int msg,IntPtr wp,IntPtr lp);
  public static bool Choose(int pid,bool yes,bool compatible){
    bool sent=false;
    EnumWindows((win,data)=>{
      GetWindowThreadProcessId(win,out int owner);
      if(owner!=pid)return true;
      var name=new StringBuilder(128);
      GetWindowTextW(win,name,128);
      if(name.ToString()!=(compatible?"S3 · 启用兼容同步":"WebDAV · 检查写入能力"))return true;
      var button=GetDlgItem(win,yes?6:7);
      if(button!=IntPtr.Zero)sent=PostMessageW(button,245,IntPtr.Zero,IntPtr.Zero);
      return !sent;
    },IntPtr.Zero);
    return sent;
  }
}
'@
$deadline=(Get-Date).AddSeconds(10)
do {
  Start-Sleep -Milliseconds 100
  if ([ProbeDialog]::Choose($ProcessId,($Answer -eq "Yes"),$S3Compatible.IsPresent)) { exit 0 }
} while ((Get-Date) -lt $deadline)
throw 'No fixture-owned probe confirmation'
