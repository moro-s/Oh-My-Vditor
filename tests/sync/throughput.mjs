import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,renameSync} from "node:fs";
import {compile} from "./harness.mjs";
import {drive,bind,button,close,start} from "./ui-driver.mjs";
import {pick} from "../m2/stage24.mjs";
import {sample} from "./performance.mjs";
import {put,inventory,content,frozen,hash} from "./fixtures.mjs";

const build=compile(),runs=[];
const elapsed=start=>Math.round(performance.now()-start);
const peak=(pid,worker)=>Number(execFileSync("powershell.exe",["-NoProfile","-Command",`
  $all=Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId,PeakWorkingSetSize
  $ids=@(${pid},${worker})
  for($i=0;$i -lt 5;$i++){$ids+=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|ForEach-Object {$_.ProcessId})}
  ($all|Where-Object {$_.ProcessId -in $ids}|Measure-Object PeakWorkingSetSize -Sum).Sum
`],{encoding:"utf8",windowsHide:true}).trim())/1024;
for(let iteration=0;iteration<=5;iteration++){
  const approve=[],files=new Map();
  const stats={iteration};
  await drive(build,"SY07.3-"+iteration,ctx=>{
    for(const name of ["项目 甲","_attachments","_resources","归档","索引.markdown"])
      renameSync(ctx.dir("A/"+name),ctx.dir("held-"+name));
    const lib=sample((path,data)=>{put(ctx.dir("A"),path,data);files.set(path,Buffer.from(data));});
    assert.equal(lib.digest,frozen().performance);
    approve.push(...lib.approve);
    stats.bytes=[...files.values()].reduce((sum,b)=>sum+b.length,0);
    console.log("fixture",stats.bytes,lib.digest);
  },async({ctx,p,c,pid})=>{
    p.setDefaultTimeout(1200000);
    const bytes=(side,k)=>readFileSync(ctx.dir(side+"/"+k));
    const verify=async side=>{
      const rows=await inventory(ctx.dir(side));
      assert.equal(Object.keys(rows).length,files.size);
      for(const [key,data] of files){
        assert.equal(rows[key].sha256,hash(data),key);
        assert.ok(bytes(side,key).equals(data),key);
      }
      return rows;
    };
    const preview=async expected=>{
      const t=performance.now();
      await start(p);
      await p.locator("#syncDialog .foot .primary:enabled").waitFor();
      const ms=elapsed(t);
      console.log("preview",expected.length,ms);
      assert.deepEqual(c.preview.ok.items,Object.fromEntries(expected.map(k=>[k,"upload"])));
      assert.equal(c.preview.ok.plan.transfer_bytes,expected.reduce((sum,k)=>sum+files.get(k).length,0));
      return ms;
    };
    const commit=async n=>{
      const t=performance.now();
      await button(p,n?"确认同步":"完成核对");
      await p.waitForFunction(()=>!panel.working);
      const ms=elapsed(t);
      console.log("commit",ms,c.result?.counts,c.result?.error);
      assert.equal(await p.evaluate(()=>panel.stage),"complete");
      for(const k of ["verified","attempts"])assert.equal(c.result.counts[k]-c.preview.counts[k],n);
      return ms;
    };
    await pick(p);await bind(p);
    const first=await verify("A");
    stats.full=await preview([...files.keys()]);
    assert.deepEqual(content(c.preview.ok.local.files),content(first));
    stats.transfer=await commit(1300);
    stats.peakMiB=peak(pid,c.worker);
    assert.ok(stats.peakMiB>0);
    await close(p);
    assert.deepEqual(await verify("A"),first);
    const original=await verify("R");
    const note=[...files.keys()].find(k=>k.endsWith(".md")),txt="_resources/0.txt";
    for(const key of [note,txt]){
      const next=Buffer.concat([files.get(key),Buffer.from("修改")]);
      files.set(key,next);writeFileSync(ctx.dir("A/"+key),next);
    }
    stats.incremental=await preview([note,txt]);
    await commit(2);await close(p);
    const before=await verify("R");
    const unchanged={...before};
    for(const path of [note,txt])unchanged[path]=original[path];
    assert.deepEqual(unchanged,original);
    const baseline=await verify("A");
    const t=performance.now();
    await preview([]);await commit(0);
    stats.empty=elapsed(t);
    await close(p);
    assert.deepEqual(await verify("A"),baseline);
    assert.deepEqual(await verify("R"),before);
    ctx.save("measure",stats);
    console.log("measured",JSON.stringify(stats));
  },{initial:false,finish:false,approve});
  if(iteration)runs.push(stats);
}
const summary={};
for(const name of ["full","transfer","peakMiB","incremental","empty"]){
  const samples=runs.map(row=>row[name]).sort((a,b)=>a-b);
  summary[name]=samples[2];console.log(name,"median",samples[2],"max",samples[4]);
}
assert.ok(summary.full<=30000&&summary.incremental<=5000&&summary.empty<=5000);
