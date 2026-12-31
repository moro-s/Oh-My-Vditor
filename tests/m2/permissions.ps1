# Run separately on NTFS as the interactive user. Never accept a path argument.
$ErrorActionPreference = "Stop"
$base = (New-Item -ItemType Directory -Force -Path ".m0-test").FullName
$root = Join-Path $base ("m2-access-" + [guid]::NewGuid())
$folder = (New-Item -ItemType Directory -Path (Join-Path $root "restricted")).FullName
$file = Join-Path $folder "probe.md"
[IO.File]::WriteAllText($file, "unchanged")
$before = Get-FileHash -LiteralPath $file
$original = Get-Acl -LiteralPath $folder
$acl = Get-Acl -LiteralPath $folder
$who = [Security.Principal.WindowsIdentity]::GetCurrent().User
$rule = [Security.AccessControl.FileSystemAccessRule]::new($who, "ListDirectory", "Deny")
$acl.AddAccessRule($rule)
try {
    Set-Acl -LiteralPath $folder -AclObject $acl
    try {
        [void][IO.Directory]::GetFiles($folder)
        throw "Enumeration should have failed"
    } catch [UnauthorizedAccessException] {
        Write-Output "Directory listing denied"
    }
} finally {
    Set-Acl -LiteralPath $folder -AclObject $original
}
if ([IO.Directory]::GetFiles($folder).Length -ne 1 -or
    (Get-FileHash -LiteralPath $file).Hash -ne $before.Hash) { throw "Unexpected change" }
Write-Output "Permissions restored, file unchanged: $root"
