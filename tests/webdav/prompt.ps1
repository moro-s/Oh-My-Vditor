# Only the owned fixture's masked edit. Never read or echo its content.
param([int]$ProcessId,[switch]$Git,[switch]$Cancel,[ValidateSet(0,1,2)][int]$S3=0)
$ErrorActionPreference = 'Stop'
$fake = [Console]::ReadLine()
if ($fake -notmatch '^[a-f0-9-]{36}$') { throw 'Missing synthetic input' }
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Fixture {
  delegate bool Visit(IntPtr hwnd,IntPtr value);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb,IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Visit cb,IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr win,out int process);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr win,StringBuilder title,int len);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr win,StringBuilder title,int len);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr win,int index);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr win,int id);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr win,int msg,IntPtr param,string text);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr win,int msg,IntPtr wp,IntPtr lp);
  public static bool Enter(int pid,string fake,bool git,bool cancel,int s3){
    bool sent=false;
    EnumWindows((win,arg)=>{
      GetWindowThreadProcessId(win,out int owner);
      if(owner!=pid)return true;
      var name=new StringBuilder(128);
      GetWindowTextW(win,name,128);
      string caption=s3==1?"Oh-My-Vditor · S3 · 1/2 访问密钥 ID":
        s3==2?"Oh-My-Vditor · S3 · 2/2 私密访问密钥":
        git?"Oh-My-Vditor · Git":"Oh-My-Vditor · WebDAV";
      if(name.ToString()!=caption)return true;
      if(cancel){var button=GetDlgItem(win,2);sent=button!=IntPtr.Zero&&PostMessageW(button,245,IntPtr.Zero,IntPtr.Zero);return !sent;}
      var ok=GetDlgItem(win,1);
      if(ok==IntPtr.Zero)return true;
      EnumChildWindows(win,(edit,data)=>{
        GetClassNameW(edit,name,128);
        if(name.ToString()!="Edit" || (GetWindowLongW(edit,-16)&32)==0)return true;
        if(SendMessageW(edit,12,IntPtr.Zero,fake)!=IntPtr.Zero)
          sent=PostMessageW(ok,245,IntPtr.Zero,IntPtr.Zero);
        return !sent;
      },IntPtr.Zero);
      return !sent;
    },IntPtr.Zero);
    return sent;
  }
}
'@
$deadline=(Get-Date).AddSeconds(12)
do {
  Start-Sleep -Milliseconds 150
  if ([Fixture]::Enter($ProcessId,$fake,$Git.IsPresent,$Cancel.IsPresent,$S3)) { exit 0 }
} while ((Get-Date) -lt $deadline)
throw 'No fixture-owned system prompt'
