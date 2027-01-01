// Real WebView, isolated libraries. Install only the coordinator via the test
// runner; no testing global, IPC method or endpoint is shipped in the app.
import assert from "node:assert/strict";
import {stripTypeScriptTypes} from "node:module";
import {readFileSync,writeFileSync,chmodSync} from "node:fs";
import {join} from "node:path";
import {runDesktop} from "../desktop.mjs";
import {register,pick} from "../m2/stage24.mjs";
import {compile,openCase,settle} from "./harness.mjs";
import {F,N,J,K,P,variants as V,put} from "./fixtures.mjs";

const build=compile();
process.env.M0_TEST_EXE=build.regular;
const script=stripTypeScriptTypes(readFileSync("web/sync.ts","utf8")).replace("export function","function");
const updates={updates:true};
// Allow cancellation of this local placeholder only. SY03.6 checks the decoded pixels.
const replacedImage="http://tauri.localhost/_attachments/"+encodeURIComponent("图.png");
const bytes=(ctx,side,path)=>readFileSync(ctx.dir(side+"/"+path));
const verify=(ctx,files)=>{
  for(const side of ["A","B","R"])for(const [path,value] of Object.entries(files))assert.deepEqual(bytes(ctx,side,path),value);
};
const send=async(client,items)=>{
  const view=await client.preview();
  assert.deepEqual(view.ok.items,items);
  await client.fill(view,undefined,undefined,updates);
};
async function connectPage(page,a){
  let view;
  const events=[];
  await page.exposeFunction("labRequest",async(action,token,choice)=>{
    events.push(action);
    if(action==="preview"){
      view=await a.preview();
      const {token,writable,items}=view.ok;
      return {token,writable,items};
    }
    if(action==="cancel"){view=undefined;await a.call({action});return;}
    assert.equal(action,"confirm");
    assert.equal(token,view.ok.token);
    const result=await a.fill(view,undefined,undefined,choice);
    const verified=result.counts.verified-view.counts.verified;
    const downloads=Object.fromEntries(view.ok.plan.steps.slice(0,verified)
      .filter(s=>s.action==="download").map(s=>[s.path,s.expected.remote.sha256]));
    view=undefined;
    return {verified,downloads};
  });
  await pick(page);
  await page.evaluate("window.makeSession=("+script.trim()+")");
  await page.evaluate(()=>{
    const pinia=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia;
    const w=pinia._s.get("workspace"),b=pinia._s.get("books");
    const invoke=window.__TAURI__.core.invoke;
    w.options.mode="sv";
    w.options.auto=false;
    const sync=window.makeSession(w,b,{
      preview:()=>window.labRequest("preview"),
      cancel:()=>window.labRequest("cancel"),
      confirm:(token,choice)=>window.labRequest("confirm",token,choice),
      open:(epoch,id)=>invoke("open_node",{epoch,id}),
    });
    const note=path=>w.opened.find(n=>n.relative===path);
    const id=path=>b.nodes.find(n=>n.path===path).id;
    const source=path=>document.querySelectorAll(".pane")[w.opened.indexOf(note(path))].querySelector("textarea.vditor-sv");
    window.lab={w,b,invoke,sync,note,id,source};
  });
  return events;
}
async function open(page,path){
  await page.evaluate(async p=>{const {b,id,note,w}=window.lab;if(note(p))w.select(note(p));else await b.open(id(p));},path);
  await page.waitForFunction(p=>window.lab.w.active?.relative===p && window.lab.w.active.ready,path);
}
async function type(page,path,text){
  await page.evaluate(([p,value])=>{
    const src=window.lab.source(p);
    src.value=value;
    src.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));
  },[path,text]);
  await page.waitForFunction(([p,t])=>window.lab.note(p).draft.source===t,[path,text]);
}
const act=(page,op,arg)=>page.evaluate(async([op,arg])=>window.lab.sync[op](arg),[op,arg]);
const fail=(page,op,error,arg)=>assert.rejects(act(page,op,arg),new RegExp("Error: "+error+"\\b"));
const source=buf=>buf.toString().replace(/^\uFEFF/,"").replaceAll("\r\n","\n");
const noteState=(page,path)=>page.evaluate(p=>{
  const n=window.lab.note(p);
  return {text:n.draft.text,saved:n.saved,checkpoint:n.checkpoint,recovered:n.recovered,handle:n.handle,failed:!!n.failure};
},path);
const prepare=ctx=>dir=>register(dir,{a:ctx.dir("A")});

for(const background of [false,true]){
  await openCase(build,background?"SY03.2-background":"SY03.2-active",async ctx=>{
    await settle(ctx);
    const a=await ctx.connect(),b=await ctx.connect("B");
    await runDesktop(async page=>{
      const events=await connectPage(page,a);
      await open(page,J);await open(page,N);
      if(background)await open(page,J);
      const before=await ctx.snapshot("before-editor");
      // Persist an independent recovery record with no dirty editor.
      const key=await page.evaluate(async p=>{
        const {w,note,invoke}=window.lab,n=note(p),key=crypto.randomUUID();
        await invoke("library_io",{epoch:w.book,request:{action:"checkpoint",key,document:n.key,
          name:n.name,text:n.saved+"恢复草稿",base:n.saved,review:false}});
        return key;
      },N);
      await fail(page,"preview","recovery",true);
      await act(page,"cancel");
      assert.equal(await page.evaluate(async key=>{
        const {w,invoke}=window.lab;
        const exists=(await w.catalog()).drafts.some(d=>d.key===key && d.text.endsWith("恢复草稿"));
        await invoke("library_io",{epoch:w.book,request:{action:"discard_draft",key}});
        return exists;
      },key),true);
      const compose=on=>page.evaluate(([p,on])=>{
        const s=window.lab.source(p);
        if(on){
          s.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
          s.value+="xin";
          s.dispatchEvent(new InputEvent("input",{isComposing:true,bubbles:true,data:"xin"}));
        }else{
          s.value=s.value.slice(0,-3);
          s.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:""}));
        }
        return window.lab.w.session(window.lab.note(p)).editor.composing;
      },[N,on]);
      assert.equal(await compose(true),true);
      await fail(page,"preview","composing",true);
      await act(page,"cancel");
      assert.equal(await compose(false),false);
      assert.deepEqual(bytes(ctx,"A",N),F[N]);
      await type(page,N,source(V.N甲));
      await fail(page,"preview","unsaved");
      await act(page,"cancel");
      const pending=await noteState(page,N);
      assert.equal(pending.text,V.N甲.toString());
      assert.equal(pending.saved,F[N].toString());
      const recovered=flag=>page.evaluate(async([p,flag])=>{
        const {w,note}=window.lab,n=note(p);
        if(flag)await w.channel(n).flush("checkpoint");
        n.recovered=flag;
        return (await w.catalog()).drafts.some(d=>d.text===n.draft.text);
      },[N,flag]);
      assert.equal(await recovered(true),true);
      await fail(page,"preview","unresolved",true);
      await act(page,"cancel");
      assert.equal(await recovered(false),true);
      chmodSync(ctx.dir("A/"+N),0o444);
      try{await fail(page,"preview","save",true);}
      finally{chmodSync(ctx.dir("A/"+N),0o644);}
      const blocked=await noteState(page,N);
      assert.equal(blocked.failed,true);
      assert.equal(blocked.text,pending.text);
      assert.equal(blocked.checkpoint,pending.text);
      assert.deepEqual(await ctx.snapshot("blocked"),before);
      assert.deepEqual(events,[]);
      const plan=await act(page,"preview",true);
      assert.deepEqual(plan.items,{[N]:"upload"});
      await act(page,"cancel");
      assert.deepEqual(bytes(ctx,"R",N),F[N]);
      await type(page,N,source(V.N乙));
      const queued=await page.evaluate(async p=>{
        const {w,note,sync}=window.lab;
        const saving=w.channel(note(p)).flush("save");
        const proposal=sync.preview();
        return [await saving,(await proposal).items];
      },N);
      assert.deepEqual(queued,[true,{[N]:"upload"}]);
      assert.deepEqual(bytes(ctx,"A",N),V.N乙);
      assert.equal(await act(page,"confirm",updates),1);
      assert.deepEqual(events,["preview","cancel","preview","confirm"]);
      assert.deepEqual(bytes(ctx,"R",N),V.N乙);
      ctx.save("queue",{background,events,pending,blocked,queued});
    },{prepare:prepare(ctx),replacedImage});
    await send(b,{[N]:"download"});
    await settle(ctx,a,b);
    verify(ctx,{...F,[N]:V.N乙});
  });
}

await openCase(build,"SY03.3-typing",async ctx=>{
  await settle(ctx);
  const a=await ctx.connect(),b=await ctx.connect("B");
  writeFileSync(ctx.dir("B/"+N),V.N乙);
  await send(b,{[N]:"upload"});
  await runDesktop(async page=>{
    const events=await connectPage(page,a);
    await open(page,N);
    const v=await act(page,"preview");
    assert.deepEqual(v.items,{[N]:"download"});
    const before=await ctx.snapshot("preview");
    await type(page,N,source(V.N甲));
    await fail(page,"confirm","unsaved",updates);
    assert.equal((await noteState(page,N)).text,V.N甲.toString());
    assert.deepEqual(await ctx.snapshot("typing-blocked"),before);
    // Return to the old text without saving. Even a clean tab with a newer
    // editing revision invalidates the previous preview.
    await type(page,N,source(F[N]));
    await page.evaluate(p=>window.lab.w.channel(window.lab.note(p)).flush("checkpoint"),N);
    await act(page,"preview");
    await type(page,N,source(V.N乙));
    await type(page,N,source(F[N]));
    await fail(page,"confirm","stale",updates);
    assert.deepEqual(events,["preview","cancel","preview","cancel"]);
    await act(page,"preview");
    assert.equal(await act(page,"confirm",updates),1);
    await open(page,N);
    assert.equal((await noteState(page,N)).saved,V.N乙.toString());
    ctx.save("typing",{events});
  },{prepare:prepare(ctx),replacedImage});
  await settle(ctx,a,b);verify(ctx,{...F,[N]:V.N乙});
});

const extra="新增/周报.md",link=Buffer.from("[会议引用](../项目%20甲/会议.md#会议)\n");
async function inspect(page,updated){
  await open(page,N);
  await page.waitForFunction(()=>document.querySelector("#editor .vditor-preview img")?.naturalWidth===1);
  const result=await page.evaluate(async path=>{
    const {invoke,id,w,b,source}=window.lab,epoch=w.book;
    const call=(action,args)=>invoke("reference",{epoch,requestData:{action,...args}});
    const panel=await call("panel",{id:id(path)});
    const paths=panel.incoming.map(r=>w.paths[r.source]).sort();
    for(const row of panel.incoming){
      const dest=await call("locate",{source:row.source,digest:row.digest,ordinal:row.ordinal,target:row.target,back:false});
      if(dest.id!==id(path))throw Error("wrong reference destination");
    }
    const canvas=document.createElement("canvas").getContext("2d");
    canvas.drawImage(document.querySelector("#editor .vditor-preview img"),0,0);
    const hits=await invoke("search_library",{epoch,query:"甲稿"});
    const n=w.active;
    const disk=await invoke("library_io",{epoch,request:{action:"disk_version",node:n.node,handle:n.handle}});
    return {paths,rgba:[...canvas.getImageData(0,0,1,1).data],
      hits:hits.map(h=>w.paths[h.id]),body:source(path).value,disk,saved:n.saved,handle:n.handle,
      flags:b.prefs.notes[n.node],labels:b.prefs.tags.map(t=>t.name),
      indexed:!b.indexError,tree:b.nodes.filter(n=>!n.directory).map(n=>n.path).sort()};
  },N);
  assert.deepEqual(result.paths,updated?[J,extra].sort():[J]);
  assert.deepEqual(result.rgba,updated?[0,0,255,255]:[255,0,0,255]);
  assert.deepEqual(result.hits,updated?[N]:[]);
  assert.deepEqual(result.tree,(updated?[J,N,K,extra]:[J,N,K]).sort());
  const data=updated?V.N甲:F[N];
  assert.equal(result.body,source(data));
  assert.equal(result.disk,data.toString());
  assert.equal(result.saved,result.disk);
  assert.ok(result.indexed);
  assert.equal(result.flags?.star,true);
  assert.equal(result.flags.tags.length,1);
  assert.deepEqual(result.labels,["本地标签"]);
  return result;
}
await openCase(build,"SY03.6-refresh",async ctx=>{
  await settle(ctx);
  const a=await ctx.connect(),b=await ctx.connect("B");
  let cache;
  const expected={...F,[N]:V.N甲,[P]:V.blue,[extra]:link};
  await runDesktop(async page=>{
    const events=await connectPage(page,a);
    await open(page,N);
    await page.waitForFunction(()=>window.lab.b.indexStatus.startsWith("已索引")||window.lab.b.indexStatus.includes("已索引"));
    await page.evaluate(async()=>{
      const {w,b}=window.lab,node=w.active.node;
      await b.organize("tag",{name:"本地标签",color:"#476389"});
      await b.organize("assign",{node,tags:[b.prefs.tags[0].id]});
      await b.organize("star",{node});
    });
    const initial=await inspect(page,false);
    ctx.save("initial-view",initial);
    writeFileSync(ctx.dir("B/"+N),V.N甲);
    writeFileSync(ctx.dir("B/"+P),V.blue);
    put(ctx.dir("B"),extra,link);
    await send(b,{[N]:"upload",[P]:"upload",[extra]:"upload"});
    assert.deepEqual((await act(page,"preview")).items,{[N]:"download",[P]:"download",[extra]:"download"});
    chmodSync(cache,0o444);
    try{
      await fail(page,"confirm","rescan",updates);
      assert.ok(await page.evaluate(()=>window.lab.b.indexError));
      await fail(page,"preview","rescan");
    }finally{chmodSync(cache,0o644);}
    const before=await ctx.snapshot("index-failed");
    await act(page,"retryScan");
    const after=await inspect(page,true);
    assert.notEqual(after.handle,initial.handle);
    assert.deepEqual(events,["preview","confirm"]);
    assert.deepEqual(await ctx.snapshot("index-rebuilt"),before);
    ctx.save("rebuilt-view",{after,events});
    verify(ctx,expected);
  },{
    replacedImage,
    prepare:async dir=>{cache=join(dir,"workspace-a/index-v1/snapshot");await prepare(ctx)(dir);},
    afterRestart:async page=>{
      await connectPage(page,a);
      const reloaded=await inspect(page,true);
      ctx.save("reopened",reloaded);
      assert.equal(await page.evaluate(()=>window.lab.w.channel(window.lab.w.active).flush("auto")),true);
      verify(ctx,expected);
    },
  });
  await settle(ctx,a,b);verify(ctx,expected);
});
console.log("SY03 save queue, stale edits, index retry and restart OK");
