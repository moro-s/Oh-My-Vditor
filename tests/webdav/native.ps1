# Limit UI automation to the isolated process and the exact fixture dialog.
param([int]$ProcessId, [string]$Destination, [ValidateSet('选择本地笔记库','打开 Markdown 文件','另存为 · 请使用新文件名','导出副本 · 请使用新文件名')][string]$Title='选择本地笔记库')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$property = [Windows.Automation.PropertyCondition]
$owned = $property::new($element::ProcessIdProperty, $ProcessId)
$deadline = (Get-Date).AddSeconds(20)
do {
  $windows = $element::RootElement.FindAll($scope::Children,$owned)
  $dialog = $windows | Where-Object { $_.Current.ClassName -eq '#32770' -and $_.Current.Name -eq $Title } | Select-Object -First 1
  if ($dialog) { break }
  Start-Sleep -Milliseconds 150
} while ((Get-Date) -lt $deadline)
if (!$dialog) { throw 'No matching native dialog' }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NativeExport {
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hwnd,uint msg,IntPtr wParam,string text);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] public static extern IntPtr ReadText(IntPtr hwnd,uint msg,IntPtr wParam,System.Text.StringBuilder text);
 [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr parent, int id);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp);
}
'@
$hwnd = [IntPtr]$dialog.Current.NativeWindowHandle
$button = '2'
if ($Destination) {
  if ($Title -eq '选择本地笔记库') {
    $id='1152'
    $base = (Resolve-Path -LiteralPath '.m0-test').Path
    if (!(Test-Path -LiteralPath $Destination -PathType Container) -or $Destination -cnotmatch ('^'+[regex]::Escape($base)+'\\m2-[a-zA-Z0-9]{6}\\T\\甲\\中文 库(\\空目录)?$')) {throw 'Test path required'}
  } else {
    $parent = (Resolve-Path -LiteralPath (Split-Path -Parent $Destination)).Path
    $base = (Resolve-Path -LiteralPath '.m0-test').Path
    if ((Split-Path -Leaf $parent) -notmatch '^native-[0-9]{13}$' -or (Split-Path -Parent $parent) -ne $base -or
        $Destination -cne (Join-Path $parent (Split-Path -Leaf $Destination)) -or
        (Split-Path -Leaf $Destination) -notmatch '^(原稿|重名|导出|另存|样例|新建)\.md$') { throw "Unexpected test path" }
    if ((Split-Path -Leaf $Destination) -eq '重名.md' -and ([IO.File]::ReadAllText($Destination) -cne '不覆盖')) {throw 'Unexpected duplicate fixture'}
    $id=if($Title -eq '打开 Markdown 文件'){'1148'}else{'1001'}
  }
  Start-Sleep -Milliseconds 750
  $edit = $dialog.FindAll($scope::Descendants,$property::new($element::AutomationIdProperty,$id)) |
    Where-Object { $_.Current.ClassName -eq 'Edit' } | Select-Object -First 1
  if (!$edit) {
   throw 'No native filename control'
  }
  $handle = [IntPtr]$edit.Current.NativeWindowHandle
  $buffer = [Text.StringBuilder]::new(1024)
  [void][NativeExport]::SendMessage($handle,0x0C,[IntPtr]::Zero,$Destination)
  [void][NativeExport]::ReadText($handle,0x0D,[IntPtr]1024,$buffer)
  if ($buffer.ToString() -cne $Destination) { throw 'Filename did not match' }
  $button = '1'
}
$handle = [NativeExport]::GetDlgItem($hwnd,[int]$button)
if (!$handle -or ![NativeExport]::PostMessage($handle,0xF5,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'Cannot click the dialog button' }
Start-Sleep -Milliseconds 350

if($Destination -and (Split-Path -Leaf $Destination) -eq '重名.md'){
  $deadline = (Get-Date).AddSeconds(4)
  do {
    $windows = $element::RootElement.FindAll($scope::Children,$owned)
    $confirm = $windows | Where-Object { $_.Current.ClassName -eq '#32770' -and $_.Current.NativeWindowHandle -ne $hwnd.ToInt32() -and $_.Current.Name -like '*另存为*' } | Select-Object -First 1
    if(!$confirm){
      $confirm=$dialog.FindAll($scope::Descendants,$property::new($element::ClassNameProperty,'#32770')) | Where-Object { $_.Current.ProcessId -eq $ProcessId -and $_.Current.Name -like '*另存为*' } | Select-Object -First 1
    }
    if($confirm){break}
    Start-Sleep -Milliseconds 100
  } while ((Get-Date) -lt $deadline)
  if(!$confirm) {
    if(!($windows | Where-Object { $_.Current.ClassName -eq '#32770' })){exit 0}
    throw "No duplicate confirmation"
  }
  Start-Sleep -Milliseconds 700
  $texts=($confirm.FindAll($scope::Descendants,[Windows.Automation.Condition]::TrueCondition) | ForEach-Object {$_.Current.Name}) -join ' '
  if($texts -notmatch '重名\.md' -or $texts -notmatch '替换|覆盖') {throw "Unexpected confirmation"}
  $yes=$confirm.FindFirst($scope::Descendants,$property::new($element::AutomationIdProperty,'CommandButton_6'))
  if(!$yes){
    $buttons=$confirm.FindAll($scope::Descendants,$property::new($element::ControlTypeProperty,[Windows.Automation.ControlType]::Button))
    $yes=$buttons|Where-Object {$_.Current.Name -match '^是|^Yes|^替换|^覆盖'} | Select-Object -First 1
    if(!$yes){
      $children=$confirm.FindAll($scope::Descendants,[Windows.Automation.Condition]::TrueCondition)
      $handle=[NativeExport]::GetDlgItem([IntPtr]$confirm.Current.NativeWindowHandle,6)
      if($handle -and [NativeExport]::PostMessage($handle,0xF5,[IntPtr]::Zero,[IntPtr]::Zero)){exit 0}
      throw 'Could not locate confirmation'
    }
  }
  if($yes.Current.AutomationId -ne 'CommandButton_6' -or $yes.Current.ClassName -ne 'CCPushButton' -or $confirm.Current.ProcessId -ne $ProcessId -or $confirm.Current.NativeWindowHandle -eq $hwnd.ToInt32()){throw 'Unexpected duplicate control'}
  if(![NativeExport]::PostMessage([IntPtr]$confirm.Current.NativeWindowHandle,0x466,[IntPtr]6,[IntPtr]::Zero)){throw 'Unable to confirm fixture'}
}
