# Limit UI automation to the isolated process and the exact export dialog.
param([int]$ProcessId, [string]$Destination, [switch]$SaveAs)
$title = if ($SaveAs) { '另存为 · 请使用新文件名' } else { '导出副本 · 请使用新文件名' }
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$property = [Windows.Automation.PropertyCondition]
$owned = $property::new($element::ProcessIdProperty, $ProcessId)
$deadline = (Get-Date).AddSeconds(20)
do {
  $windows = $element::RootElement.FindAll($scope::Children,$owned)
  $dialog = $windows | Where-Object { $_.Current.ClassName -eq '#32770' -and $_.Current.Name -eq $title } | Select-Object -First 1
  if ($dialog) { break }
  Start-Sleep -Milliseconds 150
} while ((Get-Date) -lt $deadline)
if (!$dialog) { throw 'No matching export dialog' }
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
  $parent = (Resolve-Path -LiteralPath (Split-Path -Parent $Destination)).Path
  $base = (Resolve-Path -LiteralPath '.m0-test').Path
  if (!(Split-Path -Leaf $parent).StartsWith('native-export-') -or (Split-Path -Parent $parent) -ne $base -or
      $Destination -ne (Join-Path $parent (Split-Path -Leaf $Destination)) -or
      (Split-Path -Leaf $Destination) -notmatch '^导出 副本\.(md|pdf|png|html)$' -or (Test-Path -LiteralPath $Destination)) {
    throw 'Expected a fresh test copy'
  }
  $edit = $dialog.FindAll($scope::Descendants,$property::new($element::AutomationIdProperty,'1001')) |
    Where-Object { $_.Current.ClassName -eq 'Edit' } | Select-Object -First 1
  if (!$edit) { throw 'No native filename control' }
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
