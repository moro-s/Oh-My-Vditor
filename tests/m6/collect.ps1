#requires -Version 7
$ErrorActionPreference='Stop'
$dir=New-Item -ItemType Directory -Path 'artifact'
$exe=Join-Path $dir 'oh-my-vditor.exe'
$setup=Join-Path $dir 'setup.exe'
Copy-Item -LiteralPath 'src-tauri/target/release/oh-my-vditor.exe' -Destination $exe
$installers=@(Get-ChildItem 'src-tauri/target/release/bundle/nsis/*_0.0.1-test.1_x64-setup.exe')
if($installers.Count -ne 1){throw 'Installer not found'}
Copy-Item -LiteralPath $installers[0].FullName -Destination $setup
$tmp=Join-Path $env:RUNNER_TEMP ("payload-"+[guid]::NewGuid())
& 7z.exe x -y "-o$tmp" $setup 'oh-my-vditor.exe'
if($LASTEXITCODE){throw 'Cannot extract NSIS payload'}
$payload=Join-Path $tmp 'oh-my-vditor.exe'
node tests/verify-installer.mjs $exe $payload
if($LASTEXITCODE){throw 'Payload differs'}
function Get-PackageEvidence($Path,$Role){
    $bytes=[IO.File]::ReadAllBytes($Path)
    $machine=[BitConverter]::ToUInt16($bytes,([BitConverter]::ToInt32($bytes,60)+4))
    $file=Get-Item -LiteralPath $Path
    if($Role -ne 'nsis' -and $machine -ne 0x8664){throw 'Not x64'}
    [ordered]@{role=$Role;bytes=$bytes.Length;sha256=(Get-FileHash $Path).Hash;machine=$machine
        version=$file.VersionInfo.ProductVersion;signature=(Get-AuthenticodeSignature $Path).Status.ToString()}
}
$report=[ordered]@{run=$env:GITHUB_RUN_ID;commit=$env:GITHUB_SHA;files=@(
    Get-PackageEvidence $exe 'portable'
    Get-PackageEvidence $setup 'nsis'
    Get-PackageEvidence $payload 'payload'
)}
$report | ConvertTo-Json -Depth 5 | Tee-Object artifact/SOURCE.json
$report.files[2].sha256 | Set-Content artifact/payload.sha256 -Encoding ascii
Copy-Item LICENSE,docs/M6.1-Windows.md,tests/m6/windows-report.ps1 -Destination $dir
node --input-type=module -e "import {createSamples} from './tests/m6/fixtures.mjs';createSamples('artifact',{onlyF:true})"
if($LASTEXITCODE){throw 'Fixture failed'}
$sums=Get-ChildItem $dir -File -Recurse | Sort-Object FullName | ForEach-Object {
    "$( (Get-FileHash $_.FullName).Hash )  $([IO.Path]::GetRelativePath($dir.FullName,$_.FullName))"
}
$sums | Set-Content artifact/SHA256SUMS.txt -Encoding utf8BOM
