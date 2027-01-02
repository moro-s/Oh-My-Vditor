#requires -Version 7
$ErrorActionPreference = 'Stop'
$tools = Join-Path $env:LOCALAPPDATA 'tauri'
$compiler = Join-Path $tools 'NSIS-3.13\makensis.exe'
$env:RC_PLUGINS = Join-Path $tools 'NSIS-plugins\nsis_tauri_utils-0.6.1\Plugins\x86-unicode'
$env:RC_ID = [guid]::NewGuid().ToString('N')
$root = "HKCU:\Software\OhMyVditor-RC01\$env:RC_ID"
$key = "$root\Uninstall\Oh-My-Vditor"
if (Test-Path -LiteralPath $root) {throw 'RC01 registry collision'}
$matrix = Get-Content -Raw "$PSScriptRoot/baseline.json" | ConvertFrom-Json
$versions = $matrix.versions
$results = @()
try {
    New-Item -Path $key -Force | Out-Null
    for ($i=0; $i -lt $versions.Count; $i++) {
        $env:RC_VERSION = $versions[$i].display
        $env:RC_NUMERIC = $versions[$i].windows
        $env:RC_OUTPUT = Join-Path $env:RC_WORK "probe-$i.exe"
        & $compiler /V1 "$PSScriptRoot\version-probe.nsi"
        if ($LASTEXITCODE) {throw 'NSIS compile failed'}
        $info = (Get-Item -LiteralPath $env:RC_OUTPUT).VersionInfo
        $numeric = $info.FileMajorPart,$info.FileMinorPart,$info.FileBuildPart,$info.FilePrivatePart -join '.'
        if ($info.ProductVersion -ne $env:RC_VERSION -or $info.FileVersion -ne $env:RC_VERSION -or
            $numeric -ne $env:RC_NUMERIC -or $info.ProductName -ne 'Oh-My-Vditor') {throw 'PE version mismatch'}
        for ($j=0; $j -lt $versions.Count; $j++) {
            $old = $versions[$j].display
            Set-ItemProperty -LiteralPath $key -Name DisplayVersion -Value $old
            Set-ItemProperty -LiteralPath $key -Name Payload -Value 'original'
            Set-ItemProperty -LiteralPath $key -Name Compare -Value 'unset'
            $proc = Start-Process -FilePath $env:RC_OUTPUT -Wait -PassThru -WindowStyle Hidden
            $row = Get-ItemProperty -LiteralPath $key
            $expect = [math]::Sign($i-$j)
            $version = if ($expect -gt 0) {$env:RC_VERSION} else {$old}
            $payload = if ($expect -gt 0) {'upgraded'} else {'original'}
            if ($proc.ExitCode -ne 0 -or $row.Compare -ne "$expect" -or
                $row.DisplayVersion -ne $version -or $row.Payload -ne $payload) {
                throw "RC01 comparison $old to $env:RC_VERSION failed, got $($row.Compare)"
            }
            $results += "$old -> $env:RC_VERSION = $expect"
        }
    }
} finally {
    if (Test-Path -LiteralPath $root) {Remove-Item -LiteralPath $root -Recurse -Force}
}
@{matrix=$results;compiler=(Get-FileHash $compiler).Hash;plugin=(Get-FileHash "$env:RC_PLUGINS\nsis_tauri_utils.dll").Hash} | ConvertTo-Json
