// Only the desktop runner can supply a transport. The WebView never chooses roots,
// worker arguments, grants or fault injection. All data here belongs to this fixture.
import assert from "node:assert/strict";
import {runDesktop} from "../desktop.mjs";
import {register,menu,click} from "../m2/stage24.mjs";
import {openCase,settle} from "./harness.mjs";
import {readFileSync} from "node:fs";

export const state=p=>p.evaluate(()=>{
  const s=window.panel;
  return {stage:s.stage,count:s.count,info:s.info,error:s.error,status:s.status};
});
export const idle=p=>p.waitForFunction(()=>!window.panel.working&&!window.space.busy);
export const wait=(p,stage)=>p.waitForFunction(stage=>window.panel.visible&&window.panel.stage===stage&&!window.panel.working,stage);
export const button=(p,label)=>click(p,"#syncDialog",label);
export async function start(p,viaMenu=false,stage="preview"){
  if(viaMenu){await p.locator("#menus button").first().click();await menu(p,"同步");}
  else await p.locator("#sync").click();
  await wait(p,stage);
}
export async function close(p){
  await p.keyboard.press("Escape");
  await p.locator("#syncDialog").waitFor({state:"detached"});
  await idle(p);
}
export async function prefs(p){
  await p.locator("#syncStatus").click();
  await p.locator("#syncPrefs").waitFor();
}
export async function bind(p,name="模拟端 R"){
  await prefs(p);
  await p.locator("#syncPrefs select").selectOption({label:name||"仅本地"});
  await click(p,"#syncPrefs",name?"确认切换":"断开绑定");
  await p.waitForFunction(endpoint=>!window.panel.working&&window.panel.info.endpoint===endpoint,name);
  await p.keyboard.press("Escape");
  await p.locator(".preferences").waitFor({state:"detached"});
}
export function drive(build,id,prepare,test,{privateData=false,initial=true,finish=true,approve=[]}={}){
  process.env.M0_TEST_EXE=build.regular;
  return openCase(build,id,async ctx=>{
    if(initial)await settle(ctx);
    const b=await ctx.connect("B");
    await prepare(ctx,b);
    let a,seen=false,view,review,actionToken,serial=0;
    const c={events:[],progress:[],requestCount:0,signal:()=>{},snapshot:ctx.snapshot};
    const external=[];
    await runDesktop(async(p,context,pid)=>{
      const check=raw=>{
        const u=new URL(raw);
        if(/^https?:$/.test(u.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(u.origin))external.push(u.hostname);
      };
      context.on("request",req=>check(req.url()));
      for(const url of await p.evaluate(()=>performance.getEntriesByType("resource").map(r=>r.name)))check(url);
      await p.exposeFunction("testTransport",async(method,args,seq)=>{
        assert.ok(["bind","preview","review","cancel","confirm"].includes(method));
        c.events.push(method);
        if(method==="bind"){
          const endpoint=new Map([["模拟端 R","R"],["模拟端 R2","R2"],["",""]]).get(args);
          assert.notEqual(endpoint,undefined);
          if(a){await a.close();a=null;}
          view=review=actionToken=undefined;
          if(endpoint){a=await ctx.connect("A",endpoint,seen);c.worker=a.pid;seen=true;}
          return {};
        }
        assert.ok(a);
        const request=async data=>{
          c.requestCount++;
          return a.call(data,null,async event=>{
            const n=event.event==="between"?event.index:0;
            if(n)c.progress.push(n);
            const out=await c.signal(event,seq);
            if(out)return out;
            return await p.evaluate(([seq,n])=>window.notify(seq,n),[seq,n])?"continue":"cancel";
          });
        };
        if(method==="cancel"){
          await request({action:"cancel"});
          view=review=actionToken=undefined;
          return {};
        }
        if(method==="preview"){
          const r=await request({action:"preview",fault:"interactive",approve});
          if(r.error)return {error:c.faultText||r.error};
          view=r;review=undefined;actionToken=r.ok.token;
          const {items,plan,writable,progress,local,remote}=r.ok;
          c.preview=r;
          return {token:String(++serial),items,plan,writable,progress,local:{skipped:local.skipped},remote:{skipped:remote.skipped}};
        }
        assert.ok(view&&actionToken);
        if(method==="review"){
          const r=await request({action:"review",token:actionToken,options:args});
          if(r.error)return {error:r.error};
          actionToken=r.ok.token;review=r.ok.review;
          return review;
        }
        assert.equal(String(serial),args.token);
        const {confirm_deletes,selected,edits}=args.selection;
        const result=await request(edits?{action:"resolve",token:actionToken,edits,confirm_deletes,fault:"interactive"}:
          {action:"fill",token:actionToken,updates:true,selected,confirm_deletes,fault:c.transferFault??"interactive"});
        actionToken=undefined;
        c.result=result;
        const verified=result.counts.verified-view.counts.verified;
        const downloads={};
        if(edits){
          for(const [path,file] of Object.entries(review.files)){
            if(file.content.sha256!==view.ok.local.files[path]?.sha256)downloads[path]=file.content.sha256;
          }
        }else for(const [i,step] of view.ok.plan.steps.entries()){
          if((!selected||selected.includes(i))&&step.action==="download")downloads[step.path]=step.expected.remote.sha256;
        }
        const refresh=!!edits||!!Object.keys(downloads).length||view.ok.plan.steps.some(st=>st.action==="delete_local");
        return {verified,downloads,refresh,error:result.error,remaining:result.ok?.remaining,last_success:result.ok?.last_success};
      });
      await p.evaluate(()=>{
        const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
        window.panel=stores.get("syncPanel");window.books=stores.get("books");window.space=stores.get("workspace");
        let seq=0,current;
        window.notify=(n,count)=>n===seq&&!!current&&current(count||panel.count);
        const send=async(method,args,progress)=>{
          current=progress;
          const r=await window.testTransport(method,args,++seq);
          if(r.error&&method!=="confirm")throw Error(r.error);
          return r;
        };
        panel.register("a",{
          endpoints:["模拟端 R","模拟端 R2"],
          bind:name=>send("bind",name),cancel:()=>send("cancel"),
          preview:progress=>send("preview",null,progress),
          review:opts=>send("review",opts),
          confirm:(token,selection,progress)=>send("confirm",{token,selection},progress)
        });
      });
      try{await test({p,ctx,c,b,pid});}
      catch(error){
        if(privateData)console.error("SY06 isolated check",error.name,error.stack.match(/ui\.mjs:\d+/)?.[0]);
        throw error;
      }
      assert.deepEqual(external,[]);
      ctx.save("events",{events:c.events,progress:c.progress,external});
    },{prepare:dir=>register(dir,{a:ctx.dir("A"),b:ctx.dir("B")}),privateData,
      replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/});
    if(a)await a.close();
    await b.close();
    if(finish)await settle(ctx);
    const counts=readFileSync(ctx.dir("evidence/requests.jsonl"),"utf8");
    assert.ok(!counts.includes(ctx.dir("A")));
  });
}
