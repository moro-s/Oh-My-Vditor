# Only the owned process, generated CLI input, and cancellation of the destination.
param([int]$ProcessId,[string]$Title,[string]$Destination)
$ErrorActionPreference='Stop'
if ($Title -ceq '选择离线加密副本（包含 info.json）') {
  $base=[IO.Path]::GetTempPath().TrimEnd('\')
  if ($Destination -cnotmatch ('^'+[regex]::Escape($base)+'\\je-[a-zA-Z0-9]{6}\\A-exchange$') -or
      !(Test-Path -LiteralPath (Join-Path $Destination 'info.json') -PathType Leaf)) {throw 'Fixture required'}
} elseif ($Title -cne '请选择独立空目录' -or $Destination) {throw 'Only cancellation allowed'}
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FolderPicker {
  delegate bool Visit(IntPtr hwnd,IntPtr value);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb,IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Visit cb,IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr win,out int process);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr win,StringBuilder title,int len);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr win,StringBuilder title,int len);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr win,int id);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr win);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr win);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr win,int msg,IntPtr param,string text);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr ReadText(IntPtr win,int msg,IntPtr param,StringBuilder text);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr win,int msg,IntPtr wp,IntPtr lp);
  public static bool Act(int pid,string title,string dir){
    bool sent=false;
    EnumWindows((win,arg)=>{
      GetWindowThreadProcessId(win,out int owner);
      if(owner!=pid || !IsWindowVisible(win))return true;
      var buf=new StringBuilder(1024);
      GetWindowTextW(win,buf,1024);
      if(buf.ToString()!=title)return true;
      bool cancel=String.IsNullOrEmpty(dir);
      var button=GetDlgItem(win,cancel?2:1);
      if(button==IntPtr.Zero)return true;
      if(!cancel){
        IntPtr edit=IntPtr.Zero;
        EnumChildWindows(win,(w,x)=>{
          GetClassNameW(w,buf,1024);
          if(buf.ToString()=="Edit" && IsWindowVisible(w) && GetDlgCtrlID(w)==1152)edit=w;
          return true;
        },IntPtr.Zero);
        if(edit==IntPtr.Zero)return true;
        SendMessageW(edit,12,IntPtr.Zero,dir);
        ReadText(edit,13,(IntPtr)1024,buf);
        if(buf.ToString()!=dir)return true;
      }
      sent=PostMessageW(button,245,IntPtr.Zero,IntPtr.Zero);
      return !sent;
    },IntPtr.Zero);
    return sent;
  }
}
'@
$deadline=(Get-Date).AddSeconds(12)
do {
  Start-Sleep -Milliseconds 350
  if ([FolderPicker]::Act($ProcessId,$Title,$Destination)) {exit 0}
} while ((Get-Date) -lt $deadline)
throw 'No matching test picker'
