// DAV07.3. New profile, credentials, A, B and HTTPS collection per round.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,renameSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
process.env.OMV_DAV07??="DAV07.cancel,DAV07.size-";
const {desktop,preview,confirm,expect,suite}=await import("./workspace.mjs");
import {sample} from "../sync/performance.mjs";
import {put,content,frozen,hash,K,N,variants} from "../sync/fixtures.mjs";
import {button,close,state} from "../sync/ui-driver.mjs";
import {select} from "../m2/stage24.mjs";

const elapsed=start=>Math.ceil(performance.now()-start);
function peak(pid){
  assert.ok(Number.isInteger(pid));
  return Number(execFileSync("pwsh.exe",["-NoProfile","-Command",
    "$p=Get-CimInstance Win32_Process;$ids=@("+pid+");for($i=0;$i -lt 6;$i++){$ids+=@($p|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|ForEach-Object {$_.ProcessId})};($p|Where-Object {$_.ProcessId -in $ids}|Measure-Object PeakWorkingSetSize -Sum).Sum"
  ],{windowsHide:true,encoding:"utf8"}))/1024;
}
async function responsiveness({p,root,fault,remote,third,trace}){
  await select(p,K);
  await p.evaluate(()=>{space.options.auto=true;space.options.delay=1;});
  const src=p.locator("#editor textarea.vditor-sv");
  for(const method of ["PROPFIND","GET","PUT"]){
    if(method==="GET"){
      await third("replace",N,variants.N甲);
      await delay(2100);
    }
    if(method==="PUT")writeFileSync(root("A/"+N),variants.N乙);
    if(method!=="PROPFIND")await preview(p);
    await fault("hold",method,method==="PROPFIND"?"":N);
    if(method==="PROPFIND")await p.locator("#sync").click();
    else await button(p,"确认同步");
    const held=await remote({wait:true});
    assert.equal(held.events.at(-1)[5],"hold");
    try{
      let saved;
      if(method==="PUT"){
        await button(p,"继续编辑当前笔记");
        const t=performance.now();
        await src.fill("独立本机修改\n");
        while(readFileSync(root("A/"+K),"utf8")!=="独立本机修改\n"){
          assert.ok(elapsed(t)<3000,"automatic save delayed");
          await delay(20);
        }
        saved=elapsed(t);
        assert.equal(held.files[K].sha256,hash(Buffer.from("- [ ] 核对\n")));
      }
      const start=performance.now();
      await button(p,"取消");
      await p.waitForFunction(()=>panel.stopping||!panel.working);
      const cancel=elapsed(start);
      trace.push({method,cancel,saved,held:held.events.at(-1)});
      console.log(method,"cancel ms",cancel,"save ms",saved);
      assert.ok(cancel<=2000);
    }finally{await fault("off","unused","");}
    await expect(p,"failed",method==="PUT"?"unknown-result":"cancelled");
    if(method==="PUT"){
      await button(p,"查看结果");await button(p,"复核提交结果");
      await expect(p,"preview");
      assert.deepEqual(await p.evaluate(()=>panel.view.items),{[N]:"upload",[K]:"upload"});
      await confirm(p);
    }
    await close(p);
    if(method==="GET"){await preview(p);await confirm(p);await close(p);}
  }
}

const rounds=[];
await suite(async()=>{
  await desktop("DAV07.cancel",responsiveness);
  for(let iteration=0;iteration<=5;iteration++){
    const expected=new Map();
    const prepare=({root})=>{
      for(const key of ["项目 甲","_attachments","_resources","归档","索引.markdown"])
        renameSync(root("A/"+key),root("held-"+key));
      const lib=sample((path,data)=>{expected.set(path,Buffer.from(data));put(root("A"),path,data);});
      assert.equal(lib.digest,frozen().performance);
      assert.equal(lib.approve.length,200);
    };
    await desktop("DAV07.size-"+iteration,async({p,pid,root,local,remote,connect,trace})=>{
      p.setDefaultTimeout(120000);
      const stats={iteration,requests:{}};
      const save=()=>writeFileSync(root("evidence/round.json"),JSON.stringify(stats,null,2));
      let offset=(await remote()).events.length;
      async function observe(label,puts){
        const result=await remote();
        const rows=result.events.slice(offset);offset=result.events.length;
        const count={requests:rows.length,sent:0,received:0};
        for(const [method,,status,sent,received] of rows){
          count[method]=(count[method]??0)+1;
          count.sent+=sent;count.received+=received;
          if(method==="PUT")assert.ok([201,204].includes(status));
        }
        assert.equal(count.PUT??0,puts);
        assert.equal(count.DELETE??0,0);
        stats.requests[label]=count;save();
        return result;
      }
      async function verify(label){
        const r=await remote(),a=await local("A"),b=await local("B");
        for(const [path,bytes] of expected){
          assert.equal(r.files[path].sha256,hash(bytes));
          for(const side of ["A","B"])assert.ok(readFileSync(root(side+"/"+path)).equals(bytes));
        }
        assert.deepEqual(content(a),content(r.files));assert.deepEqual(content(b),content(r.files));
        writeFileSync(root("evidence/"+label+".json"),JSON.stringify({a,b,r:r.files}));
        return {a,b,r:r.files};
      }
      async function commit(n){
        const t=performance.now();
        await button(p,n?"确认同步":"完成核对");
        await p.waitForFunction(()=>!panel.working,null,{timeout:14400000});
        const ms=elapsed(t),s=await state(p);
        assert.deepEqual([s.stage,s.count,s.error],["complete",n,""]);
        await close(p);
        return ms;
      }
      const b=await connect("B");
      const first=performance.now();
      const limited=await preview(p);
      assert.equal(Object.keys(limited).length,1100);
      assert.ok(!Object.keys(limited).some(k=>k.endsWith(".png")));
      await button(p,"纳入笔记引用的同目录图片并重新比较");
      await expect(p,"preview");
      await p.locator("#syncDialog .foot .primary:enabled").waitFor();
      stats.full=elapsed(first);
      assert.deepEqual(await p.evaluate(()=>[panel.view.plan.steps.length,panel.view.plan.transfer_bytes]),[1300,27893000]);
      await observe("preview",0);
      console.log("full preview",iteration,stats.full,root("evidence"));
      stats.upload=await commit(1300);console.log("upload",stats.upload);save();stats.uploadPeak=peak(pid);
      await observe("upload",1300);
      const download=performance.now();
      const v=await b.call({action:"preview",images:true});
      assert.equal(v.error,undefined);assert.equal(v.plan.steps.length,1300);
      assert.equal((await b.confirm(v)).verified,1300);
      stats.download=elapsed(download);console.log("download",stats.download);save();stats.downloadPeak=peak(b.pid);
      assert.ok(stats.uploadPeak>0&&stats.downloadPeak>0);
      await observe("download",0);
      const baseline=await verify("full");
      const modified=[[...expected.keys()].find(k=>k.endsWith(".md")),"_resources/0.txt"];
      for(const path of modified){
        const next=Buffer.concat([expected.get(path),Buffer.from("修改")]);
        expected.set(path,next);writeFileSync(root("A/"+path),next);
      }
      // A manually opened preferences dialog can obscure the sync button during
      // the long independent download. Close it only on this disposable page.
      const prefs=p.locator("dialog.preferences[open]");
      if(await prefs.isVisible()){
        trace.push({beforeDelta:"preferences open"});
        await prefs.locator(".caption [title=关闭]").click();
        await prefs.waitFor({state:"detached"});
      }
      const t=performance.now();
      const delta=await preview(p);
      stats.incremental=elapsed(t);
      assert.deepEqual(delta,Object.fromEntries(modified.map(k=>[k,"upload"])));
      await observe("deltaPreview",0);await commit(2);await observe("deltaUpload",2);
      assert.equal((await b.sync()).verified,2);await observe("deltaDownload",0);
      const changed=await verify("incremental");
      for(const path of expected.keys())if(!modified.includes(path))assert.deepEqual(changed.r[path],baseline.r[path]);
      for(let i=0;i<2;i++){
        const start=performance.now();assert.deepEqual(await preview(p),{});await commit(0);
        if(i===0)stats.empty=elapsed(start);
        assert.equal((await b.sync()).verified,0);
      }
      await observe("empty",0);
      assert.deepEqual(await verify("empty"),changed);
      trace.push(stats);save();console.log("measured",JSON.stringify(stats));
      if(iteration)rounds.push(stats);
    },{fresh:true,prepare});
  }
});
if(rounds.length===5){
  const summary={};
  for(const key of ["full","incremental","empty","upload","download","uploadPeak","downloadPeak"]){
    const samples=rounds.map(r=>r[key]).sort((a,b)=>a-b);
    summary[key]={median:samples[2],max:samples[4]};
  }
  console.log("summary",JSON.stringify(summary));
  assert.ok(summary.full.median<=30000&&summary.incremental.median<=5000&&summary.empty.median<=5000);
}
