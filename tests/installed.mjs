// Installation half of W05. tests/upgrade.mjs separately drives the same
// pair of executables and checks the real checkpoint and recovery UI.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";
import { readFile, stat, writeFile, readdir } from "node:fs/promises";
import { prepareSession, identity } from "./session.mjs";

const [phase,root,app,dir]=process.argv.slice(2);
assert.ok(["seed","upgrade","restore"].includes(phase));
assert.equal(process.env.OMV_CLEAN_VM,"1","Only run inside a clean disposable Windows VM");
assert.ok(!process.env.OMV_TEST_PROFILE);
const target=join(root,"测试文件","验收.md");
const saved="# Windows 安装测试\r\n\r\n已保存";
const draft="升级前的未保存草稿";
const digest=text=>createHash("sha256").update(text).digest("base64");
const index=join(dir,"catalog.json");
const catalog=async()=>JSON.parse(await readFile(index,"utf8"));
const backup=join(root,"recovery-backup");

if(phase==="seed"){
  await prepareSession(dir,[{path:target,text:saved}]);
  const key=randomUUID();
  const document=(await catalog()).recent[0].key;
  const snapshot={key,document,name:"验收.md",time:Date.now(),review:false,
    text:draft,base:digest(saved),checksum:digest(draft)};
  await writeFile(join(dir,"draft-"+key+".json"),JSON.stringify([snapshot]),{flag:"wx"});
}

async function verify(){
  assert.equal(await readFile(target,"utf8"),saved);
  const {recent,tabs}=await catalog();
  assert.equal(recent.length,1);
  assert.deepEqual(recent[0].identity,await identity(target));
  assert.equal(tabs[0].key,recent[0].key);
  const files=(await readdir(dir)).filter(name=>name.startsWith("draft-"));
  assert.equal(files.length,1);
  const raw=await readFile(join(dir,files[0]));
  const [snapshot]=JSON.parse(raw);
  assert.equal(files[0],"draft-"+snapshot.key+".json");
  assert.equal(snapshot.document,recent[0].key);
  assert.equal(snapshot.text,draft);
  assert.equal(snapshot.base,digest(saved));
  assert.equal(snapshot.checksum,digest(draft));
  if(phase!=="seed") assert.deepEqual(raw,await readFile(join(backup,files[0])));
  return snapshot;
}

const snapshot=await verify();
if(phase==="restore"){
  assert.equal(await readFile(join(root,"恢复副本","验收.md"),"utf8"),saved);
  const restored=join(root,"恢复草稿");
  for(const name of await readdir(backup)){
    assert.deepEqual(await readFile(join(restored,name)),await readFile(join(backup,name)));
  }
  console.log("Restored UTF-8 Markdown and recovery backup verified",snapshot.base,snapshot.checksum);
}else{
  // The WebView calls recent_document on startup. Rust revalidates the
  // document identity, then atomically replaces the catalog when binding it.
  const before=await stat(index,{bigint:true});
  const child=spawn(app,[],{cwd:root,stdio:"inherit",env:{...process.env,
    WEBVIEW2_USER_DATA_FOLDER:join(root,"WebView2")}});
  console.log("Testing installed program",phase,child.pid);
  try {
    const until=Date.now()+90000;
    while((await stat(index,{bigint:true})).ino===before.ino){
      assert.equal(child.exitCode,null,"Installed app exited before binding the document");
      assert.ok(Date.now()<until,"Installed app did not reopen the document within 90s");
      await wait(250);
    }
    await wait(1500);
    assert.equal(child.exitCode,null);
    assert.ok((await readdir(dir)).includes("session.lock"));
    assert.deepEqual(await verify(),snapshot);
    console.log("Installed app offline",phase,"catalog refreshed, document and draft fixture intact",snapshot.base,snapshot.checksum);
  } finally {
    if(child.exitCode===null){child.kill();await once(child,"exit");}
  }
}
