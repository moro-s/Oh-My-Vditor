# Only this helper runs elevated. Never accepts a device, path, drive or command.
param([Parameter(Mandatory)][guid]$Run)
$ErrorActionPreference='Stop'
$base=Join-Path ([IO.Path]::GetTempPath()) "je09-$Run"
if (!(Test-Path -LiteralPath $base -PathType Container) -or
    ((Get-Item -LiteralPath $base).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'fixture unavailable'}
function Publish-Stage([string]$Stage,[string]$Value='ok') {
  $file=[IO.File]::Open((Join-Path $base $Stage),'CreateNew','Write','None')
  try {$file.Write([Text.Encoding]::ASCII.GetBytes($Value))}finally{$file.Dispose()}
}
function Wait-Stage([string]$Stage) {
  $end=(Get-Date).AddSeconds(120)
  while (!(Test-Path -LiteralPath (Join-Path $base $Stage) -PathType Leaf)) {
    if((Get-Date) -gt $end -or (Test-Path -LiteralPath (Join-Path $base 'stop'))){throw 'Stopped'}
    Start-Sleep -Milliseconds 150
  }
}
$phase='create'
$work=Join-Path $env:ProgramData ("omv-fixture-"+[guid]::NewGuid())
$path=Join-Path $work 'small.vhdx'
$created=$false
function Get-TestDisk {
  $v=Get-VHD -Path $path
  if(!$v.Attached -or $v.Path -ne $path -or $v.Size -ne 96MB -or $null -eq $v.DiskNumber){throw 'Unexpected VHD'}
  $disk=Get-Disk -Number $v.DiskNumber
  if($disk.IsBoot -or $disk.IsSystem -or $disk.Size -ne 96MB -or $disk.CimInstanceProperties['BusType'].Value -ne 15){throw 'Not the test VHD'}
  return $disk
}
try {
  New-Item -Path $work -ItemType Directory | Out-Null
  New-VHD -Path $path -SizeBytes 96MB -Dynamic | Out-Null
  $created=$true
  $phase='mount'
  Mount-VHD -Path $path -NoDriveLetter
  $d=Get-TestDisk
  if($d.PartitionStyle -ne 'RAW'){throw 'New disk expected'}
  $phase='initialize'
  Initialize-Disk -InputObject $d -PartitionStyle MBR
  $d=Get-TestDisk
  $part=New-Partition -DiskNumber $d.Number -UseMaximumSize -AssignDriveLetter
  $phase='format'
  $d=Get-TestDisk
  if($d.Number -ne $part.DiskNumber -or $part.IsBoot -or $part.IsSystem){throw 'Unexpected partition'}
  Format-Volume -Partition $part -FileSystem NTFS -NewFileSystemLabel 'OMV-JE09' -Confirm:$false | Out-Null
  for($i=0;$i -lt 3;$i++){
    $phase="verify-$i"
    $d=Get-TestDisk
    $p=Get-Partition -DiskNumber $d.Number -PartitionNumber $part.PartitionNumber
    if($p.DriveLetter -notmatch '^[A-Z]$'){
      Add-PartitionAccessPath -InputObject $p -AssignDriveLetter
      $p=Get-Partition -DiskNumber $d.Number -PartitionNumber $part.PartitionNumber
    }
    $v=Get-Volume -Partition $p
    if($v.FileSystemLabel -ne 'OMV-JE09' -or $v.Size -gt 96MB -or $v.DriveLetter -notmatch '^[A-Z]$'){throw 'Unexpected volume'}
    if($i -eq 0){
      $dir=New-Item -Path ("{0}:\je09-{1}" -f $v.DriveLetter,$Run) -ItemType Directory
      [IO.File]::WriteAllText((Join-Path $dir.FullName 'nonce'),$Run.ToString())
    }
    Publish-Stage "ready-$i" "$($v.DriveLetter)"
    if($i -eq 2){break}
    $phase="cut-$i"
    Wait-Stage "cut-$i"
    Dismount-VHD -Path $path
    Publish-Stage "detached-$i"
    Wait-Stage "retry-$i"
    $phase="remount-$i"
    Mount-VHD -Path $path
  }
  $phase='finish'
  Wait-Stage 'done'
} catch {
  Publish-Stage 'error' "$phase line $($_.InvocationInfo.ScriptLineNumber) $($_.Exception.GetType().Name) $($_.FullyQualifiedErrorId.Split(',')[0])"
} finally {
  if($created){
    if((Get-VHD -Path $path).Attached){Dismount-VHD -Path $path}
    if(!(Get-VHD -Path $path).Attached -and (Get-Item -LiteralPath $path).FullName -eq $path){
      Remove-Item -LiteralPath $path
      Remove-Item -LiteralPath $work
    }
  }
  Publish-Stage 'finished'
}
