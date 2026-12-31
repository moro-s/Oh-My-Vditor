import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,C,D,E,F,originals} from "./fixture.mjs";
import {invoke,scan,byPath} from "../m2/stage24.mjs";
import {createHash} from "node:crypto";
import {join} from "node:path";
import {readFile,writeFile,rename,chmod,unlink,link} from "node:fs/promises";
import assert from "node:assert/strict";
const f=await fixture();
let profile;
const at=name=>join(f.a,name);
const cache=k=>join(profile,"workspace-"+k,"index-v1/snapshot");
const sha=str=>createHash("sha256").update(str).digest("base64");
const prepare=async dir=>{profile=dir;await f.prepare(dir);};
const expected=[[A,1,"[查看结论](../项目甲/周报.md#结论)","结论"],[A,2,"[周报][r]",""],[C,1,originals[C].trim(),"结论"]].map(([source,line,text,heading])=>{
  const start=Buffer.from(originals[source]).indexOf(text);
  return {source,line,text,heading,target:B,start,end:start+Buffer.byteLength(text)};
});
console.log("Expected",expected);
await runDesktop(async p=>{
  const call=invoke(p);
  let tree=await scan(call,"a");
  const rescan=async(key="a")=>{tree=await scan(call,key,tree.epoch);};
  const id=path=>byPath(tree,path);
  const ref=(action,extra={})=>call("reference",{epoch:tree.epoch,requestData:{action,...extra}});
  const panel=path=>ref("panel",{id:id(path)});
  const locate=(row,back)=>ref("locate",{source:row.source,digest:row.digest,ordinal:row.ordinal,target:row.target,back});
  const index=async(force=false)=>{
    const epoch=tree.epoch,request=await call("begin_index",{epoch});
    return call("sync_index",{epoch,request,force});
  };
  const verify=async()=>{
    const rows=(await panel(B)).incoming;
    assert.equal(rows.length,3);
    for(const [i,row] of rows.entries()){
      const {source,line,text,heading,target}=expected[i];
      assert.deepEqual([row.source,row.text,row.target],[id(source),text,id(target)]);
      const use=await locate(row,true);
      assert.equal(use.anchor.line,text);
      assert.equal(use.anchor.offset,originals[source].replace(/^\uFEFF/,"").replaceAll("\r\n","\n").indexOf(text));
      assert.equal(originals[source].split(text)[0].split("\n").length,line);
      const dest=await locate(row,false);
      assert.equal(dest.id,id(B));
      if(heading)assert.equal(dest.anchor.line.trim(),"## "+heading);
      else assert.equal(dest.anchor,null);
    }
    assert.equal((await panel(D)).incoming.length,0);
    assert.equal((await panel(F)).outgoing.length,0);
  };
  const format=(target,heading,label,left="",right="",selected="")=>ref("format",{source:id(A),target:id(target),heading,label,left,right,selected});
  await verify();
  assert.equal((await format(E,"结果 100%","[查阅]")).markdown,"[\\[查阅\\]](../资料/周报%20%231%28终%29.markdown#结果%20100%25)");
  for(const [l,r,s] of [["`","`","代码"],["[","](../首页.md)","链接"],["","","跨\n行"],["```\n","\n```",""]])
    await assert.rejects(format(B,"结论","查看",l,r,s));
  const baseline=tree.epoch;
  await index();
  const bytes=await readFile(cache("a"),"utf8");
  assert.equal(sha(bytes.split("\n")[1]),bytes.split("\n")[0]);
  const snap=JSON.parse(bytes.split("\n")[1]);
  for(const [i,{source,start,end}] of expected.entries()){
    const use=snap.rows[source].references.uses[i===1?1:0];
    assert.deepEqual(use.span,{start,end});
  }
  await rescan("b");await index();
  await assert.rejects(call("reference",{epoch:baseline,requestData:{action:"candidates"}}));
  assert.equal((await panel(B)).incoming.length,0);
  const foreign=await readFile(cache("b"));
  await rescan();
  const corrupt=(patch)=>{
    const obj=structuredClone(snap);patch(obj);
    const data=JSON.stringify(obj);return sha(data)+"\n"+data;
  };
  for(const data of [null,bytes+"bad",foreign,corrupt(o=>o.version=1),corrupt(o=>o.rows[A].references.uses[0].href="X:/哨兵.md")]){
    if(data)await writeFile(cache("a"),data);else await unlink(cache("a"));
    const rebuilt=await index();
    assert.ok(rebuilt.reused<Object.keys(snap.rows).length);
    assert.deepEqual(JSON.parse((await readFile(cache("a"),"utf8")).split("\n")[1]),snap);
    await verify();
    for(let n=0;n<2;n++){await index(true);await verify();}
  }
  await f.verify(true);
  console.log("REF02+04 UTF-8 ranges, cache forgery, old and foreign copies, repeated rebuilds");
  const open=async path=>call("open_node",{epoch:tree.epoch,id:id(path)});
  const save=(path,handle,text)=>call("library_io",{epoch:tree.epoch,request:{action:"save_document",node:id(path),handle,text}});
  const {handle}=await open(A);
  const reduced=originals[A].replace(expected[0].text,"查看结论");
  await chmod(at(A),0o444);
  try{await assert.rejects(save(A,handle,reduced));await verify();}finally{await chmod(at(A),0o666);}
  await save(A,handle,reduced);
  assert.equal((await panel(B)).incoming.length,2);
  assert.equal(await f.read(A),reduced);
  await writeFile(at(A),originals[A].replace("项目甲","项目乙"));await rescan();
  assert.equal((await panel(B)).incoming.length,2);
  assert.equal((await panel(D)).incoming.length,1);
  await writeFile(at(B),originals[B].replace("结论","结论二"));await rescan();
  assert.equal((await panel(B)).incoming.length,1);
  assert.match((await panel(C)).outgoing[0].issue,/标题/);
  await writeFile(at(A),originals[A]);await rescan();
  const plan=async(kind,source,name="",parent="",selection)=>call("plan_change",{epoch:tree.epoch,change:{kind,source,name,parent,selection}});
  const apply=async(preview,only=false)=>{
    await call("apply_change",{epoch:tree.epoch,token:preview.token,only});
    tree=await scan(call,"a");
  };
  const repair=async()=>{
    const {ordinal,digest}=(await panel(A)).outgoing[0];
    return plan("repair",id(A),"","",{ordinal,digest,target:id(B),heading:"结论二"});
  };
  const preview=await repair();
  assert.equal(preview.changes.length,1);
  assert.equal(await f.read(A),originals[A]);
  await apply(await repair());
  assert.equal(await f.read(A),originals[A].replace("#结论","#结论二"));
  assert.equal(await f.read(C),originals[C]);
  await writeFile(at(A),originals[A]);await writeFile(at(B),originals[B]);await rescan();
  const del=await plan("delete",id(B));
  assert.ok(del.issues.length);
  await apply(del,true);
  for(const path of [A,C])assert.ok((await panel(path)).outgoing.every(r=>r.issue && !r.target));
  const [record]=await call("list_trash",{epoch:tree.epoch});
  await apply(await plan("restore",record.id,"周报.md",id("项目甲")));
  await verify();
  console.log("REF04+05 denied save, successful save, external changes, selective repair, delete & restore");
  const tmp="试验.md";
  const uid="1234567890abcdef1234567890abcdef";
  const note="---\nid: "+uid+"\n---\n\n# 原目标\n";
  const ext="[跳转](:/"+uid+")";
  await writeFile(at(tmp),ext);
  await writeFile(at("唯一.md"),note);await rescan();
  const j=async()=>(await panel(tmp)).outgoing[0];
  assert.equal((await locate(await j(),false)).id,id("唯一.md"));
  await writeFile(at("同名.md"),note);await rescan();
  assert.match((await j()).issue,/歧义/);
  assert.equal(await f.read(tmp),ext);
  await unlink(at("唯一.md"));await unlink(at("同名.md"));
  await writeFile(at(tmp),"[[周报]] [[项目甲/周报#结论|甲]] [周报](项目甲/周报.md#%ff) [[不存在]]\n\n[![图](资料/图.png)](项目甲/周报.md)\n");
  await rescan();
  const rows=async()=>(await panel(tmp)).outgoing;
  let items=await rows();
  assert.equal(items.length,5);
  assert.match(items[0].issue,/同名/);
  assert.match(items[2].issue,/编码/);
  assert.match(items[3].issue,/找不到/);
  assert.equal(items[4].target,id(B));
  await rename(at(D),join(f.home,"D"));await rescan();
  assert.equal((await rows())[0].target,id(B));
  await writeFile(at("周报.markdown"),"# 其他");await rescan();
  assert.match((await rows())[0].issue,/同名/);
  await writeFile(at(B),originals[B]+"\n## 结论\n");await rescan();
  assert.match((await rows())[1].issue,/重名/);
  await writeFile(at(B),originals[B].replace("结论","结`论`")+"\n[[#结论]]\n");await rescan();
  assert.equal((await rows())[1].target,id(B));
  assert.equal((await panel(B)).outgoing[0].target,id(B));
  await link(join(f.home,"哨兵.md"),at("硬链接.md"));
  const unsafe=["C:/外部.md","//server/file.md","../哨兵.md","..%2F哨兵.md","..%252F哨兵.md","javascript:bad.md","硬链接.md"];
  await writeFile(at(tmp),unsafe.map(s=>"[危险]("+s+")").join("\n"));await rescan();
  const denied=await rows();
  assert.equal(denied.length,unsafe.length);
  for(const row of denied){assert.ok(row.issue && !row.target);await assert.rejects(locate(row,false));}
  await unlink(at("硬链接.md"));await unlink(at(tmp));await unlink(at("周报.markdown"));
  await rename(join(f.home,"D"),at(D));await writeFile(at(B),originals[B]);await rescan();
  await verify();await f.verify();
  console.log("REF02 ambiguity, inline code, self-link, nested image, encoding and boundaries");
},{prepare,afterRestart:async p=>{
  const call=invoke(p),tree=await scan(call,"a");
  const result=await call("reference",{epoch:tree.epoch,requestData:{action:"panel",id:byPath(tree,B)}});
  assert.equal(result.incoming.length,3);
  console.log("REF04 restart independent of cache");
}});
