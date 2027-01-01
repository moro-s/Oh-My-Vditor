import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";

export function denyCreation(ctx){
  // Apply a non-inheritable DACL only to the fresh PA itself. icacls also
  // changes the NTFS revision of child files, which tests a different guard.
  const dir=ctx.dir("PA");
  const acl=original=>execFileSync("powershell.exe",["-NoProfile","-Command",`
    $ErrorActionPreference='Stop'
    Add-Type -Name PrivateDirectory -Namespace Test -MemberDefinition '[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetFileSecurity(string path, uint flags, byte[] descriptor);'
    $dir=$env:OMV_PRIVATE_DIR
    $acl=[System.IO.Directory]::GetAccessControl($dir)
    if ($env:OMV_ORIGINAL_DACL) {
      $bytes=[Convert]::FromBase64String($env:OMV_ORIGINAL_DACL)
    } else {
      [Convert]::ToBase64String($acl.GetSecurityDescriptorBinaryForm())
      $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'CreateFiles','Deny'))
      $bytes=$acl.GetSecurityDescriptorBinaryForm()
    }
    if(-not [Test.PrivateDirectory]::SetFileSecurity($dir,4,$bytes)){throw 'DACL'}
  `],{env:{...process.env,OMV_PRIVATE_DIR:dir,OMV_ORIGINAL_DACL:original},encoding:"utf8",windowsHide:true}).trim();
  const saved=acl("");
  assert.match(saved,/^[A-Za-z0-9+/]+=*$/);
  return ()=>acl(saved);
}
