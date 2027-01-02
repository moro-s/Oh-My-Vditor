#requires -Version 7
$ErrorActionPreference='Stop'
$compiler=Join-Path $env:LOCALAPPDATA 'tauri/NSIS-3.13/makensis.exe'
$plugin=Join-Path $env:LOCALAPPDATA 'tauri/NSIS-plugins/nsis_tauri_utils-0.6.1/Plugins/x86-unicode/nsis_tauri_utils.dll'
if ((Get-FileHash $compiler).Hash -ne '4EC390D0F96F9728507FBC2F4E91311DD90BFC6C8DDFE2159357B3651AE151C0' -or
    (Get-FileHash $plugin).Hash -ne 'FC918620B9B0CF5166BF2D341E961C60A10B27161F668225E6BFF41E5371A8B9') {throw 'Unexpected NSIS compiler or Tauri plugin'}
$dir=New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("omv-rc02-"+[guid]::NewGuid()))
$env:OMV_PROBE_EXE=Join-Path $dir 'preflight.exe'
$dest=New-Item -ItemType Directory -Path (Join-Path $dir '模拟 目录')
$file=Join-Path $dest 'fixture.exe'
[IO.File]::WriteAllText($file,'unchanged')
function Test-Preflight([int]$Expected,[string]$Version='150.0.0.0',[long]$Space=4294967296,[string]$Target=$dest.FullName) {
    $env:OMV_PROBE_DEST=$Target
    $env:OMV_PROBE_RUNTIME=$Version
    $env:OMV_PROBE_SPACE=$Space
    $process=Start-Process -FilePath $env:OMV_PROBE_EXE -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne $Expected) {throw "Expected $Expected, got $($process.ExitCode)"}
    Write-Output "Preflight expected exit $Expected verified"
}
try {
    & $compiler /V2 "$PSScriptRoot/preflight.nsi"
    if ($LASTEXITCODE) {throw 'NSIS preflight compilation failed'}
    $min=[int](Get-Content "$PSScriptRoot/../../src-tauri/webview-min.txt")
    Test-Preflight 21 ''
    Test-Preflight 21 "$($min-1).999.0.0"
    Test-Preflight 0 "$min.0.0.0" 67108864
    Test-Preflight 22 -Space 67108863
    Test-Preflight 23 -Target $file
    $lock=[IO.File]::Open($file,'Open','Read','None')
    try {Test-Preflight 24} finally {$lock.Dispose()}
    Test-Preflight 0
    if ([IO.File]::ReadAllText($file) -ne 'unchanged' -or @(Get-ChildItem -LiteralPath $dest -Force).Count -ne 1) {throw 'Preflight modified fixture'}
} finally {
    if ($dir.Parent.FullName -ne [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -or $dir.Name -notmatch '^omv-rc02-[a-f0-9-]{36}$') {throw 'Cleanup scope'}
    Remove-Item -LiteralPath $dir.FullName -Recurse -Force
}
