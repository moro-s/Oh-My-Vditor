import assert from "node:assert/strict";
import {readFileSync,writeFileSync,cpSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {compile,openCase,settle} from "./harness.mjs";
import {put,inventory,F,N,P,J,T,hash,variants as V} from "./fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,pick,select} from "../m2/stage24.mjs";

const build=compile(),old=process.env.BASELINE_EXE;
const baseline="7ed273d6ff4064c04cbf86d1e0e9efc44c98123bf3baf4866c31bdba6edecb31";
assert.equal(hash(readFileSync(old)),baseline);
const article="综合验收.md";
const body="# 离线验证\n\n正文[^1]\n\n$$\nE=mc^2\n$$\n\n~~~mermaid\ngraph LR\n A[输入] --> B[输出]\n~~~\n\n![图]("+P+")\n\n[去索引]("+J+")\n\n[^1]: 中文脚注\n";
const read=(root,k)=>readFileSync(join(root,k));
async function open(exe,root,rich){
  process.env.M0_TEST_EXE=exe;
  const before=await inventory(root);
  const seen=[];
  await runDesktop(async(p,context)=>{
    const watch=s=>{
      const u=new URL(s);
      if(["http:","https:"].includes(u.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(u.origin))seen.push(u.hostname);
    };
    context.on("request",req=>watch(req.url()));
    (await p.evaluate(()=>performance.getEntriesByType("resource").map(e=>e.name))).forEach(watch);
    await pick(p);
    await p.evaluate(()=>{
      const s=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
      window.w=s.get("workspace");window.books=s.get("books");
      w.options.mode="sv";w.options.auto=false;
    });
    const path=rich?article:N;
    await select(p,path);
    await p.waitForFunction(()=>document.querySelector("#editor .vditor-preview img")?.naturalWidth===1);
    const src=p.locator("#editor textarea.vditor-sv");
    assert.equal((await src.inputValue()).trimEnd(),read(root,path).toString().replace(/^\uFEFF/,"").replaceAll("\r\n","\n").trimEnd());
    if(rich){
      const preview=p.locator("#editor .vditor-preview");
      await preview.locator(".katex").first().waitFor();
      await preview.locator("[data-processed=true] svg").first().waitFor();
      assert.match(await preview.innerText(),/中文脚注/);
    }
    const check=await p.evaluate(async pairs=>{
      const id=k=>books.nodes.find(n=>n.path===k).id;
      const ref=(action,data)=>window.__TAURI__.core.invoke("reference",{epoch:w.book,requestData:{action,...data}});
      for(const [from,to] of pairs){
        const row=(await ref("panel",{id:id(to)})).incoming.find(r=>r.source===id(from));
        if(!row)return false;
        const {source,digest,ordinal,target}=row;
        const found=await ref("locate",{source,digest,ordinal,target,back:false});
        if(found.id!==id(to))return false;
        if(to.endsWith("会议.md")&&found.anchor?.line.trim()!=="# 会议")return false;
      }
      return true;
    },rich?[[article,J],[J,article],[J,N]]:[[J,N]]);
    assert.ok(check);
    assert.equal(await p.locator("#syncStatus").innerText(),"仅本地");
    assert.deepEqual(seen,[]);
  },{prepare:d=>register(d,{a:root}),replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/});
  assert.deepEqual(await inventory(root),before);
  return {exe:hash(readFileSync(exe)),rich,external:seen};
}

const update=(client,view)=>client.fill(view,undefined,undefined,{updates:true});
if(process.env.OMV_SYNC_CASE!=="rollback")await openCase(build,"SY07.4",async ctx=>{
  put(ctx.dir("A"),article,body);
  writeFileSync(ctx.dir("A/"+J),F[J].toString()+"\n[返回]("+article+")\n");
  const a=await ctx.connect(),b=await ctx.connect("B");
  await update(a,await a.preview());await update(b,await b.preview());
  ctx.save("offline",await open(build.regular,ctx.dir("B"),true));
  await settle(ctx,a,b);
});
if(process.env.OMV_SYNC_CASE!=="offline")await openCase(build,"SY07.5",async ctx=>{
  await settle(ctx);
  const a=await ctx.connect(),b=await ctx.connect("B");
  const copy=async(from,to)=>{
    const dest=ctx.dir("evidence/"+to);
    cpSync(ctx.dir(from),dest,{recursive:true,errorOnExist:true,force:false});
    const orig=await inventory(ctx.dir(from)),after=await inventory(dest);
    assert.deepEqual(Object.keys(after),Object.keys(orig));
    for(const k of Object.keys(orig)){
      assert.deepEqual(read(dest,k),read(ctx.dir(from),k));
      assert.notDeepEqual(after[k].id,orig[k].id);
    }
    return dest;
  };
  const stable=await copy("A","stable");
  writeFileSync(ctx.dir("B/"+T),"附件已修改\n");
  writeFileSync(ctx.dir("B/"+N),V.N乙);
  await update(b,await b.preview());
  const view=await a.preview();
  assert.deepEqual(view.ok.plan.steps.map(s=>s.path),[T,N]);
  await a.call({action:"fill",token:view.ok.token,updates:true,fault:{barrier:{at:"between",index:1}}},undefined,"kill");
  await b.close();
  const partial=await ctx.snapshot("interrupted");
  const pending=await copy("A","pending");
  for(const side of ["B","R","PA","PB"])await copy(side,"pending-"+side);
  assert.deepEqual(read(pending,N),F[N]);assert.deepEqual(read(pending,T),read(ctx.dir("B"),T));
  for(const [key,dir] of [["stable",stable],["pending",pending]])ctx.save(key+"-view",await open(old,dir,false));
  assert.deepEqual(await ctx.snapshot("read-only"),partial);
  const resumed=await ctx.connect(),next=await resumed.preview();
  assert.deepEqual(next.ok.items,{[N]:"download"});
  assert.deepEqual(next.ok.progress.done,[T]);
  const result=await update(resumed,next);assert.equal(result.counts.reads,1);
  const backups=readdirSync(ctx.dir("PA")).filter(s=>s.endsWith(".backup"));
  assert.equal(backups.length,2);
  for(const k of [N,T]){
    const backup=backups.find(s=>read(ctx.dir("PA"),s).equals(F[k]));
    assert.ok(backup);
    put(ctx.dir("evidence"),"restored/"+k,read(ctx.dir("PA"),backup));
    assert.deepEqual(read(ctx.dir("evidence/restored"),k),F[k]);
  }
  assert.deepEqual(read(ctx.dir("A"),N),V.N乙);
  assert.deepEqual(read(ctx.dir("A"),T),read(pending,T));
  ctx.save("candidate-view",await open(build.regular,ctx.dir("A"),false));
  await settle(ctx,resumed,await ctx.connect("B"));
});
