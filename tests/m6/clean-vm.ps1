#requires -Version 7.4
param([Parameter(Mandatory)][ValidateSet('internal','baseline')][string]$Source,
      [Parameter(Mandatory)][switch]$CleanDisposableVM)
$ErrorActionPreference='Stop'
if(!$CleanDisposableVM -or !$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
   $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -ne 'moro-s/Oh-My-Vditor' -or
   $env:GITHUB_REF -ne 'refs/heads/feature/m6-windows-rc' -or $env:RUNNER_ARCH -ne 'X64' -or $env:OMV_TEST_PROFILE){
    throw 'Requires dedicated disposable GitHub Windows x64 VM'
}
$kit=Join-Path $env:RUNNER_TEMP 'kit'
$root=New-Item -ItemType Directory -Path "$env:RUNNER_TEMP/rc02"
$evidence=New-Item -ItemType Directory -Path 'evidence'
$setup=Join-Path $kit 'setup.exe'
$install=Join-Path $env:LOCALAPPDATA 'Oh-My-Vditor'
$app=Join-Path $install 'oh-my-vditor.exe'
$uninstall=Join-Path $install 'uninstall.exe'
$data=Join-Path $env:LOCALAPPDATA 'dev.moros.oh-my-vditor'
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Oh-My-Vditor'
$links=@('Programs','DesktopDirectory') | ForEach-Object {Join-Path ([Environment]::GetFolderPath($_)) 'Oh-My-Vditor.lnk'}
foreach($path in @($install,$data,$key)+$links){if(Test-Path -LiteralPath $path){throw 'Not a clean VM'}}
$report=[ordered]@{run=$env:GITHUB_RUN_ID;source=$Source;checks=@()}
function Add-Check([string]$Name){
    $report.checks+=$Name
    $report | ConvertTo-Json | Set-Content "$evidence/checks.json"
    Write-Host "PASS $Name"
}
function Get-Runtimes {
    foreach($base in @(${env:ProgramFiles(x86)},$env:LOCALAPPDATA,$env:ProgramFiles)){
        Get-ChildItem "$base/Microsoft/EdgeWebView/Application/*/msedgewebview2.exe" -ErrorAction SilentlyContinue |
            Where-Object {$_.VersionInfo.FileMajorPart -ge 120} | ForEach-Object {$_.FullName}
    }
}
function Invoke-Setup([string]$File,[int]$Code){
    $job=Start-Process -FilePath $File -ArgumentList '/S' -PassThru -Wait -WindowStyle Hidden
    if($job.ExitCode -ne $Code){throw "Expected $Code, received $($job.ExitCode)"}
}
$rules=[Collections.Generic.List[string]]::new()
function Block-TestProgram([string]$Program){
    $id='omv-rc02-'+[guid]::NewGuid()
    New-NetFirewallRule -Name $id -DisplayName $id -Direction Outbound -Action Block -Program $Program -Profile Any | Out-Null
    $rules.Add($id)
    $active=Get-NetFirewallRule -Name $id -PolicyStore ActiveStore
    if($active.Enabled -ne 'True' -or $active.Action -ne 'Block'){throw 'Inactive rule'}
}
function Test-Install {
    Invoke-Setup $setup 0
    $entry=Get-ItemProperty -LiteralPath $key
    if($entry.DisplayVersion -ne '0.0.1-test.1' -or $entry.UninstallString.Trim('"') -ne $uninstall -or
        $entry.InstallLocation.Trim('"') -ne $install -or !(Test-Path $uninstall)){throw 'Invalid registration'}
    if((Get-FileHash -LiteralPath $app).Hash -ne (Get-Content "$kit/payload.sha256" -Raw).Trim()){throw 'Wrong installed payload'}
    $shell=New-Object -ComObject WScript.Shell
    foreach($path in $links){
        if(!(Test-Path -LiteralPath $path) -or $shell.CreateShortcut($path).TargetPath -ne $app){throw 'Invalid shortcut'}
    }
    $report.version=$entry.DisplayVersion
    Add-Check 'current-user install, hash, record and two shortcuts'
}
function Test-Uninstall {
    Invoke-Setup $uninstall 0
    $paths=@($key,$app,$uninstall)+$links
    for($i=0;$i -lt 80;$i++){
        if(!($paths | Where-Object {Test-Path -LiteralPath $_})){Add-Check 'uninstall removes program, links and record';return}
        Start-Sleep -Milliseconds 250
    }
    throw 'Uninstall incomplete'
}
function Test-Editor([string]$Phase){
    $env:OMV_CLEAN_VM='1'
    $env:M0_TEST_EXE=$app
    node tests/m6/installed.mjs $Phase $kit $root.FullName
    if($LASTEXITCODE){throw "Editor failed $Phase"}
    Copy-Item "$root/$Phase.json" -Destination $evidence
    Add-Check "F, catalog, runtime, files and sentinel $Phase"
}
Add-Check 'clean paths'
try {
    if(Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object Enabled -ne 'True'){throw 'Inactive firewall'}
    if($Source -eq 'internal'){
        Block-TestProgram $setup
        Block-TestProgram $app
        Block-TestProgram $uninstall
    }
    $runtimes=@(Get-Runtimes)
    $report.preinstalled=($runtimes.Count -gt 0)
    if(!$runtimes){
        if($Source -eq 'internal'){
            Invoke-Setup $setup 21
            foreach($path in @($app,$key,$data)+$links){if(Test-Path -LiteralPath $path){throw 'Partial install'}}
            Add-Check 'runtime unavailable, correctly blocked'
        }
        $runtime=Join-Path $root 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
        Invoke-WebRequest 'https://go.microsoft.com/fwlink/?linkid=2124701' -OutFile $runtime
        $signature=Get-AuthenticodeSignature $runtime
        if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,'){throw 'Unknown installer signer'}
        $report.evergreenSha256=(Get-FileHash $runtime).Hash
        $job=Start-Process -FilePath $runtime -ArgumentList '/silent','/install' -PassThru -Wait -WindowStyle Hidden
        $runtimes=@(Get-Runtimes)
        if($job.ExitCode -or !$runtimes){throw 'Standalone runtime not ready'}
        Add-Check 'separate Evergreen x64 installation'
    }
    foreach($path in $runtimes){Block-TestProgram $path}
    if($Source -eq 'baseline'){
        $files=@(Get-ChildItem $kit -Recurse -File -Filter 'oh-my-vditor.exe')
        if($files.Count -ne 1){throw 'Expected one baseline binary'}
        $env:M0_TEST_EXE=$files[0].FullName
        Block-TestProgram $env:M0_TEST_EXE
        $baseline=Get-Content tests/m6/baseline.json -Raw | ConvertFrom-Json
        if((Get-FileHash $env:M0_TEST_EXE).Hash -ne $baseline.exe){throw 'Wrong baseline'}
        $env:OMV_TEST_PROFILE=[guid]::NewGuid().ToString()
        $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $root 'WebView'
        $proc=Start-Process -FilePath $env:M0_TEST_EXE -WindowStyle Hidden -PassThru
        try {
            for($n=0;$n -lt 90;$n++){
                if($proc.HasExited){throw 'Baseline exited'}
                if(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($proc.Id) AND Name='msedgewebview2.exe'"){break}
                Start-Sleep -Seconds 1
            }
            $info= & "$PSScriptRoot/environment.ps1" -ProcessId $proc.Id | ConvertFrom-Json
            if($info.sha256 -ne $baseline.exe -or $info.exeVersion -ne '0.0.0' -or
               $info.path -ne $env:M0_TEST_EXE -or !$info.webview){throw 'Baseline environment mismatch'}
            $info | Select-Object -ExcludeProperty path | ConvertTo-Json | Set-Content "$evidence/environment.json"
        } finally {
            if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
        }
        Add-Check 'RC01.2 server'
        return
    }
    Add-Check 'outbound denies active for setup, uninstall, app and runtime'
    # Run 53322198977 already exercised this exact payload's exclusive-lock path.
    if((Get-Content "$kit/payload.sha256" -Raw).Trim() -ne '97b2e6baa633da5c03b96c7f020d0e5c2d440cd243eb74397d219cc5415d64c8'){
        New-Item -ItemType Directory -Path $install -Force | Out-Null
        [IO.File]::WriteAllText($app,'test lock')
        $lock=[IO.File]::Open($app,'Open','Read','None')
        try {Invoke-Setup $setup 24} finally {$lock.Dispose()}
        if((Test-Path $key) -or [IO.File]::ReadAllText($app) -ne 'test lock'){throw 'Lock not preserved'}
        Remove-Item -LiteralPath $app
        Add-Check 'exclusive lock, no false registration'
    }
    Test-Install
    Test-Editor 'first'
    $recovery=Join-Path $data 'recovery-v1'
    if(!(Test-Path "$recovery/workspaces.json")){throw 'Expected real application profile'}
    $markers=@("$recovery/dav-v1-rc02.json","$root/交换副本.md","$root/加密映射.json")
    foreach($marker in $markers){[IO.File]::WriteAllText($marker,'{"fixture":"rc02"}')}
    $before=Get-FileHash -LiteralPath ($markers+@("$recovery/workspaces.json","$recovery/catalog.json"))
    Test-Uninstall
    Test-Install
    foreach($item in $before){if((Get-FileHash -LiteralPath $item.Path).Hash -ne $item.Hash){throw 'Lost user data'}}
    Add-Check 'workspace registry and synthetic data preserved'
    Test-Editor 'reinstall'
    Test-Uninstall
} finally {
    foreach($id in $rules){Remove-NetFirewallRule -Name $id}
}
