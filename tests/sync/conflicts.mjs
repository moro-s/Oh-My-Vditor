// Independent byte expectations. No library path, endpoint or credential arguments.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,renameSync,unlinkSync,readdirSync} from "node:fs";
import {inflateSync} from "node:zlib";
import {compile,openCase,settle} from "./harness.mjs";
import {F,N,J,K,P,T,variants as V,put,hash,expected,frozen} from "./fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,pick} from "../m2/stage24.mjs";
import {pdf} from "../m2/fixtures.mjs";

const {files,digest,variants}=frozen();
assert.deepEqual(expected(),{files,digest,variants});
const build=compile();
process.env.M0_TEST_EXE=build.regular;

// Reopen the converged library in a normal build. Check the renderer and
// native backlink resolver independently of the sync projection.
async function inspect(ctx,target,rgb,incoming=1){
  const before=await ctx.snapshot("before-view");
  await runDesktop(async(page,context)=>{
    const external=[];
    const check=name=>{
      const url=new URL(name);
      if(["http:","https:"].includes(url.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(url.origin))external.push(url.hostname);
    };
    context.on("request",req=>check(req.url()));
    for(const name of await page.evaluate(()=>performance.getEntriesByType("resource").map(e=>e.name)))check(name);
    await pick(page);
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
      const canvas=document.createElement("canvas").getContext("2d");
      canvas.drawImage(document.querySelector("#editor .vditor-preview img"),0,0);
      return {links,pixel:[...canvas.getImageData(0,0,1,1).data]};
    },target);
    assert.deepEqual(external,[]);
    ctx.save("view-"+incoming,{...result,external});
    assert.deepEqual(result.links,incoming?[[J,target,"# 会议"]]:[]);
    assert.deepEqual(result.pixel,[...rgb,255]);
  },{prepare:dir=>register(dir,{a:ctx.dir("A")}),replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/});
  assert.deepEqual(await ctx.snapshot("after-view"),before);
}
const read=(ctx,path)=>readFileSync(ctx.dir(path));
const change=(ctx,path,value)=>{
  writeFileSync(ctx.dir(path),value);
  assert.deepEqual(read(ctx,path),value);
};
const sync=async(c,deletes=[])=>c.fill(await c.preview(),undefined,undefined,{updates:true,confirm_deletes:deletes});
const review=async(c,options={},err)=>{
  const {ok:{token}}=await c.preview();
  return (await c.call({action:"review",token,options},err)).ok;
};
const apply=(c,{token,review:r},err,fault,custom={})=>c.call({
  action:"resolve",token,edits:Object.keys(r.edits),confirm_deletes:r.deletes,fault,...custom
},err);
const keep={decisions:{[N]:"keep_local"},picks:{[J+"@"+F[J].indexOf("项目")]:"local"}};
async function conflict(ctx,b){
  change(ctx,"A/"+N,V.N甲);
  change(ctx,"B/"+N,V.N乙);
  await sync(b);
  assert.deepEqual(read(ctx,"R/"+N),V.N乙);
}
const run=(id,fn)=>openCase(build,id,async ctx=>{
  await settle(ctx);
  await fn(ctx,await ctx.connect(),await ctx.connect("B"));
});
async function finish(ctx,a,b,files,deletes=[]){
  await sync(b,deletes);
  const final=await settle(ctx,a,b);
  for(const side of ["A","B","R"]){
    assert.deepEqual(Object.keys(final[side]).sort(),Object.keys(files).sort());
    for(const [p,value] of Object.entries(files))assert.deepEqual(read(ctx,side+"/"+p),value,p);
  }
  return final;
}
function backup(ctx,path,bytes,skip){
  const key=readdirSync(ctx.dir("PA")).find(k=>{
    if(k===skip+".backup"||!k.endsWith(".backup"))return false;
    const intent=JSON.parse(read(ctx,"PA/"+k.replace(".backup",".intent")));
    return intent.path===path && hash(read(ctx,"PA/"+k))===hash(bytes);
  });
  assert.ok(key,path);
  const original=read(ctx,"PA/"+key);
  assert.deepEqual(original,bytes);
  put(ctx.dir("evidence"),"restored/"+key,original);
  assert.deepEqual(read(ctx,"evidence/restored/"+key),bytes);
  return key.split(".")[0];
}

await run("SY04.1-resume",async(ctx,a,b)=>{
  await conflict(ctx,b);
  const first=(await review(a,keep)).review.copies[N].path;
  assert.match(first,/^项目 甲\/会议 \(冲突-远端-[0-9a-f]{8}\)\.md$/);
  // Equal bytes alone must not let a new operation claim an unrelated file.
  put(ctx.dir("A"),first,V.N乙);
  const before=await ctx.snapshot("occupied");
  const v=await review(a,keep);
  const copy=first.replace(".md","-2.md");
  assert.equal(v.review.copies[N].path,copy);
  assert.deepEqual(await ctx.snapshot("preview"),before);
  await apply(a,v,"after-copy","after_copy");
  const failed=await ctx.snapshot("interrupted");
  assert.deepEqual(failed.PA["verified-R.json"],before.PA["verified-R.json"]);
  for(const side of ["A","R"]){
    assert.deepEqual(failed[side][N],before[side][N]);
    assert.deepEqual(read(ctx,side+"/"+copy),V.N乙);
  }
  await a.close();
  a=await ctx.connect();
  const retry=await review(a,keep);
  assert.deepEqual(retry.review.copies,v.review.copies);
  await ctx.snapshot("restart");
  await apply(a,retry);
  const final=await finish(ctx,a,b,{...F,[N]:V.N甲,[first]:V.N乙,[copy]:V.N乙});
  assert.deepEqual(final.A[first],before.A[first]);
  for(const side of ["A","R"])assert.deepEqual(final[side][copy],failed[side][copy]);
});

await run("SY04.2-merge",async(ctx,a,b)=>{
  await conflict(ctx,b);
  const options={decisions:{[N]:{merge:V.N合.toString().slice(1).replaceAll("\r\n","\n")}}};
  const before=await ctx.snapshot("inputs");
  const info=(await review(a,options)).review.conflicts[N];
  assert.deepEqual([info.local,info.remote,info.merged].map(t=>Buffer.from(t)),[V.N甲,V.N乙,V.N合]);
  await a.call({action:"cancel"});
  assert.deepEqual(await ctx.snapshot("cancelled"),before);
  const v=await review(a,options);
  change(ctx,"B/"+N,F[N]);
  await sync(b);
  const drift=await ctx.snapshot("remote-change");
  await apply(a,v,"stale");
  assert.deepEqual(await ctx.snapshot("blocked"),drift);
  await a.close();
  change(ctx,"B/"+N,V.N乙);
  await sync(b);
  a=await ctx.connect();
  await apply(a,await review(a,options));
  backup(ctx,N,V.N甲);backup(ctx,N,V.N乙);
  await finish(ctx,a,b,{...F,[N]:V.N合});
});

const encoded=name=>name.replaceAll(" ","%20").replaceAll("(","%28").replaceAll(")","%29");
const pixel=bytes=>[...inflateSync(bytes.subarray(41,41+bytes.readUInt32BE(33)))];
const D="_attachments/报告.pdf";
await run("SY04.3-assets",async(ctx,a,b)=>{
  const local=Buffer.from(pdf()),remote=Buffer.from(pdf().replace("100 100","200 200"));
  const note=v=>Buffer.from(v+"\r\n[报告](../_attachments/报告.pdf)");
  for(const [side,img,doc,txt,v] of [["A",V.blue,local,"甲\n",V.N甲],["B",V.green,remote,"乙\n",V.N乙]]){
    change(ctx,side+"/"+P,img);
    change(ctx,side+"/"+T,Buffer.from(txt));
    put(ctx.dir(side),D,doc);
    change(ctx,side+"/"+N,note(v));
  }
  await sync(b);
  const options={...keep,decisions:{...keep.decisions,[P]:"keep_local",[T]:"keep_local",[D]:"keep_local"}};
  const before=await ctx.snapshot("conflicting");
  await review(a,{decisions:{[D]:{merge:"no"}}},"decision");
  const v=await review(a,options);
  const copies=Object.fromEntries(Object.entries(v.review.copies).map(([p,c])=>[p,c.path]));
  let text=note(V.N乙).toString();
  const files={...F,[N]:note(V.N甲),[P]:V.blue,[T]:Buffer.from("甲\n"),[D]:local};
  for(const [p,original] of [[P,V.green],[D,remote],[T,Buffer.from("乙\n")]]){
    assert.equal(v.review.conflicts[p].versions.remote.kind,"attachment");
    assert.equal(v.review.conflicts[p].remote,undefined);
    files[copies[p]]=original;
    text=text.replace("../"+p,"../"+encoded(copies[p]));
  }
  files[copies[N]]=Buffer.from(text);
  const ids=Object.keys(v.review.edits);
  assert.equal(ids.length,3);
  await apply(a,v,"confirm-links",undefined,{edits:ids.slice(1)});
  assert.deepEqual(await ctx.snapshot("partial-confirmation"),before);
  await apply(a,await review(a,options),"before-commit","note_commit");
  const failed=await ctx.snapshot("asset-copies-only");
  for(const side of ["A","R"])for(const p of [N,P,T,D])assert.deepEqual(failed[side][p],before[side][p]);
  const retry=await review(a,options);
  assert.deepEqual(retry.review.copies,v.review.copies);
  await apply(a,retry);
  await finish(ctx,a,b,files);
  await inspect(ctx,N,[0,0,255]);
  await inspect(ctx,copies[N],[0,255,0],0);
  for(const side of ["A","B","R"]){
    assert.deepEqual(pixel(read(ctx,side+"/"+P)),[0,0,0,255,255]);
    assert.deepEqual(pixel(read(ctx,side+"/"+copies[P])),[0,0,255,0,255]);
  }
});

await run("SY04.3-ambiguous",async(ctx,a,b)=>{
  change(ctx,"A/"+P,V.blue);
  change(ctx,"B/"+P,V.green);
  await sync(b);
  const options={decisions:{[P]:"keep_remote"}};
  const before=await ctx.snapshot("two-sources");
  const blocked=await review(a,options);
  const key=N+"@"+F[N].indexOf("../_attachments");
  assert.deepEqual(blocked.review.pending,[key]);
  await apply(a,blocked,"pending");
  assert.deepEqual(await ctx.snapshot("pending"),before);
  const v=await review(a,{...options,picks:{[key]:"local"}});
  const copy=v.review.copies[P].path;
  assert.match(copy,/冲突-本机-/);
  await apply(a,v);
  await finish(ctx,a,b,{...F,[P]:V.green,[copy]:V.blue,[N]:Buffer.from(F[N].toString().replace(P,encoded(copy)))});
});

for(const path of [K,T])await run("SY04.4-"+(path===K?"note":"attachment"),async(ctx,a,b)=>{
  unlinkSync(ctx.dir("A/"+path));
  if(path===T){
    const blocked=await review(a);
    assert.deepEqual(blocked.review.pending,["referenced:"+T]);
    await apply(a,blocked,"pending");
    assert.deepEqual(read(ctx,"R/"+T),F[T]);
    // Explicit document edit, never delete or rewrite the reference implicitly.
    change(ctx,"A/"+N,Buffer.from(F[N].toString().split("\r\n[附件]")[0]));
  }
  const before=await ctx.snapshot("delete-input");
  const preview=await review(a);
  assert.deepEqual(preview.review.deletes,[path]);
  await a.call({action:"cancel"});
  assert.deepEqual(before,await ctx.snapshot("cancelled"));
  await apply(a,await review(a),"confirm-deletion",undefined,{confirm_deletes:[]});
  assert.deepEqual(before,await ctx.snapshot("refused"));
  let failedOp;
  if(path===K){
    await apply(a,await review(a),"before-commit","before_commit");
    failedOp=backup(ctx,path,F[path]);
    const blocked=await ctx.snapshot("backed-up-before-commit");
    assert.deepEqual(blocked.R,before.R);
    assert.deepEqual(blocked.PA["verified-R.json"],before.PA["verified-R.json"]);
  }
  await apply(a,await review(a));
  const op=backup(ctx,path,F[path],failedOp);
  await apply(b,await review(b));
  const removed=await ctx.snapshot("deleted");
  for(const side of ["A","B","R"])assert.ok(!removed[side][path]);
  const restore=async err=>a.call({action:"restore",token:(await a.preview()).ok.token,backup:op},err);
  await restore();
  assert.deepEqual(read(ctx,"A/"+path),F[path]);
  await restore("restore-target");
  const again=await a.preview();
  assert.equal(again.ok.plan.steps.find(s=>s.path===path).reason,"added_local");
  await a.fill(again);
  if(path===T){
    change(ctx,"A/"+N,F[N]);
    await sync(a);
  }
  await finish(ctx,a,b,F);
});

async function removeMeeting(ctx,b){
  unlinkSync(ctx.dir("B/"+N));
  const pending=await review(b);
  assert.deepEqual(pending.review.pending,["referenced:"+N]);
  await b.fill(await b.preview(),"referenced",undefined,{confirm_deletes:[N]});
  const issue=J+"@"+F[J].indexOf("项目")+" → "+N;
  assert.deepEqual(pending.review.broken,[issue]);
  await apply(b,await review(b,{acknowledge_broken:[issue]}));
}
await run("SY04.5-modified",async(ctx,a,b)=>{
  change(ctx,"A/"+N,V.N甲);
  await removeMeeting(ctx,b);
  const before=await ctx.snapshot("deleted-vs-modified");
  const pending=await review(a);
  assert.deepEqual(pending.review.pending,["preserve:"+N]);
  await apply(a,pending,"pending");
  assert.deepEqual(await ctx.snapshot("refused"),before);
  await apply(a,await review(a,{decisions:{[N]:"preserve"}}));
  await finish(ctx,a,b,{...F,[N]:V.N甲});
  await inspect(ctx,N,[255,0,0]);
});

const dup="项目 甲/同摘要.md";
for(const recorded of [true,false])for(const move of [true,false]){
  const kind=(move?"move":"rename")+(recorded?"-recorded":"-explicit");
  await run("SY04.5-"+kind,async(ctx,a,b)=>{
    const target=move?"会议.md":"项目 甲/新会议.md";
    put(ctx.dir("A"),dup,F[N]);
    if(recorded)renameSync(ctx.dir("A/"+N),ctx.dir("A/"+target));
    else{
      put(ctx.dir("A"),target,F[N]);
      unlinkSync(ctx.dir("A/"+N));
    }
    await removeMeeting(ctx,b);
    const before=await ctx.snapshot("ambiguous");
    const initial=await a.preview();
    assert.deepEqual(initial.ok.items,{[N]:"align",[target]:"upload",[dup]:"upload"});
    const pending=await review(a);
    assert.deepEqual(pending.review.risks,[N]);
    assert.deepEqual(pending.review.moves,{});
    assert.deepEqual(pending.review.pending,["referenced:"+N]);
    await apply(a,pending,"pending");
    await review(a,{recorded:{[N]:dup}},"move-record");
    if(!recorded)await review(a,{recorded:{[N]:target}},"move-record");
    assert.deepEqual(await ctx.snapshot("blocked"),before);
    const v=await review(a,{[recorded?"recorded":"moves"]:{[N]:target}});
    assert.deepEqual(v.review.moves,{[N]:target});
    assert.equal(Object.keys(v.review.edits).length,move?3:1);
    await apply(a,v);
    const files={...F,[dup]:F[N],[target]:move?Buffer.from(F[N].toString().replaceAll("../","")):F[N],
      [J]:Buffer.from("[去会议]("+encoded(target)+"#会议)\n")};
    delete files[N];
    await finish(ctx,a,b,files);
    await inspect(ctx,target,[255,0,0]);
  });
}

await run("SY04.6-dependencies",async(ctx,a,b)=>{
  const target="归档/会议.md",image="_attachments/新图.png";
  put(ctx.dir("A"),image,V.green);
  renameSync(ctx.dir("A/"+N),ctx.dir("A/"+target));
  const text=Buffer.from(F[N].toString().replace(P,image));
  change(ctx,"A/"+target,text);
  unlinkSync(ctx.dir("A/"+P));
  const options={recorded:{[N]:target}};
  const before=await ctx.snapshot("dependencies");
  const v=await review(a,options);
  assert.deepEqual(v.review.order.slice(0,3),[image,target,J]);
  assert.deepEqual(v.review.order.slice(3).sort(),[P,N].sort());
  assert.deepEqual(await ctx.snapshot("preview"),before);
  await apply(a,v,"before-commit","attachment_commit");
  const first=await ctx.snapshot("image-failed");
  assert.deepEqual(first.R,before.R);
  await apply(a,await review(a,options),"before-commit","note_commit");
  const second=await ctx.snapshot("note-failed");
  assert.deepEqual(read(ctx,"R/"+image),V.green);
  assert.deepEqual(second.R,{...before.R,[image]:second.R[image]});
  for(const failed of [first,second]){
    assert.deepEqual(failed.PA["verified-R.json"],before.PA["verified-R.json"]);
    assert.deepEqual(failed.A,before.A);
    assert.deepEqual(failed.B,before.B);
  }
  await a.close();
  a=await ctx.connect();
  await ctx.snapshot("restart");
  await apply(a,await review(a,options));
  await apply(b,await review(b));
  const files={...F,[target]:text,[image]:V.green,[J]:Buffer.from("[去会议](归档/会议.md#会议)\n")};
  delete files[P];delete files[N];
  const final=await finish(ctx,a,b,files);
  assert.deepEqual(final.R[image],second.R[image]);
  backup(ctx,P,F[P]);backup(ctx,N,F[N]);
  await inspect(ctx,target,[0,255,0]);
});
console.log("SY04.1–SY04.6 OK");
