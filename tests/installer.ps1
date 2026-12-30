#requires -Version 7
param(
    [Parameter(Mandatory)][string]$PreviousInstaller,
    [Parameter(Mandatory)][string]$CandidateInstaller,
    [Parameter(Mandatory)][string]$CandidateExe,
    [Parameter(Mandatory)][switch]$CleanDisposableVM
)
$ErrorActionPreference = 'Stop'
if (-not $CleanDisposableVM -or -not $IsWindows -or -not [Environment]::Is64BitOperatingSystem) {
    throw "Use a clean Windows x64 test VM"
}
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true') {
    throw 'Use the dedicated GitHub-hosted Windows workflow'
}
$installDir = Join-Path $env:LOCALAPPDATA 'Oh-My-Vditor'
$app = Join-Path $installDir 'oh-my-vditor.exe'
$data = Join-Path $env:LOCALAPPDATA 'dev.moros.oh-my-vditor'
$recovery = Join-Path $data 'recovery-v1'
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Oh-My-Vditor'
if ((Test-Path -LiteralPath $installDir) -or (Test-Path -LiteralPath $data) -or (Test-Path -LiteralPath $registry) -or
    (Get-Process -Name 'oh-my-vditor' -ErrorAction SilentlyContinue)) {
    throw 'Existing installation or app data detected. Use a new VM.'
}
if ((Get-FileHash -LiteralPath $PreviousInstaller).Hash -eq (Get-FileHash -LiteralPath $CandidateInstaller).Hash) {
    throw 'Two distinct test installers are required'
}
$root = Join-Path $env:TEMP ('omv-install-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $root | Out-Null
$env:OMV_CLEAN_VM = '1'
$env:OMV_TEST_PROFILE = $null
$env:WEBVIEW2_USER_DATA_FOLDER = $null
function Invoke-InstallerTestStep([string]$File, [string[]]$Options) {
    $job = Start-Process -FilePath (Resolve-Path -LiteralPath $File).Path -ArgumentList $Options -WindowStyle Hidden -Wait -PassThru
    if ($job.ExitCode -ne 0) {throw "Installer failed with exit code $($job.ExitCode)"}
}
function Invoke-InstalledCheck([string]$Phase){
    node (Join-Path $PSScriptRoot 'installed.mjs') $Phase $root $app $recovery
    if ($LASTEXITCODE -ne 0) {throw "Failed editor check $Phase"}
}
Get-FileHash -LiteralPath $PreviousInstaller,$CandidateInstaller,$CandidateExe | Format-List
Invoke-InstallerTestStep $PreviousInstaller @('/S','/NS')
if (-not (Test-Path -LiteralPath $app)) {throw 'Base installation missing'}
$previousExe = Join-Path (Split-Path -Parent $PreviousInstaller) 'previous-app.exe'
node (Join-Path $PSScriptRoot 'verify-installer.mjs') $previousExe $app
if ($LASTEXITCODE) {throw 'Wrong executable in previous package'}
$firstVersion = (Get-ItemProperty -LiteralPath $registry).DisplayVersion
$runtimes = foreach ($base in @(${env:ProgramFiles(x86)},$env:LOCALAPPDATA,$env:ProgramFiles)) {
    Get-ChildItem "$base/Microsoft/EdgeWebView/Application/*/msedgewebview2.exe" -ErrorAction SilentlyContinue |
        ForEach-Object {Write-Host "WebView2 runtime $($_.VersionInfo.FileVersion)"; $_.FullName}
}
if (-not $runtimes) {throw 'Missing WebView2'}
function Test-InstalledEditor([string]$Phase) {
    # Only add temporary outbound denies to the disposable hosted runner.
    # Leave the runner and installer network independent of the editor.
    $rules = @()
    try {
        if (Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object Enabled -ne 'True') {
            throw 'Cannot verify network isolation with an inactive firewall profile'
        }
        foreach ($program in (@($app) + @($runtimes))) {
            $id = 'omv-test-' + [guid]::NewGuid()
            New-NetFirewallRule -Name $id -DisplayName $id -Direction Outbound -Action Block -Program $program -Profile Any | Out-Null
            $rules += $id
            $active = Get-NetFirewallRule -Name $id -PolicyStore ActiveStore
            if ($active.Enabled -ne 'True' -or $active.Action -ne 'Block') {throw 'Offline block not active'}
        }
        Write-Output "W05 outbound blocks active for editor and WebView2 ($Phase)"
        Invoke-InstalledCheck $Phase
    } finally {
        foreach ($id in $rules) {Remove-NetFirewallRule -Name $id}
    }
}
Test-InstalledEditor 'seed'
$notes = Join-Path $root '测试文件'
$backup = Join-Path $root 'backup'
Copy-Item -LiteralPath $notes -Destination $backup -Recurse
Copy-Item -LiteralPath $recovery -Destination (Join-Path $root 'recovery-backup') -Recurse
$before = (Get-FileHash -LiteralPath (Join-Path $notes '验收.md')).Hash
Invoke-InstallerTestStep $CandidateInstaller @('/S','/NS','/UPDATE')
$installedVersion = (Get-ItemProperty -LiteralPath $registry).DisplayVersion
if ($firstVersion -eq $installedVersion) {throw 'Upgrade did not change registered version'}
node (Join-Path $PSScriptRoot 'verify-installer.mjs') $CandidateExe $app
if ($LASTEXITCODE) {throw 'Wrong executable after upgrade'}
Write-Output "Upgrade $firstVersion -> $installedVersion"
Test-InstalledEditor 'upgrade'
Invoke-InstallerTestStep (Join-Path $installDir 'uninstall.exe') @('/S')
for ($i=0; $i -lt 60 -and (Test-Path -LiteralPath $app); $i++) {Start-Sleep -Seconds 1}
if ((Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $registry)) {throw 'Incomplete uninstall'}
if ((Get-FileHash -LiteralPath (Join-Path $notes '验收.md')).Hash -ne $before) {throw 'Uninstall modified user document'}
if (-not (Get-ChildItem -LiteralPath $recovery -Filter 'draft-*.json')) {throw 'Uninstall removed recovery draft'}
$restored = Join-Path $root '恢复副本'
Copy-Item -LiteralPath $backup -Destination $restored -Recurse
if ((Get-FileHash -LiteralPath (Join-Path $restored '验收.md')).Hash -ne $before) {throw 'Backup mismatch'}
Copy-Item -LiteralPath (Join-Path $root 'recovery-backup') -Destination (Join-Path $root '恢复草稿') -Recurse
Invoke-InstalledCheck 'restore'
Write-Output "W05 installation, offline startup, upgrade, uninstall and restore OK ($before)"
