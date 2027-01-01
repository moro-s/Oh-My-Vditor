// Physical Windows display check. Never change the user's display settings.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {compile} from "./harness.mjs";
import {drive,bind,start,idle,wait} from "./ui-driver.mjs";
import {pick,select} from "../m2/stage24.mjs";
import {put} from "./fixtures.mjs";
import {unlinkSync} from "node:fs";

function display(pid){
  const ps=`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class NativeDisplay {
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr w);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr w,int mode);
}
'@
[void][NativeDisplay]::SetThreadDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms
$w=(Get-Process -Id ${pid}).MainWindowHandle
[void][NativeDisplay]::ShowWindowAsync($w,3)
Start-Sleep -Milliseconds 500
$b=[Windows.Forms.Screen]::FromHandle($w).Bounds
@($b.Width,$b.Height,[NativeDisplay]::GetDpiForWindow($w))|ConvertTo-Json -Compress`;
  return JSON.parse(execFileSync("powershell.exe",["-NoProfile","-Command",ps],{windowsHide:true,encoding:"utf8"}));
}
const paths=Array.from({length:9},(_,i)=>"中文资料与系统设计".repeat(5)+"-"+i+".md");
await drive(compile(),"SY06.display",ctx=>{
  for(const path of paths)put(ctx.dir("A"),path,("## "+path+"\n\n内容\n\n").repeat(38));
},async({p,pid,ctx,c})=>{
  const native=display(pid);
  console.log("physical",native);
  assert.ok(["1280,720,96","1920,1080,144"].includes(native.join(",")),"Check physical resolution and Windows scaling");
  await pick(p);await bind(p);
  await p.evaluate(()=>{space.prefs.wrapTabs=true;space.options.mode="sv";});
  for(const path of paths)await select(p,path);
  const src=p.locator("#editor textarea.vditor-sv");
  const snapshot=()=>src.evaluate(el=>[el.value,el.scrollTop,document.querySelector("#editor").scrollTop]);
  const stats=[];
  const until=fn=>p.waitForFunction(fn,null,{timeout:900000});
  for(const compact of [false,true])for(const light of [false,true]){
    await p.evaluate(([compact,light])=>Object.assign(space.prefs,{compact,light}),[compact,light]);
    await src.evaluate(el=>{el.scrollTop=140;document.querySelector("#editor").scrollTop=140;});
    await p.waitForTimeout(250);
    const before=await snapshot();assert.ok(before[1]||before[2]);
    const tabs=await p.locator("#documents").evaluate(el=>{
      const first=el.firstElementChild;
      return {columns:[...el.children].filter(t=>t.offsetTop===first.offsetTop).length,
        scroll:getComputedStyle(el).scrollbarWidth,overflow:el.scrollWidth-el.clientWidth};
    });
    console.log("tabs",tabs);
    assert.ok(tabs.columns>=2&&tabs.scroll==="none"&&tabs.overflow<=1);
    await p.locator("#tabStrip").screenshot({path:ctx.dir("evidence/tabs-"+compact+"-"+light+".png")});
    c.signal=({event})=>event==="listing"?"offline":undefined;
    await start(p,false,"failed");c.signal=()=>{};
    const check=async()=>{
      const info=await p.evaluate(()=>{
        const box=document.querySelector("#syncDialog");
        const buttons=[...box.querySelectorAll(".foot button")].map(el=>{
          const r=el.getBoundingClientRect();
          return [el.textContent.trim(),r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el];
        });
        return {buttons,rows:document.querySelector("#documents").offsetHeight/document.querySelector(".docTab").offsetHeight,
          viewport:[innerWidth,innerHeight,devicePixelRatio],overflow:box.scrollWidth-box.clientWidth};
      });
      console.log(compact,light,info);
      assert.ok(info.rows>=2&&info.overflow<=1&&info.buttons.length&&info.buttons.every(v=>v[1]));
      stats.push({compact,light,...info});
    };
    await check();
    if(!compact&&!light){await p.bringToFront();console.log("READY Windows",pid);}
    await until(()=>panel.stage==="preview"&&!panel.working);
    await wait(p,"preview");
    await check();
    assert.deepEqual((await p.locator("#syncDialog .path").allTextContents()).sort(),paths.toSorted());
    await p.keyboard.press("Tab");
    assert.ok(await p.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle!=="none"));
    await p.locator("#syncDialog").screenshot({path:ctx.dir("evidence/window-"+compact+"-"+light+".png")});
    await until(()=>!panel.visible);await idle(p);
    assert.deepEqual(await snapshot(),before);
    console.log("completed",compact,light);
  }
  assert.equal(c.events.includes("confirm"),false);
  ctx.save("physical",{native,stats});
  for(const path of paths)unlinkSync(ctx.dir("A/"+path));
});
