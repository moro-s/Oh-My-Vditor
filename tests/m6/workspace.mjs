import assert from "node:assert/strict";
import {join,resolve} from "node:path";
import {cpSync,renameSync,readFileSync,writeFileSync,existsSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {runDesktop} from "../desktop.mjs";
import {register,scan,change,byPath,invoke} from "../m2/stage24.mjs";
import {manifest,hash} from "../m2/fixtures.mjs";
import baseline from "./baseline.json" with {type:"json"};

const json=path=>JSON.parse(readFileSync(path,"utf8"));
export async function workspace(root,exe){
  const a=join(root,"F/甲/中文 库"), b=join(root,"F/乙/中文 库");
  const missing=join(root,"F/失效路径"),sentinel=join(root,"F/哨兵.txt");
  const original=manifest(b).digest;
  const staged=join(root,"recovery");
  let profile,environment,before,summary;
  const prepare=async dir=>{
    profile=dir;
    await register(dir,{a,b});
    const p=join(dir,"workspaces.json"),s=json(p);
    s.entries.push({...s.entries[1],key:"gone",path:missing,name:"失效路径"});
    writeFileSync(p,JSON.stringify(s));
  };
  async function verify(call,tree){
    const epoch=tree.epoch;
    const prefs=await call("organize",{epoch,request:{action:"list"}});
    const trash=await call("list_trash",{epoch});
    const io=(action,fields={})=>call("library_io",{epoch,request:{action,...fields}});
    const {catalog:recovery}=await io("recovery");
    const {key}=await call("open_node",{epoch,id:byPath(tree,"首页.md")});
    const history=await io("history",{key});
    assert.equal(trash.length,1);
    assert.equal(recovery.drafts.length,1);
    assert.equal(history.length,1);
    assert.equal(prefs.tags[0].name,"计划");
    assert.deepEqual(prefs.notes[byPath(tree,"首页.md")].tags,[prefs.tags[0].id]);
    const request=await call("begin_index",{epoch});
    const index=await call("sync_index",{epoch,request,force:false});
    assert.equal(index.reused,0);
    const hits=await call("search_library",{epoch,query:"可恢复正文"});
    assert.deepEqual(hits.map(h=>h.id),[byPath(tree,"首页.md")]);
    return {tags:prefs.tags.map(t=>t.name),trash:trash.length,history:history.map(r=>hash(r.text)),
      drafts:recovery.drafts.map(r=>hash(r.text)),indexed:index.total,hits:hits.length};
  }
  process.env.M0_TEST_EXE=exe;
  await runDesktop(async(p,ctx,pid)=>{
    environment=JSON.parse(execFileSync("pwsh",["-NoProfile","-File","tests/m6/environment.ps1","-ProcessId",String(pid)],{encoding:"utf8",windowsHide:true}));
    assert.equal(resolve(environment.path),exe);
    assert.equal(environment.sha256,baseline.exe);
    delete environment.path;
    const call=invoke(p);
    let tree=await scan(call,"a");
    tree=await change(call,"a",tree,"delete","待删除.md");
    const epoch=tree.epoch,node=byPath(tree,"首页.md");
    const {handle,key,text}=await call("open_node",{epoch,id:node});
    const io=request=>call("library_io",{epoch,request});
    const base=text+"可恢复正文\n";
    await io({action:"save_document",handle,node,text:base});
    await io({action:"checkpoint",key:randomUUID(),document:key,name:"首页.md",text:base+"未保存",base,review:false});
    const prefs=await call("organize",{epoch,request:{action:"tag",id:null,name:"计划",color:"#6688aa"}});
    await call("organize",{epoch,request:{action:"assign",node,tags:[prefs.tags[0].id]}});
    tree=await scan(call,"a",epoch);
    summary=await verify(call,tree);
    before=manifest(a);
    cpSync(profile,staged,{recursive:true,errorOnExist:true,force:false});
  },{prepare,beforeRestart:()=>{
    const index=join(profile,"workspace-a/index-v1");
    assert.ok(existsSync(join(index,"snapshot")));
    renameSync(index,join(profile,"index-disabled"));
  },afterRestart:async p=>{
    const call=invoke(p),tree=await scan(call,"a");
    assert.deepEqual(await verify(call,tree),summary);
    assert.ok(existsSync(join(profile,"workspace-a/index-v1/snapshot")));
    assert.deepEqual(manifest(a),before);
    assert.equal(manifest(b).digest,original);
    assert.equal(readFileSync(sentinel,"utf8"),"outside\n");
    assert.ok(!existsSync(missing));
  }});
  const inventory=manifest(staged).rows.filter(r=>r.sha256);
  writeFileSync(join(root,"F-inventory.json"),JSON.stringify({workspace:before.rows,private:inventory},null,2),{flag:"wx"});
  const fixed=before.rows.filter(r=>r.sha256&&!r.path.startsWith(".omv/"));
  return {environment,summary,files:hash(JSON.stringify(fixed)),privateFiles:inventory.length};
}
