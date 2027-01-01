// REF06.4. Append only to fresh P libraries. Measure the rendered count and
// first clickable row. Verify the complete ordered graph outside timed paths.
import assert from "node:assert/strict";
import {join,resolve,posix} from "node:path";
import {createHash} from "node:crypto";
import {readFileSync,appendFileSync} from "node:fs";
import {runDesktop} from "../desktop.mjs";
import {generate,manifest} from "../m2/fixtures.mjs";
import {register} from "../m2/stage24.mjs";
const pad=i=>String(i).padStart(4,"0");
const names=Array.from({length:1000},(_,i)=>"组"+pad(Math.floor(i/50))+"/"+pad(i)+".md");
const digest=list=>createHash("sha256").update(JSON.stringify(list)).digest("hex");
const graph=names.map((name,i)=>{
  const links=Array.from({length:10},(_,j)=>names[(i+j+1)%1000]);
  if(i)links.push(names[0]);
  if(i<100)links.push(null);
  return links;
});
const all=graph.flat();
assert.deepEqual([all.filter(Boolean).length,all.filter(x=>!x).length,all.filter(x=>x===names[0]).length],[10999,100,1009]);
const hash=digest(graph);
assert.equal(hash,"3e730b885e88f0930a92a6efaf1849fc83003455a71992a416a9f86f14a5a118");
console.log("expected",hash);
const stats=[];
for(let round=0;round<=5;round++){
  const dir=join(generate(resolve(".m0-test"),["P"]),"P");
  const base=manifest(dir).digest;
  for(const [i,name] of names.entries()){
    const path=join(dir,name);
    assert.doesNotMatch(readFileSync(path,"utf8"),/\[\[|(?<!!)\[[^\]]*\]\(/);
    const extra=graph[i].map((s,j)=>"["+(i && j===10?"额外":"引用")+"]("+(s?posix.relative(posix.dirname(name),s):"不存在.md")+")");
    appendFileSync(path,"\n"+extra.join("\n")+"\n");
  }
  const before=manifest(dir).digest;
  await runDesktop(async p=>{
    const times=await p.evaluate(async names=>{
      const el=s=>document.querySelector(s),clock=()=>performance.now();
      const ready=async condition=>{
        const end=clock()+50000;
        while(!condition()){
          if(clock()>end)throw Error("超时 "+condition);
          await new Promise(requestAnimationFrame);
        }
      };
      const core=window.__TAURI__.core;
      let tree,finished,saved;
      window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
        const v=await core.invoke(cmd,args,...rest);
        if(cmd==="scan_library")tree=v;
        if(cmd==="sync_index" && v.total===1000)finished=true;
        if(cmd==="library_io" && args.request.action==="save_document")saved=clock();
        return v;
      }};
      await ready(()=>el("#space"));
      el("#space").click();
      const menu=()=>[...document.querySelectorAll("#popup button")].find(b=>b.innerText.includes("工作区设置"));
      await ready(menu);menu().click();
      await ready(()=>el(".workspaceName"));
      const start=clock();
      el(".workspaceName").click();
      await ready(()=>tree && el("#list .directory") && !el("#layout[inert]"));
      el("#list .directory").click();
      const file=i=>el('#list [title="'+names[i]+'"]');
      const open=async i=>{
        await ready(()=>file(i));file(i).click();
        await ready(()=>el('#editor:not([inert]) .bookPath[title="'+names[i]+'"]'));
      };
      await open(0);
      const {epoch}=tree;
      window.measureTree=tree;
      const count=()=>el("[data-group=in] h4 small")?.innerText;
      const full=()=>count()==="999 篇 · 1009 处" && el("[data-group=in] button[data-place]");
      el("#showRefs").click();
      await ready(()=>full() && finished);
      const first=clock()-start;
      el("#refClose").click();await ready(()=>!el("#references"));
      const t=clock();el("#showRefs").click();await ready(full);
      const hot=clock()-t;
      el("#editor [data-view=sv]").click();await ready(()=>el("#editor textarea.vditor-sv")?.clientHeight);
      const q=clock();el('#editor [title="插入笔记链接"]').click();
      await ready(()=>el("#linkChooser [role=option]"));
      const field=el("#linkChooser input");
      field.value=names[579];field.dispatchEvent(new Event("input",{bubbles:true}));
      await ready(()=>document.querySelectorAll("#linkChooser [role=option]").length===1 && el("#linkChooser [role=option]").innerText.includes(names[579]));
      const query=clock()-q;
      el('#linkChooser [title="取消"]').click();
      const call=core.invoke;
      const request=await call("begin_index",{epoch});
      const job=call("sync_index",{epoch,request,force:true}).catch(String);
      const stop=clock();
      await call("index_progress",{epoch,request,cancel:true});
      if(!String(await job).includes("取消"))throw Error("未取消");
      await open(1);
      const cancel=clock()-stop;
      el("#editor [data-view=sv]").click();await ready(()=>el("#editor textarea.vditor-sv")?.clientHeight);
      const source=el("#editor textarea.vditor-sv");
      source.focus();source.value=source.value.replace("[额外](0000.md)\n","");
      source.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"deleteContentBackward"}));
      await ready(()=>saved);
      await open(0);
      await ready(()=>count()==="998 篇 · 1008 处");
      return {first,hot,query,cancel,update:clock()-saved};
    },names);
    // The editor replaces the initial relative URL with the verified local
    // resource. Require a decoded fixture before allowing that request to abort.
    await p.waitForFunction(()=>Array.from(document.querySelectorAll("#editor img"))
      .some(img=>img.naturalWidth===128 && img.naturalHeight===128 && img.currentSrc.startsWith("blob:")));
    const actual=await p.evaluate(async names=>{
      const {nodes,epoch}=window.measureTree;
      const paths=new Map(nodes.map(n=>[n.id,n.path])),ids=new Map(nodes.map(n=>[n.path,n.id]));
      const rows=[];
      for(let start=0;start<names.length;start+=20){
        rows.push(...await Promise.all(names.slice(start,start+20).map(async path=>{
          const data=await window.__TAURI__.core.invoke("reference",{epoch,requestData:{action:"panel",id:ids.get(path),limit:0}});
          return data.outgoing.map(o=>o.issue?null:paths.get(o.target));
        })));
      }
      return rows;
    },names);
    const updated=structuredClone(graph);updated[1].splice(10,1);
    assert.deepEqual(actual,updated);
    console.log(round,{base,before,after:digest(actual),...times});
    if(round)stats.push(times);
  },{benchmark:true,replacedImage:"http://tauri.localhost/0000.png",prepare:d=>register(d,{perf:dir})});
}
for(const [name,limit] of Object.entries({first:30000,hot:300,query:300,update:2000,cancel:2000})){
  const data=stats.map(r=>r[name]).sort((a,b)=>a-b);
  console.log(name,"median",data[2],"max",data[4]);
  if(data[name==="cancel"?4:2]>limit)process.exitCode=1;
}
