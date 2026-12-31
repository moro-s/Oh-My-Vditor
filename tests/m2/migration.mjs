import assert from "node:assert/strict";
import {join,resolve,toNamespacedPath} from "node:path";
import {execFileSync} from "node:child_process";
import {cp,mkdir,readFile,rename,writeFile} from "node:fs/promises";
import {generate,manifest} from "./fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {identity} from "../session.mjs";
import {observeTree} from "./readonly.mjs";
import {register,scan,change,byPath,invoke,pick,select,menu} from "./stage24.mjs";

// All input is generated here. No caller-supplied export is ever launched.
const root=generate(resolve(".m0-test"),["A"]);
const source=join(root,"A/来源"),original=join(root,"原件"),a=join(root,"旧库"),b=join(root,"中文 新库");
const dir="导出验证",one=dir+"/第一篇.md",two=dir+"/第二篇.md";
const names=["图.png","文本.txt","报告 (1).pdf"];
const cli=process.env.OMV_JOPLIN_MAIN;
if(cli){
  const home=join(root,"isolated");
  await mkdir(home);
  const run=(...args)=>execFileSync(process.execPath,[resolve(cli),"--profile",join(home,"profile"),...args],{
    windowsHide:true,encoding:"utf8",cwd:home,env:{...process.env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home}});
  run("mkbook",dir);run("use",dir);
  run("mknote","第一篇");run("mknote","第二篇");
  const pair=JSON.parse(run("ls","-f","json"));
  assert.equal(pair.length,2);
  for(const note of pair)run("set",note.id,"body","[链接](:/"+pair.find(n=>n.id!==note.id).id+")");
  for(const file of names)run("attach","第一篇",join(source,file));
  run("export",original,"--format","md");
  console.log("J01 official CLI Markdown export in isolated profile");
}else{
  await mkdir(join(original,dir),{recursive:true});
  await writeFile(join(original,one),"[文本.txt](../_resources/文本.txt)![图.png](../_resources/图.png)[报告](../_resources/报告%20%281%29.pdf)[链接](第二篇.md)");
  await writeFile(join(original,two),"[链接](第一篇.md)");
  for(const name of names)await cp(join(source,name),join(original,"_resources",name));
  console.log("J03 synthetic migration (not J01 evidence)");
}
const baseline=manifest(original);
await cp(original,a,{recursive:true});
let data,initial,record,monitor;
const read=p=>readFile(p,"utf8");
const prepare=async dir=>{data=dir;await register(dir,{a});};
async function checks(call,tree,base){
  const epoch=tree.epoch;
  const report=await call("link_report",{epoch});
  assert.equal(report.length,5);
  for(const [kind,n] of [["图片",1],["笔记",2],["附件",2]])
    assert.equal(report.filter(r=>r.kind===kind && r.status==="成功").length,n);
  for(const [path,dest] of [[one,two],[two,one]]){
    const node=byPath(tree,path);
    const invoke=request=>call("attachment",{epoch,node,request});
    const result=await invoke({action:"resources",text:await read(join(base,path))});
    const link=result.targets.find(t=>t.endsWith(".md"));
    assert.equal((await invoke({action:"navigate",href:link})).id,byPath(tree,dest));
    if(path===two)continue;
    for(const name of names){
      const expected=await readFile(join(source,name));
      assert.deepEqual(await readFile(join(base,"_resources",name)),expected);
      if(name==="图.png")assert.deepEqual(Buffer.from(Object.values(result.images)[0].split(",")[1],"base64"),expected);
      else if(cli && process.env.OMV_OPEN_FIXTURES==="1"){
        const href=result.targets.find(t=>decodeURIComponent(t)==="../_resources/"+name);
        assert.ok(href);
        await invoke({action:"open",href});
        console.log("System open verified generated",name.slice(-3));
      }
    }
  }
}
const inactive=join(root,"原库已离线");
try{
await runDesktop(async p=>{
  monitor=observeTree(a);
  await pick(p);
  for(const path of [one,two]){
    await select(p,path);
    for(const mode of ["wysiwyg","ir","sv"]){
      await p.locator("#editor [data-view="+mode+"]").click();
      await p.waitForTimeout(350);
      if(path===one)await p.waitForFunction(mode=>{
        const view=document.querySelector(mode==="sv"?"#editor .vditor-preview":"#editor .vditor-"+mode);
        return [...view.querySelectorAll("img")].some(i=>i.naturalWidth===32);
      },mode);
      await p.keyboard.press("Control+s");
    }
  }
  await p.locator('[title="排序和筛选"]').click();await menu(p,"链接检查");
  await p.locator("#organize .reportItem").first().click();
  await p.waitForFunction(()=>{const el=document.querySelector("#editor textarea.vditor-sv");return el && el.selectionEnd>el.selectionStart;});
  await p.locator("#space").click();await menu(p,"关闭笔记库");
  await p.locator('#left [title="重新扫描"]').waitFor({state:"hidden"});
  const call=invoke(p);
  let tree=await scan(call,"a");
  await checks(call,tree,a);monitor.verify();
  console.log("Three modes, two note jumps, one image, PDF/TXT inventory, zero library writes");
  await writeFile(join(a,"待恢复.md"),"待恢复正文");
  tree=await scan(call,"a",tree.epoch);
  tree=await change(call,"a",tree,"delete","待恢复.md");
  [record]=await call("list_trash",{epoch:tree.epoch});
  initial=manifest(a);
},{prepare,replacedImage:/^http:\/\/tauri\.localhost\/_resources\//,beforeRestart:async()=>{
  await cp(a,b,{recursive:true});
  assert.deepEqual(manifest(b),initial);
  await rename(a,inactive);
  const path=join(data,"workspaces.json");
  const registry=JSON.parse(await read(path));
  registry.entries.push({key:"b",name:"中文 新库",path:toNamespacedPath(b),identity:await identity(b),tabs:[]});
  await writeFile(path,JSON.stringify(registry));
},afterRestart:async p=>{
  const call=invoke(p);
  await assert.rejects(scan(call,"a"));
  let tree=await scan(call,"b");
  const epoch=tree.epoch;
  const watch=observeTree(b);
  try{
    await checks(call,tree,b);
    const hits=await call("search_library",{epoch,query:"链接"});
    assert.equal(hits.length,2);
    assert.deepEqual(await call("list_trash",{epoch}),[]);
    watch.verify();
  }finally{watch.close();}
  const manifestPath=join(b,".omv/trash",record.id,"manifest.json");
  const bytes=await read(manifestPath);
  await writeFile(manifestPath,bytes.replace("待恢复.md","../越界.md"));
  await assert.rejects(call("import_trash",{epoch}));
  await writeFile(manifestPath,bytes);
  assert.equal(await call("import_trash",{epoch}),1);
  tree=await scan(call,"b",epoch);
  tree=await change(call,"b",tree,"restore",record.id,"待恢复.md");
  assert.equal(await read(join(b,"待恢复.md")),"待恢复正文");
  const node=byPath(tree,two);
  const {handle,text}=await call("open_node",{epoch:tree.epoch,id:node});
  await call("library_io",{epoch:tree.epoch,request:{action:"save_document",node,handle,text:text+"新"}});
  assert.equal(await read(join(b,two)),text+"新");
  assert.deepEqual(manifest(inactive),initial);
  assert.deepEqual(manifest(original),baseline);
  console.log("J03 copied after exit, original offline, forged manifest denied, restore and new-root-only edit OK");
}});
}finally{monitor?.close();}
