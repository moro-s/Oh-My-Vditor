import assert from "node:assert/strict";
import {join,resolve} from "node:path";
import {createHash} from "node:crypto";
import {readFile,writeFile,rename,chmod,readdir,stat} from "node:fs/promises";
import {runDesktop} from "../desktop.mjs";
import {generate,manifest} from "./fixtures.mjs";
import {register,scan,change,byPath,invoke,pick} from "./stage24.mjs";

const root=generate(resolve(".m0-test"),["T","P"]);
const a=join(root,"T/甲/中文 库"),b=join(root,"T/乙/中文 库"),perf=join(root,"P");
let privateDir;
const prepare=async dir=>{privateDir=dir;await register(dir,{a,b,perf});};
const cache=key=>join(privateDir,"workspace-"+key,"index-v1/snapshot");
const decode=async key=>JSON.parse((await readFile(cache(key),"utf8")).split("\n")[1]);
const query=async(call,tree,query)=>(await call("search_library",{epoch:tree.epoch,query})).map(hit=>tree.nodes.find(n=>n.id===hit.id).path).sort();
const index=async(call,tree,force=false)=>{
  const epoch=tree.epoch,request=await call("begin_index",{epoch});
  return call("sync_index",{epoch,request,force});
};
async function recovery(){
  const dir=join(privateDir,"workspace-a");
  const files=(await readdir(dir,{recursive:true})).filter(n=>n.endsWith(".json")).sort();
  assert.ok(files.length>=3);
  return Promise.all([readFile(join(privateDir,"workspaces.json")),...files.map(n=>readFile(join(dir,n)))]);
}
const before=manifest(perf);
await runDesktop(async p=>{
  const call=invoke(p);
  let tree=await scan(call,"a");
  const initial=await index(call,tree);
  assert.equal(initial.reused,0);
  const file="编号01.md",word="编号词";
  const verify=async()=>{
    const found=[];
    for(const name of await readdir(a,{recursive:true})){
      if(!name.startsWith(".omv") && name.endsWith(".md") && (await readFile(join(a,name),"utf8")).includes(word))
        found.push(name.replaceAll("\\","/"));
    }
    assert.deepEqual(await query(call,tree,word),found.sort());
    await index(call,tree);
    assert.deepEqual(Object.keys((await decode("a")).rows).sort(),tree.nodes.filter(n=>!n.directory).map(n=>n.path).sort());
  };
  tree=await change(call,"a",tree,"note","",file);
  const member=async path=>{
    const node=byPath(tree,path);
    const {handle,key}=await call("open_node",{epoch:tree.epoch,id:node});
    return {node,handle,key};
  };
  const save=async(info,text)=>call("library_io",{epoch:tree.epoch,request:{action:"save_document",node:info.node,handle:info.handle,text}});
  await save(await member(file),word);
  await verify();
  tree=await change(call,"a",tree,"move",file,file,"归档");await verify();
  tree=await change(call,"a",tree,"rename","归档/"+file,"编号02.md");await verify();
  const path="归档/编号02.md";
  tree=await change(call,"a",tree,"delete",path);await verify();
  const [record]=await call("list_trash",{epoch:tree.epoch});
  tree=await change(call,"a",tree,"restore",record.id,"编号02.md","归档");await verify();
  const old=await member(path);
  await writeFile(join(a,path),"外部版本");
  await assert.rejects(save(old,"失败词"));
  assert.deepEqual(await query(call,tree,"失败词"),[]);
  tree=await scan(call,"a",tree.epoch);await verify();
  await rename(join(a,path),join(root,"移出.md"));await writeFile(join(a,path),word);
  tree=await scan(call,"a",tree.epoch);await verify();
  console.log("Q02/Q03 rejected save, create/move/rename/trash/restore/external edit and replacement agree with disk");
  const target=await member(path);
  await save(target,word+"新版");
  const next=await index(call,tree);
  assert.equal(next.reused,next.total-1);
  await call("library_io",{epoch:tree.epoch,request:{action:"checkpoint",key:crypto.randomUUID(),document:target.key,name:path,text:"待恢复",base:word+"新版",review:false}});
  const before=manifest(a),history=await recovery();
  const base=await decode("a");
  const snapshot=cache("a");
  await rename(snapshot,snapshot+".kept");
  for(const defect of ["缺失","截断","版本"]){
    if(defect==="截断")await writeFile(snapshot,"{");
    if(defect==="版本"){
      const body=JSON.stringify({...base,version:0});
      await writeFile(snapshot,createHash("sha256").update(body).digest("base64")+"\n"+body);
    }
    tree=await scan(call,"a",tree.epoch);
    const result=await index(call,tree);
    assert.ok(result.reason);
    assert.deepEqual(await decode("a"),base);
  }
  await chmod(snapshot,0o444);
  try{await assert.rejects(index(call,tree,true));}finally{await chmod(snapshot,0o666);}
  assert.deepEqual(await decode("a"),base);
  for(let i=0;i<2;i++){
    await index(call,tree,true);assert.deepEqual(await decode("a"),base);
    assert.deepEqual(await query(call,tree,word),[path]);
  }
  assert.deepEqual(manifest(a),before);
  assert.deepEqual(await recovery(),history);
  console.log("Q04 missing/truncated/old/read-only, repeat rebuild, identical links, recovery data and library");
  tree=await scan(call,"perf",tree.epoch);
  const info=await member("组0000/0000.md");
  const saved=await readFile(join(perf,"组0000/0000.md"),"utf8");
  await index(call,tree);
  const persistent=await readFile(cache("perf"));
  const abort=async()=>{
    const epoch=tree.epoch;
    const obsolete=await call("begin_index",{epoch});
    const request=await call("begin_index",{epoch});
    await assert.rejects(call("index_progress",{epoch,request:obsolete,cancel:true}));
    const work=call("sync_index",{epoch,request,force:true});
    const failed=assert.rejects(work,/取消/);
    await call("index_progress",{epoch,request,cancel:true});
    await failed;
    assert.deepEqual(await readFile(cache("perf")),persistent);
  };
  await abort();
  const running=index(call,tree,true).catch(e=>String(e));
  await save(info,saved+"实时检索");
  await running;
  assert.equal((await query(call,tree,"实时检索")).length,1);
  await index(call,tree);
  const previous=tree.epoch;
  const pending=index(call,tree,true).catch(e=>String(e));
  tree=await scan(call,"b",previous);
  await pending;
  assert.deepEqual(await query(call,tree,"实时检索"),[]);
  await assert.rejects(call("search_library",{epoch:previous,query:"实时检索"}));
  assert.equal((await stat(cache("perf"))).isFile(),true);
  console.log("Q05 P cancel, save during build and switch, stale token blocked");
},{prepare,afterRestart:async p=>{
  const call=invoke(p);
  const tree=await scan(call,"perf");
  const res=await index(call,tree);
  assert.equal(res.reused,1000);
  assert.equal((await query(call,tree,"公共词会议纪要")).length,100);
  assert.equal((await query(call,tree,"实时检索")).length,1);
  assert.equal(manifest(perf).rows.filter((r,i)=>r.sha256!==before.rows[i].sha256).length,1);
  console.log("Q05 restarted P 1000 reused, 100 common, 1 saved");
  await call("close_library",{epoch:tree.epoch});
  await pick(p,perf);
  const search=p.locator("#search");
  // Hold the response after the real native query, never manufacture hits.
  await p.evaluate(()=>{

    const core=window.__TAURI__.core;
    window.delayed=[];
    window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
      const data=await core.invoke(cmd,args,...rest);
      if(cmd==="search_library" && args.query==="公共词会议纪要")
        await new Promise(resolve=>window.delayed.push(resolve));
      return data;
    }};
  });
  for(const switchBook of [false,true]){
    await search.fill("公共词会议纪要");
    await p.waitForFunction(()=>window.delayed.length===1);
    if(switchBook)await pick(p,b);
    else {await search.fill("记");await search.fill("");}
    const word=switchBook?"beta":"唯一标记0579";
    await search.fill(word);
    await p.locator(".bookHit").filter({hasText:word}).waitFor();
    await p.evaluate(()=>window.delayed.pop()());
    await p.waitForTimeout(220);
    assert.equal(await p.locator(".bookHit").count(),1);
    assert.ok((await p.locator(".bookHit").innerText()).includes(word));
  }
  console.log("Q05 late results ignored after rapid edits and same-name switch");
}});
