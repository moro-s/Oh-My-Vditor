#requires -Version 7.4
param([Parameter(Mandatory)][ValidateSet('internal','baseline')][string]$Source,
      [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
$ref=Get-Content "$PSScriptRoot/$Source.json" -Raw | ConvertFrom-Json
$repo='repos/moro-s/Oh-My-Vditor/actions'
$run=gh api "$repo/runs/$($ref.run)" | ConvertFrom-Json
if($LASTEXITCODE -or $run.conclusion -ne 'success' -or $run.head_sha -ne $ref.commit -or
   $run.head_repository.full_name -ne 'moro-s/Oh-My-Vditor'){throw 'Unexpected source build'}
if($Source -eq 'internal' -and ($run.head_branch -ne 'feature/m6-windows-rc' -or
   $run.event -ne 'push' -or $run.path -ne '.github/workflows/m6-package.yml')){throw 'Unexpected workflow'}
$artifact=gh api "$repo/artifacts/$($ref.artifact)" | ConvertFrom-Json
if($LASTEXITCODE -or $artifact.workflow_run.id -ne $ref.run -or $artifact.expired -or
   $artifact.digest -ne "sha256:$($ref.zip)"){throw 'Missing or mismatched archive'}
$zip="$Destination.zip"
if((Test-Path -LiteralPath $Destination) -or (Test-Path -LiteralPath $zip)){throw 'Use a fresh directory'}
gh api "$repo/artifacts/$($ref.artifact)/zip" > $zip
if($LASTEXITCODE -or (Get-FileHash -LiteralPath $zip).Hash -ne $ref.zip){throw 'Archive digest mismatch'}
Expand-Archive -LiteralPath $zip -DestinationPath $Destination
if($Source -eq 'internal'){
    $info=Get-Content "$Destination/SOURCE.json" -Raw | ConvertFrom-Json
    if($info.commit -ne $ref.commit -or $info.run -ne $ref.run){throw 'Wrong manifest'}
    $entries=@(Get-Content "$Destination/SHA256SUMS.txt")
    $seen=@{}
    foreach($entry in $entries){
        $hash,$file=$entry -split '  ',2
        if(!$file -or $seen.ContainsKey($file) -or $file -match '(^[\\/]|:|(^|[\\/])\.\.([\\/]|$))' -or
            (Get-FileHash -LiteralPath (Join-Path $Destination $file)).Hash -ne $hash){throw 'File digest mismatch'}
        $seen[$file]=$true
    }
    if($seen.Count+1 -ne @(Get-ChildItem -LiteralPath $Destination -Recurse -File -Force).Count){throw 'Extra files'}
    if((Get-FileHash "$Destination/setup.exe").Hash -ne $info.files[1].sha256 -or
       (Get-FileHash "$Destination/oh-my-vditor.exe").Hash -ne $info.files[0].sha256 -or
       (Get-Content "$Destination/payload.sha256" -Raw).Trim() -ne $info.files[2].sha256){throw 'Incorrect payload manifest'}
    Write-Host "$($entries.Count) entries verified"
}
Write-Host "$Source verified $($ref.zip)"
