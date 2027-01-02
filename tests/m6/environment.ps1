#requires -Version 7
# Called only for our isolated profile. Inspect the runtime the app actually spawned.
param([Parameter(Mandatory)][int]$ProcessId)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$app = Get-Process -Id $ProcessId
$os = Get-CimInstance Win32_OperatingSystem
$runtime = Get-CimInstance Win32_Process -Filter "ParentProcessId=$ProcessId AND Name='msedgewebview2.exe'" | Select-Object -First 1
if (!$runtime.ExecutablePath) {throw 'Missing WebView2 child'}
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($app.Path))
$identity = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
$admin = $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
function Get-InstalledToolVersion([string]$Name) {
  $tool = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (!$tool) {return 'unavailable'}
  & $tool.Source --version
}
[ordered]@{
  platform=$os.Caption; system=$os.Version; arch=[Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  client=($os.ProductType -eq 1); hosted=($env:RUNNER_ENVIRONMENT -eq 'github-hosted')
  elevated=$admin; adminGroup=([Security.Principal.WindowsIdentity]::GetCurrent().Groups.Value -contains 'S-1-5-32-544'); disk=$drive.DriveFormat; driveType=$drive.DriveType.ToString()
  cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1).Name; ramKiB=$os.TotalVisibleMemorySize
  webview=(Get-Item -LiteralPath $runtime.ExecutablePath).VersionInfo.FileVersion
  powershell=$PSVersionTable.PSVersion.ToString(); git=(Get-InstalledToolVersion 'git.exe')
  node=(Get-InstalledToolVersion 'node.exe'); rust=(Get-InstalledToolVersion 'rustc.exe')
  path=$app.Path; sha256=(Get-FileHash -LiteralPath $app.Path).Hash.ToLowerInvariant()
  exeVersion=(Get-Item -LiteralPath $app.Path).VersionInfo.ProductVersion
} | ConvertTo-Json -Compress
