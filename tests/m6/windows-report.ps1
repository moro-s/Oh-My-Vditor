# Run after opening the installed test program. Does not install, edit settings or inspect notes.
$ErrorActionPreference='Stop'
$os=Get-CimInstance Win32_OperatingSystem
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$admin=([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$app=@(Get-Process -Name 'oh-my-vditor')
if($app.Count -ne 1){throw 'Open only the installed test program.'}
$exe=$app[0].Path
$runtime=Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app[0].Id) AND Name='msedgewebview2.exe'" | Select-Object -First 1
if(!$runtime.ExecutablePath){throw 'Wait for the editor and try again.'}
$drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($exe))
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Oh-My-Vditor'
$installed=Get-ItemProperty -LiteralPath $key
$links=@()
$shell=New-Object -ComObject WScript.Shell
foreach($folder in 'DesktopDirectory','Programs'){
    $dir=[Environment]::GetFolderPath($folder)
    $links+=@(Get-ChildItem -LiteralPath $dir -Filter 'Oh-My-Vditor.lnk' -Recurse -ErrorAction SilentlyContinue |
        Where-Object {$shell.CreateShortcut($_.FullName).TargetPath -eq $exe} | ForEach-Object {$folder})
}
$sha=(Get-FileHash -LiteralPath $exe).Hash
$payload=(Get-Content "$PSScriptRoot/payload.sha256" -Raw).Trim()
if ($sha -ne $payload -or $installed.UninstallString -notlike "*$(Split-Path $exe)*") {throw 'Unexpected installed program or uninstall record.'}
$report=[ordered]@{
  platform=$os.Caption; build=$os.Version; x64=[Environment]::Is64BitOperatingSystem
  elevated=$admin; adminGroup=([bool]((whoami.exe /groups /fo csv) -match 'S-1-5-32-544'))
  volume=$drive.DriveFormat; drive=$drive.DriveType.ToString()
  webview=(Get-Item -LiteralPath $runtime.ExecutablePath).VersionInfo.FileVersion
  version=$installed.DisplayVersion; product=(Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
  installedHash=$sha; shortcuts=$links; defaultPath=($exe -eq "$env:LOCALAPPDATA\Oh-My-Vditor\oh-my-vditor.exe")
  unicodeSpace=($exe -match '[^\x00-\x7F]' -and $exe.Contains(' '))
  powershell=$PSVersionTable.PSVersion.ToString()
}
$out=Join-Path $PSScriptRoot ("report-"+[guid]::NewGuid().ToString("N")+".json")
$report | ConvertTo-Json | Tee-Object -FilePath $out
