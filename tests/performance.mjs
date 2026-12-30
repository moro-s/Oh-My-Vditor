// Compare the same WebView2 startup + Markdown import path without timing
// a human file picker. Disk save latency is measured separately on M1.
import { runDesktop } from "./desktop.mjs";
import { prepareSession } from "./session.mjs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const candidate=process.env.M0_TEST_EXE, baseline=process.env.M05_BASELINE;
if(!baseline || !candidate) throw Error("Set M05_BASELINE and M0_TEST_EXE to the two optimized executables");
const sample=(await readFile("samples/demo.md","utf8")).split("|")[0].trim().replaceAll("\r\n","\n");
function generate(count){
  const sentence=sample.split("\n").at(-1);
  const row=[sentence,...Array(30).fill(sentence.replaceAll("*",""))].join(" ");
  const lines=Array.from({length:count},(_,i)=>(i+1)+" "+row);
  lines.splice(Math.floor(count/2),0,"定位中段");
  return "# 长文开始\n\n"+lines.join("\n\n")+"\n\n文档结束";
}
const medium=generate(Math.round(70000/generate(100).length*100));
let count=1200, large=generate(count);
while(Buffer.byteLength(large)>1048576) large=generate(--count);
while(Buffer.byteLength(generate(count+1))<=1048576) large=generate(++count);
large=large.replace("文档结束","x".repeat(1048576-Buffer.byteLength(large))+"文档结束");
function peak(pid){
  const ps='$all=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PeakWorkingSetSize;'+
    '$ids=@('+pid+');for($i=0;$i -lt 5;$i++){$ids+=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|ForEach-Object {$_.ProcessId})};'+
    '($all|Where-Object {$_.ProcessId -in $ids}|Measure-Object PeakWorkingSetSize -Sum).Sum';
  return Math.round(Number(execFileSync("powershell.exe",["-NoProfile","-Command",ps],{windowsHide:true,encoding:"utf8"}).trim())/1024);
}
const results=[];
for(const text of [medium,large]) console.log("fixture",text.length,Buffer.byteLength(text),createHash("sha256").update(text).digest("hex"));
for(let i=0;i<6;i++){
  for(const [version,exe] of [["M0.5",baseline],["M1",candidate]]) {
    process.env.M0_TEST_EXE=exe;
    await runDesktop(async(page,context,pid,startup)=>{
      const item={version,iteration:i,startup};
      for(const [name,text] of [["medium",medium],["large",large]]) {
        await page.route("**/demo.md",r=>r.fulfill({body:text,contentType:"text/plain"}),{times:1});
        const start=performance.now();
        await page.reload();
        await page.waitForFunction(()=>document.querySelector("#state")?.innerText==="无待保存修改" &&
          document.querySelector("#editor .vditor-ir pre[contenteditable=true]")?.textContent.includes("定位中段"));
        item[name]=Math.round(performance.now()-start);
      }
      item.peakMiB=peak(pid);
      console.log(JSON.stringify(item));
      if(i) results.push(item);
    },{benchmark:true});
  }
  let path;
  process.env.M0_TEST_EXE=candidate;
  await runDesktop(async page=>{
    const next=large.replace("定位中段","修改中段");
    const el=page.locator("#editor textarea.vditor-sv");
    console.log("1MiB: selecting middle token");
    await el.evaluate(node=>{
      const index=node.value.indexOf("定位中段");
      if(index<0) throw Error("missing marker");
      node.focus();
      node.setSelectionRange(index,index+4);
    });
    console.log("1MiB: replacing middle token");
    await page.keyboard.insertText("修改中段");
    await page.locator(".current .dot").waitFor();
    console.log("1MiB: saving");
    const start=performance.now();
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
    const save=Math.round(performance.now()-start);
    assert.ok(await readFile(path,"utf8")===next);
    console.log("save ms",save);
    if(i) results.at(-1).save=save;
  },{benchmark:true,prepare:async dir=>{
    path=join(dir,"long.md");
    await prepareSession(dir,[{path,text:large}]);
  }});
}
for(const metric of ["startup","medium","large","peakMiB","save"]) {
  for(const version of ["M0.5","M1"]) {
    const data=results.filter(r=>r.version===version).map(r=>r[metric]).filter(Number.isFinite).sort((a,b)=>a-b);
    if(data.length) console.log(metric,version,"median",data[2],"max",data[4]);
  }
}
