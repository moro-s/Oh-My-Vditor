import test from "node:test";
import assert from "node:assert/strict";
import { saveChannel } from "../web/saving.ts";
import { encode, unpack } from "../web/markdown.js";
import { readFileSync } from "node:fs";

function harness(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const d = { text: "原稿", saved: "原稿", delay: 2000, writes: [], drafts: [] };
  const channel = saveChannel(async kind => {
    if (kind === "checkpoint") d.drafts.push(d.text);
    else if (d.text !== d.saved && (kind !== "auto" || d.delay)) {
      const snapshot = d.text;
      d.writes.push(snapshot);
      await d.pause;
      d.saved = snapshot;
    }
    return true;
  }, () => d.delay);
  return Object.assign(d, channel, {
    edit(text) { d.text = text; channel.changed(); },
    tick(ms) { t.mock.timers.tick(ms); return channel.settled(); },
  });
}

test("S01–03: idle reset, immediate save, no duplicate write, manual mode", async t => {
  const d = harness(t);
  await d.flush("save");
  d.edit("甲");
  await d.tick(1500);
  d.edit("乙");
  await d.tick(1999);
  assert.deepEqual(d.writes, []);
  await d.tick(1);
  assert.deepEqual(d.writes, ["乙"]);
  d.edit("丙");
  await Promise.all([d.flush("save"), d.flush("save")]);
  await d.tick(3000);
  d.delay = 0;
  d.edit("丁");
  await d.tick(3000);
  await d.flush();
  assert.deepEqual(d.writes, ["乙","丙"]);
  assert.deepEqual(d.drafts, ["甲","乙","丁"]);
  await d.flush("save");
  assert.equal(d.saved, "丁");
});

test("S07: one outstanding write, latest edit or undo wins", async t => {
  const d = harness(t);
  for (const last of ["第三版","原稿"]) {
    d.saved = "原稿";
    d.writes = [];
    const {promise, resolve} = Promise.withResolvers();
    d.pause = promise;
    d.edit("第一版");
    void d.flush();
    await Promise.resolve();
    d.edit("第二版");
    void d.flush();
    d.edit(last);
    void d.flush();
    assert.deepEqual(d.writes, ["第一版"]);
    resolve();
    await d.settled();
    assert.deepEqual(d.writes, ["第一版",last]);
    assert.equal(d.saved, last);
  }
});

test("R01: continuous typing has a checkpoint deadline", async t => {
  const d = harness(t);
  for(let i=0;i<20;i++) { d.edit(String(i)); await d.tick(500); }
  assert.deepEqual(d.drafts, ["19"]);
  assert.deepEqual(d.writes, []);
});

test("F01: edit exactly one word with BOM, LF/CRLF, mixed endings and 0–2 final breaks", () => {
  const sample = readFileSync("samples/demo.md","utf8").trimEnd().replaceAll("\r\n","\n");
  for (const bom of ["","\uFEFF"]) for (const eol of ["\n","\r\n"]) for (const count of [0,1,2]) {
    const text = bom + sample.replaceAll("\n",eol) + eol.repeat(count);
    for (const input of [text,text.replace(/\r?\n/,eol==="\n"?"\r\n":"\n")]) {
      const doc=unpack(input);
      assert.equal(encode(doc,doc.source.replace("下周","周五")),input.replace("下周","周五"));
    }
  }
});
// Test the same orchestration used by Vue, with a deterministic picker.
test("S04/S05 first save, cancel, failed save-as, export and binding changes",async t=>{
  const calls=[];
  let selected=null;
  globalThis.window={__TAURI__:{core:{async invoke(cmd,args){
    calls.push([cmd,args]);
    if(cmd==="save_copy"){
      if(selected==="existing") throw Error("文件已存在");
      return selected && {name:selected,handle:selected,key:selected,text:args.text};
    }
    if(cmd==="checkpoint") return 123;
  }}}};
  const {persistence}=await import("../web/persistence.ts");
  const n={name:"新建",key:"key",draftKey:"id",saved:"",draft:{text:"未保存"},revision:1,epoch:0};
  const channel=persistence(n,()=>2000,()=>false,()=>{});
  t.after(()=>{channel.cancel();delete globalThis.window;});
  await channel.flush();
  assert.deepEqual(calls.map(c=>c[0]),["checkpoint"]);
  assert.equal(await channel.flush("save"),false);
  assert.equal(n.handle,undefined);
  assert.equal(n.draft.text,"未保存");
  selected="甲.md";
  assert.equal(await channel.flush("save"),true);
  assert.equal(n.handle,selected);
  n.draft.text="第一版";
  await channel.flush("save");
  assert.equal(n.saved,"第一版");
  n.draft.text="第二版";
  selected="副本.md";
  await channel.flush("export");
  assert.equal(n.handle,"甲.md");
  assert.equal(n.saved,"第一版");
  selected="existing";
  assert.equal(await channel.flush("saveAs"),false);
  assert.equal(n.handle,"甲.md");
  selected="乙.md";
  await channel.flush("saveAs");
  n.draft.text="第三版";
  await channel.flush("save");
  assert.deepEqual(calls.filter(c=>c[0]==="save_document").map(c=>c[1]),[
    {handle:"甲.md",text:"第一版"},{handle:"乙.md",text:"第三版"}]);
  assert.equal(n.saved,"第三版");
});
test("S07/R05: a delayed real persistence acknowledgement preserves edits and queues save-as",async t=>{
  const writes=[],drafts=new Map();
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  const picking=Promise.withResolvers(), picked=Promise.withResolvers();
  globalThis.window={__TAURI__:{core:{async invoke(cmd,args){
    if(cmd==="checkpoint") {
      drafts.set(args.key,args.text);
      return 1;
    }
    if(cmd==="discard_draft") drafts.delete(args.key);
    if(cmd==="save_document"){
      writes.push(args);
      started.resolve();
      await resume.promise;
    }
    if(cmd==="save_copy") {
      picking.resolve(args);
      await picked.promise;
      return {handle:"乙",key:"乙",name:"乙",text:args.text};
    }
  }}}};
  const {persistence}=await import("../web/persistence.ts?inflight");
  const n={name:"甲",key:"甲",handle:"甲",draftKey:"id",saved:"原稿",draft:{text:"第一版"},revision:1,epoch:0};
  const channel=persistence(n,()=>2000,()=>false,()=>{});
  t.after(()=>{channel.cancel();delete globalThis.window;});
  const save=channel.flush();
  await started.promise;
  n.draft.text="第二版";
  n.revision++;
  const copying=channel.flush("saveAs");
  assert.equal(n.writing,true);
  assert.equal(drafts.get("id"),"第一版");
  resume.resolve();
  assert.equal(await save,false);
  assert.equal((await picking.promise).text,"第二版");
  assert.equal(drafts.get("id"),"第二版");
  n.draft.text="第三版";
  n.revision++;
  picked.resolve();
  await copying;
  assert.equal(n.saved,"第二版");
  assert.equal(n.draft.text,"第三版");
  assert.equal(drafts.get(n.draftKey),"第三版");
  await channel.flush("save");
  assert.deepEqual(writes,[{handle:"甲",text:"第一版"},{handle:"乙",text:"第三版"}]);
  assert.equal(drafts.size,0);
});
test("S04/S05: native picker substitute on disk preserves links, originals and existing files",async t=>{
  const {mkdtemp,readFile,writeFile,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const root=await mkdtemp(join(tmpdir(),"omv-picker-"));
  const disk=name=>readFile(join(root,name),"utf8");
  const original="原稿 [链接](./相对路径.md)";
  const next=original+" 修改";
  await writeFile(join(root,"原稿.md"),original);
  await writeFile(join(root,"重名.md"),"不覆盖");
  let chosen;
  const picks=[];
  globalThis.window={__TAURI__:{core:{async invoke(cmd,args){
    if(cmd==="checkpoint") return Date.now();
    if(cmd==="save_copy") {
      picks.push(chosen);
      if(!chosen) return null;
      await writeFile(join(root,chosen),args.text,{flag:"wx"});
      return {name:chosen,handle:chosen,key:chosen,text:await disk(chosen)};
    }
    if(cmd==="save_document") await writeFile(join(root,args.handle),args.text);
  }}}};
  t.after(async()=>{delete globalThis.window;await rm(root,{recursive:true,force:true});});
  const {persistence, status}=await import("../web/persistence.ts?paths");
  for(const name of ["样例.md","新建.md","原稿.md"]){
    const bound=name==="原稿.md";
    const n={key:name,handle:bound?name:undefined,name,draftKey:name,saved:bound?original:"",
      draft:{text:next},revision:1,epoch:0,ready:true};
    const c=persistence(n,()=>0,()=>false,()=>{});
    await c.flush();
    if(bound){
      chosen="导出.md";
      assert.equal(await c.flush("export"),true);
      assert.match(status(n),/未保存/);
      assert.equal(n.handle,"原稿.md");
      assert.equal(await disk(chosen),next);
    }
    chosen=null;
    assert.equal(await c.flush(bound?"saveAs":"save"),false);
    assert.equal(n.draft.text,next);
    chosen="重名.md";
    assert.equal(await c.flush(bound?"saveAs":"save"),false);
    assert.equal(await disk(chosen),"不覆盖");
    assert.equal(n.handle,bound?name:undefined);
    chosen="新路径 "+name;
    assert.equal(await c.flush(bound?"saveAs":"save"),true);
    assert.equal(await disk(chosen),next);
    n.draft.text=next+" 续写";
    n.revision++;
    await c.flush("save");
    assert.equal(await disk(chosen),next+" 续写");
    assert.equal(await disk("原稿.md"),original);
    if(bound) assert.equal(await disk("导出.md"),next);
    c.cancel();
  }
  assert.equal(picks.length,10);
});

test("M2.2: workspace copies keep the original handle, draft and scoped save target",async t=>{
  const calls=[];
  let cancel=true;
  globalThis.window={__TAURI__:{core:{async invoke(cmd,args){
    calls.push([cmd,args]);
    if(cmd==="save_copy")return cancel ? null : {name:"副本.md",text:args.text};
    assert.equal(cmd,"library_io");
    if(args.request.action==="checkpoint")return 123;
  }}}};
  const {persistence,status}=await import("../web/persistence.ts?workspace");
  const n={node:"node",scope:"epoch",key:"doc",handle:"handle",name:"报告.md",draftKey:"draft",
    saved:"原稿",draft:{text:"新稿"},ready:true,revision:1};
  const channel=persistence(n,()=>0,()=>false,()=>{});
  t.after(()=>{channel.cancel();delete globalThis.window;});
  await channel.flush("checkpoint");
  assert.equal(await channel.flush("saveAs"),false);
  cancel=false;
  for(const op of ["saveAs","export"]){
    assert.equal(await channel.flush(op),true);
    assert.deepEqual(calls.at(-1),["save_copy",{text:"新稿",bind:false}]);
    assert.equal(n.saved,"原稿");
    assert.equal(n.checkpoint,"新稿");
    assert.match(status(n),/未保存/);
  }
  assert.equal(await channel.flush("save"),true);
  assert.deepEqual(calls.at(-2),["library_io",{epoch:"epoch",
    request:{action:"save_document",node:"node",handle:"handle",text:"新稿"}}]);
  assert.equal(n.checkpoint,undefined);
  assert.equal(n.saved,"新稿");
});
