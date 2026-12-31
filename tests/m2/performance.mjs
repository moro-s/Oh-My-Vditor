// V04. One warm-up, five fresh profiles. Use a release build.
import {runDesktop} from "../desktop.mjs";
import {generate,manifest} from "./fixtures.mjs";
import {register} from "./stage24.mjs";
import {join,resolve} from "node:path";
import {readFile,writeFile} from "node:fs/promises";
import assert from "node:assert/strict";
const dir=join(generate(resolve(".m0-test"),["P"]),"P");
const hash=manifest(dir).digest;
const target=join(dir,"组0000/0000.md"),original=await readFile(target,"utf8");
const path=i=>"组"+String(Math.floor(i/50)).padStart(4,"0")+"/"+String(i).padStart(4,"0")+".md";
const stats=[];
console.log("P",hash);
for(let round=0;round<6;round++){
  await writeFile(target,original);
  assert.equal(manifest(dir).digest,hash);
  await runDesktop(async p=>{
    const times=await p.evaluate(async()=>{
      const ready=async condition=>{
        const limit=performance.now()+45000;
        while(!condition()){
          if(performance.now()>limit)throw Error("等待超时 "+condition+" "+document.querySelector("#notice")?.innerText);
          await new Promise(requestAnimationFrame);
        }
      };
      const core=window.__TAURI__.core;
      let epoch,finished;
      window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
        const result=await core.invoke(cmd,args,...rest);
        if(cmd==="scan_library")epoch=result.epoch;
        if(cmd==="sync_index" && result.total===1000)finished=performance.now();
        return result;
      }};
      const el=s=>document.querySelector(s);
      el("#space").click();
      const entry=()=>[...document.querySelectorAll("#popup button")].find(e=>e.innerText.includes("工作区设置"));
      await ready(entry);entry().click();
      await ready(()=>el(".workspaceName"));
      const start=performance.now();
      el(".workspaceName").click();
      await ready(()=>epoch && el("#list [data-folder] .directory") && !el("#layout[inert]"));
      el("#list .directory").click();
      await ready(()=>el("#list .document"));
      el("#list .document").click();
      await ready(()=>el("#editor .bookPath") && el("#editor [data-view=sv]"));
      const tree=performance.now()-start;
      await ready(()=>finished);
      const result={tree,index:finished-start,epoch};
      const input=el("#search");
      window.queryP=async(query,count)=>{
        const t=performance.now();
        input.value=query;input.dispatchEvent(new Event("input",{bubbles:true}));
        await ready(()=>count?document.querySelectorAll(".bookHit").length===count:el("#list .empty")?.innerText.includes("未找到"));
        return [performance.now()-t,[...document.querySelectorAll(".bookHit")].map(b=>b.title).sort()];
      };
      return result;
    });
    const epoch=times.epoch;delete times.epoch;
    const check=async(name,q,expected)=>{
      const [elapsed,hits]=await p.evaluate(([q,n])=>window.queryP(q,n),[q,expected.length]);
      assert.deepEqual(hits,expected);
      times[name]=elapsed;
    };
    await check("common","公共词会议纪要",Array.from({length:100},(_,i)=>path(i*10)));
    await check("unique","唯一标记0579",[path(579)]);
    await check("none","无此关键词",[]);
    await p.locator("#search").fill("");
    await p.locator("#editor [data-view=sv]").click();
    await p.locator("#editor textarea.vditor-sv").waitFor();
    times.cancel=await p.evaluate(async epoch=>{
      const call=window.__TAURI__.core.invoke;
      const request=await call("begin_index",{epoch});
      const job=call("sync_index",{epoch,request,force:true}).catch(String);
      const t=performance.now();
      await call("index_progress",{epoch,request,cancel:true});
      if(!String(await job).includes("取消"))throw Error("未取消");
      return performance.now()-t;
    },epoch);
    const text=original.replace("唯一标记0000","保存新增0000");
    const start=await p.evaluate(async({text,epoch})=>{
      const call=window.__TAURI__.core.invoke;
      const request=await call("begin_index",{epoch});
      window.buildP=call("sync_index",{epoch,request,force:true}).catch(String);
      const el=document.querySelector("#editor textarea.vditor-sv");
      el.focus();el.value=text;el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));
      return performance.now();
    },{text,epoch});
    await p.locator(".current .dot").waitFor();
    await p.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
    times.auto=await p.evaluate(()=>performance.now())-start;
    await check("updated","保存新增0000",[path(0)]);
    assert.equal(await readFile(target,"utf8"),text);
    await p.evaluate(()=>window.buildP);
    console.log(round,JSON.stringify(times));if(round)stats.push(times);
  },{benchmark:true,prepare:d=>register(d,{perf:dir})});
}
let ok=true;
for(const [name,limit] of Object.entries({tree:2000,index:30000,common:300,unique:300,none:300,updated:2000,cancel:2000,auto:3000})){
  const data=stats.map(r=>r[name]).sort((a,b)=>a-b);
  const pass=data[["cancel","auto"].includes(name)?4:2]<=limit;
  console.log(name,"median",Math.round(data[2]),"max",Math.round(data[4]),pass);
  ok&&=pass;
}
if(!ok)process.exitCode=1;
