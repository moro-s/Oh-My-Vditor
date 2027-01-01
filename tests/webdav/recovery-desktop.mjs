// Ordinary WebView2 build. The isolated bridge only accepts a previously bound pair.
import assert from "node:assert/strict";
import {chmodSync,readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {stripTypeScriptTypes} from "node:module";
import {runDesktop} from "../desktop.mjs";
import {register,pick} from "../m2/stage24.mjs";
import {hash,N,J,variants as V} from "../sync/fixtures.mjs";

const replacedImage=/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/;
process.env.M0_TEST_EXE=resolve("src-tauri/target/release/oh-my-vditor.exe");
const binary=hash(readFileSync(process.env.M0_TEST_EXE));

export async function checkLinks(root,copy,trace){
  for(const side of ["A","B"]){
    await runDesktop(async page=>{
      await pick(page);
      for(const target of [N,copy]){
        await page.evaluate(async path=>{
          const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
          const w=stores.get("workspace"),b=stores.get("books");
          w.options.mode="sv";w.options.auto=false;
          const id=p=>b.nodes.find(n=>n.path===p).id;
          window.checkNote={w,b,id};
          await b.open(id(path));
        },target);
        await page.waitForFunction(p=>window.checkNote.w.active?.relative===p && window.checkNote.w.active.ready &&
          document.querySelector("#editor .vditor-preview img")?.naturalWidth===1,target);
        const result=await page.evaluate(async path=>{
          const {w,id}=window.checkNote;
          const ref=(action,data)=>window.__TAURI__.core.invoke("reference",{epoch:w.book,requestData:{action,...data}});
          const rows=(await ref("panel",{id:id(path)})).incoming;
          const links=[];
          for(const {source,digest,ordinal,target} of rows){
            const dest=await ref("locate",{source,digest,ordinal,target,back:false});
            links.push([w.paths[source],w.paths[dest.id],dest.anchor?.line.trim()]);
          }
          const ctx=document.createElement("canvas").getContext("2d");
          ctx.drawImage(document.querySelector("#editor .vditor-preview img"),0,0);
          return {links,pixel:[...ctx.getImageData(0,0,1,1).data]};
        },target);
        assert.deepEqual(result.links,target===N?[[J,N,"# 会议"]]:[]);
        assert.deepEqual(result.pixel,target===N?[0,255,0,255]:[0,0,255,255]);
        trace.push({side,target,...result,binary});
      }
    },{prepare:dir=>register(dir,{a:root(side)}),replacedImage});
  }
}

export async function indexFailure({a,b,root,local,remote,trace}){
  const source=stripTypeScriptTypes(readFileSync("web/sync.ts","utf8")).replace("export function","function");
  let cache,ready;
  a.write(N,V.N甲);b.write(N,V.N乙);
  await b.sync();
  await runDesktop(async page=>{
    await page.exposeFunction("bridge",async(op,token,approval)=>{
      if(op==="preview")return a.preview();
      if(op==="review"){
        ready=await a.call({action:"review",token,choices:approval});
        return ready;
      }
      if(op==="cancel")return a.call({action:"cancel"});
      assert.equal(token,ready.token);
      return a.confirm(ready,{approval,pause:{at:"resolve",path:N},
        inject:async()=>await page.evaluate(()=>window.testView.guard())?"continue":"dirty"});
    });
    await pick(page);
    await page.evaluate("window.makeSession=("+source.trim()+")");
    await page.evaluate(async path=>{
      const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
      const w=stores.get("workspace"),b=stores.get("books");
      const invoke=window.__TAURI__.core.invoke;
      w.options.mode="sv";w.options.auto=false;
      const session=window.makeSession(w,b,{
        preview:()=>window.bridge("preview"),cancel:()=>window.bridge("cancel"),
        review:(token,choices)=>window.bridge("review",token,choices),
        confirm:(token,approval,guard)=>{
          window.testView.guard=guard;
          return window.bridge("confirm",token,approval);
        },open:(epoch,id)=>invoke("open_node",{epoch,id})
      });
      window.testView={w,b,session,invoke};
      await b.open(b.nodes.find(n=>n.path===path).id);
    },N);
    await page.waitForFunction(p=>window.testView.w.active?.relative===p&&window.testView.w.active.ready&&
      window.testView.b.indexStatus.includes("已索引"),N);
    const preview=()=>page.evaluate(()=>window.testView.session.preview());
    assert.equal((await preview()).items[N],"conflict");
    const v=await page.evaluate(x=>window.testView.session.review(x),{decisions:{[N]:{merge:V.N合.toString()}}});
    assert.ok(v.writable);
    chmodSync(cache,0o444);
    try{
      await assert.rejects(page.evaluate(()=>window.testView.session.confirm({updates:true})),/rescan/);
      assert.ok(await page.evaluate(()=>window.testView.b.indexError));
      await assert.rejects(preview(),/rescan/);
    }finally{chmodSync(cache,0o644);}
    const before=await remote(),disk=await local("A");
    assert.deepEqual(a.read(N),V.N合);
    await page.evaluate(()=>window.testView.session.retryScan());
    assert.deepEqual(await local("A"),disk);
    assert.deepEqual((await remote()).events,before.events);
    const hits=await page.evaluate(async()=>{
      const {w,invoke}=window.testView;
      const hits=await invoke("search_library",{epoch:w.book,query:"合稿"});
      return hits.map(h=>w.paths[h.id]);
    });
    assert.deepEqual(hits,[N]);
    trace.push({binary,indexFailure:true,retryRequests:0,hits});
  },{prepare:async dir=>{cache=join(dir,"workspace-a/index-v1/snapshot");await register(dir,{a:root("A")});},replacedImage});
  await b.sync();
  assert.deepEqual(b.read(N),V.N合);
}
