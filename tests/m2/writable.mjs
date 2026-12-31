import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, cp } from "node:fs/promises";
import { join, resolve, toNamespacedPath } from "node:path";
import { identity } from "../session.mjs";
import { manifest } from "./fixtures.mjs";

// Only 报告.md may change text. Structural changes must preserve every
// byte in the subtree, including empty folders and non-Markdown members.
export const original="\uFEFF# 原标题\r\n\r\n第一行\r\n";
export const edited=original.replace("第一行","第二行");
export async function writable(){
  await mkdir(".m0-test",{recursive:true});
  const home=await mkdtemp(resolve(".m0-test/write-"));
  const a=join(home,"甲"), b=join(home,"乙");
  for(const dir of [a,b]){
    for(const sub of ["项目/嵌套/空","归档","备选"])await mkdir(join(dir,sub),{recursive:true});
    await writeFile(join(dir,"项目/嵌套/报告.md"),original);
    await writeFile(join(dir,"项目/嵌套/附件.bin"),Buffer.from([0,255,1]));
    await writeFile(join(dir,"备选/报告.md"),"同名副本");
    await writeFile(join(dir,"共享.png"),Buffer.from([1,2,3]));
  }
  await writeFile(join(home,"哨兵.md"),"不变");
  await cp(a,join(home,"备份"),{recursive:true});
  assert.deepEqual(manifest(a),manifest(join(home,"备份")));
  const baseline=manifest(b);
  async function prepare(dir){
    await mkdir(dir,{recursive:true});
    const entries=[];
    for(const [name,path] of [["甲",a],["乙",b]]) entries.push({name,key:name,path:toNamespacedPath(path),identity:await identity(path),tabs:[]});
    await writeFile(join(dir,"workspaces.json"),JSON.stringify({entries,last:null}));
  }
  async function verify(){
    assert.deepEqual(manifest(b),baseline);
    assert.equal(await readFile(join(home,"哨兵.md"),"utf8"),"不变");
    assert.deepEqual(await readFile(join(a,"共享.png")),Buffer.from([1,2,3]));
  }
  return {home,a,b,prepare,verify};
}

export async function deny(dir,right,task) {
  const access=method=>execFileSync("powershell.exe",["-NoProfile","-Command",
    "$ErrorActionPreference='Stop';$p=$env:OMV_FOLDER;$a=[IO.Directory]::GetAccessControl($p);"+
    "$r=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,$env:OMV_RIGHT,'Deny');"+
    "$a."+method+"($r);[IO.Directory]::SetAccessControl($p,$a)"
  ],{env:{...process.env,OMV_FOLDER:dir,OMV_RIGHT:right},windowsHide:true});
  access("AddAccessRule");
  try{await task();}finally{access("RemoveAccessRuleSpecific");}
}
