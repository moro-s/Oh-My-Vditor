// Operator-only. No synthetic clicks, keyboard or composition in measured steps.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {K,variants as V,put,hash} from "../sync/fixtures.mjs";
import {setTimeout as delay} from "node:timers/promises";
import {select} from "../m2/stage24.mjs";
import {execFileSync} from "node:child_process";

const group=process.argv[2];
assert.ok(["entry","ime","100","150"].includes(group),"Select entry, ime, 100 or 150");
const {desktop,suite,preview,expect}=await import("./workspace.mjs");
const {writes}=await import("./transfer-fixture.mjs?workspace");

const until=(p,fn,arg=null)=>p.waitForFunction(fn,arg,{timeout:1800000});
async function prompt(p,text){
  await p.evaluate(text=>{
    const bar=document.querySelector("#operator");
    if(bar.matches(":popover-open"))bar.hidePopover();
    bar.textContent=text;
    bar.showPopover();
  },text);
  console.log(text);
}
async function begin({p,pid,root},title){
  await p.evaluate(()=>{
    const bar=document.createElement("button");
    bar.id="operator";bar.popover="manual";
    bar.style.cssText="position:fixed;inset:auto 0 0;margin:0;width:100%;font-size:15px;min-height:28px;line-height:1.4;background:#174da0;color:white;white-space:normal;border:0";
    document.body.append(bar);
    bar.onclick=e=>{
      if(!e.isTrusted)return;
      window.started=true;bar.style.pointerEvents="none";bar.tabIndex=-1;
    };
    window.operatorLog=[];
    for(const name of ["click","keydown","input","compositionstart","compositionend"]){
      window.addEventListener(name,e=>{
        // WebView2 can flag the end of a real IME session as untrusted.
        // Require trusted start and composition input in the same step instead.
        if(!e.isTrusted&&name!=="compositionend")return;
        if(name==="input"&&e.target.id==="mergeBody"&&e.inputType==="insertCompositionText"){
          operatorLog.push([name,e.inputType,e.isComposing]);
        }else if(name==="click"&&e.target.closest("button")){
          const b=e.target.closest("button");
          const where=b.id==="sync"?"sidebar":b.closest("#popup")&&b.innerText.trim()==="同步"?"menu":
            b.closest("#syncDialog")?"dialog":"other";
          operatorLog.push([name,where,e.detail]);
        }else if(name==="keydown"&&["Enter","Escape","Tab"].includes(e.key)){
          operatorLog.push([name,e.key,e.isComposing||e.keyCode===229]);
        }else if(name.startsWith("composition")&&e.target.id==="mergeBody"){
          operatorLog.push([name,!e.data,/\p{Script=Han}/u.test(e.data),e.isTrusted]);
        }
      },true);
    }
  });
  await prompt(p,"M4 · "+title+" · 点此开始验证（仅临时库）");
  await p.bringToFront();
  console.log("READY Windows",pid,root("evidence"));
  await until(p,()=>window.started);
}
async function record({p,trace,root},data){
  const events=await p.evaluate(()=>operatorLog.splice(0));
  trace.push({...data,events});
  writeFileSync(root("evidence/operator.json"),JSON.stringify(trace,null,2));
  console.log("recorded",data);
}
async function entrance(ctx,kind){
  const {p,remote}=ctx;
  const i=["single","local","readonly","writable"].indexOf(kind);
  if(!i)await begin(ctx,"同步入口");
  const label=["单文件","未配置的库","只读预览","可写预览"][i];
  const before=await remote();
  for(const menu of [false,true]){
    const step=i*2+1+Number(menu);
    const guide=step+"/8 · "+label+" · ";
    await prompt(p,guide+(menu?"点击左上角「文件」→「同步」":"点击左下角「同步」"));
    const target=menu?"menu":"sidebar";
    await until(p,t=>operatorLog.some(e=>e[0]==="click"&&e[1]===t),target);
    if(i<2){
      await until(p,()=>!!document.querySelector("#syncPrefs"));
      if(!i)await p.locator("#syncPrefs").getByText(/请先打开笔记库/).waitFor();
      else await p.locator("#dav").getByText("配置 WebDAV").waitFor();
      await prompt(p,guide+"核对"+(i?"配置 WebDAV":"请先打开笔记库")+"提示，按 Esc 关闭");
      await until(p,()=>!document.querySelector(".preferences"));
    }else{
      await until(p,()=>panel.visible&&panel.stage==="preview"&&!panel.working);
      assert.equal(await p.evaluate(()=>!!panel.view.writable),i===3);
      assert.equal(await p.locator("#syncDialog .foot .primary").count(),i===3?1:0);
      await prompt(p,guide+"核对上传 5 项，"+(i===2?"没有确认同步按钮":"可见确认同步按钮")+"，请点「取消」");
      await until(p,()=>!panel.visible&&!panel.working);
    }
    const focus=menu?"文件":"同步";
    await until(p,label=>document.activeElement?.textContent.trim()===label,focus);
    const after=await remote();
    if(i<2)assert.equal(after.http.length,0);
    else assert.ok(after.http.length>before.http.length);
    assert.deepEqual(writes(after),writes(before));
    await record(ctx,{step,kind,target,focus,requests:after.http.length-before.http.length,writes:0});
  }
  await prompt(p,i===3?"入口验证完成，正在清理临时绑定":"正在准备下一组，请勿操作 Windows 弹窗…");
}
if(group==="entry")await suite(()=>desktop("DAV06.entry",ctx=>entrance(ctx,"writable"),{fresh:true,entrance}));

if(group==="ime")await suite(()=>desktop("DAV06.ime",async ctx=>{
  const {p,root,third,remote}=ctx;
  writeFileSync(root("A/"+K),V.K甲);
  await third("replace",K,"- [ ] 远端待办\n");
  await delay(2100);
  const before=await remote();
  await begin(ctx,"差异与合并");
  const focus=sel=>until(p,s=>!!document.querySelector(s+":focus"),sel);
  const act=async(text,fn)=>{await prompt(p,text);await until(p,fn);};
  await act("1 · 鼠标点左下角「同步」",()=>panel.stage==="preview"&&panel.visible&&!panel.working);
  await act("2 · 鼠标点「查看差异」",()=>!!document.querySelector("#goBack"));
  await act("3 · 看两栏后点击「保留双方 · 本机为原件」",()=>!document.querySelector("#goBack")&&Object.keys(panel.review?.copies??{}).length===1&&!panel.working);
  await focus(".inspect");
  await act("4 · 核对副本路径，按 Esc 取消本次预览",()=>!panel.visible);
  await focus("#sync");
  assert.deepEqual(writes(await remote()),writes(before));
  await record(ctx,{step:"mouse",returned:true});
  await p.evaluate(()=>Object.assign(space.prefs,{compact:true,light:true}));
  await act("5 · 按 Enter 重新打开预览",()=>panel.stage==="preview"&&panel.visible&&!panel.working);
  await focus(".inspect");
  await act("6 · 按 Enter 查看差异",()=>!!document.querySelector("#goBack:focus"));
  await act("7 · 按 Tab 到「手动合并」",()=>document.activeElement.innerText.trim()==="手动合并");
  await act("8 · 按 Enter 开始合并",()=>!!document.querySelector("#mergeBody:focus"));
  await record(ctx,{step:"keyboard",focus:true});
  const area=p.locator("#mergeBody");
  const original=await area.inputValue();
  const ime=async(text,kind)=>{
    await act(text,()=>operatorLog.some(e=>e[0]==="compositionend"));
    await delay(300);
    assert.equal(await area.count(),1);
    const events=await p.evaluate(()=>operatorLog);
    assert.ok(events.some(e=>e[0]==="compositionstart"));
    assert.ok(events.some(e=>e[0]==="input"&&e[1]==="insertCompositionText"));
    const value=await area.inputValue();
    if(kind==="escape")assert.equal(value,original);
    if(kind==="choose")assert.ok(events.some(e=>e[0]==="compositionend"&&e[2])&&value!==original);
    assert.deepEqual(writes(await remote()),writes(before));
    await record(ctx,{step:kind,stillEditing:true});
    return value;
  };
  await ime("9 · 微软拼音中文模式输入 xin，候选出现后只按一次 Esc，等提示","escape");
  const chosen=await ime("10 · 再输 xin，按空格选一个汉字，等提示","choose");
  const merged=await ime("11 · 再输 xin，候选出现后按一次 Enter，等提示","enter");
  assert.ok(merged.replace(/xin/i,"").includes(chosen.trim()));
  await act("12 · 现在按 Esc，检查是否询问放弃",()=>!!document.querySelector("#continueEdit:focus"));
  await act("13 · 按 Enter 继续编辑，核对刚才的文字",()=>!!document.querySelector("#mergeBody:focus"));
  assert.equal(await area.inputValue(),merged);
  await act("14 · 再按 Esc，检查放弃提示",()=>!!document.querySelector("#continueEdit:focus"));
  await act("15 · 鼠标点「放弃修改」",()=>!!document.querySelector(".inspect:focus"));
  assert.deepEqual((await remote()).files,before.files);
  await act("16 · 按 Esc 关闭预览",()=>!panel.visible);
  await focus("#sync");
  await record(ctx,{step:"discard",draftRetained:true,returned:true});
  await prompt(p,"人工操作完成，正在核对临时库，请勿操作…");
  assert.deepEqual(readFileSync(root("A/"+K)),V.K甲);
  await preview(p);
  const action=name=>p.locator("#syncDialog").getByRole("button",{name,exact:true}).click();
  await action("查看差异");await action("保留双方 · 本机为原件");
  await action("确认处理冲突");
  await until(p,()=>!panel.working);
  assert.ok(await p.evaluate(()=>["partial","complete"].includes(panel.stage)));
  await p.keyboard.press("Escape");
  await until(p,()=>!panel.visible);
  assert.equal((await remote()).files[K].sha256,hash(V.K甲));
}));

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

if(["100","150"].includes(group)){
  const expected=group==="100"?[1280,720,96]:[1920,1080,144];
  const paths=Array.from({length:9},(_,i)=>"中文资料与系统设计".repeat(5)+"-"+i+".md");
  await suite(()=>desktop("DAV06.screen"+group,async ctx=>{
    const {p,pid,fault,remote}=ctx;
    assert.deepEqual(display(pid),expected);
    await p.evaluate(()=>space.prefs.wrapTabs=true);
    for(const path of paths)await select(p,path);
    const before=await remote();
    await begin(ctx,"系统缩放 "+group+"%");
    let step=0;
    for(const compact of [false,true])for(const light of [false,true]){
      const native=display(pid);
      assert.deepEqual(native,expected);
      const label=++step+"/4 · "+(compact?"紧凑":"现代")+(light?"浅色":"深色");
      await p.evaluate(options=>Object.assign(space.prefs,options),{compact,light});
      await prompt(p,label+" · 准备中…");
      await fault("status-503","PROPFIND","");
      await p.locator("#sync").click();
      await expect(p,"failed","later");
      const metrics=async()=>{
        const m=await p.evaluate(()=>{
          const box=document.querySelector("#syncDialog");
          const buttons=[...box.querySelectorAll(".foot button")].map(el=>{
            const r=el.getBoundingClientRect();
            return [el.innerText.trim(),r.top>=0&&r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&
              el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))];
          });
          const rows=document.querySelector("#documents").offsetHeight/document.querySelector(".docTab").offsetHeight;
          return {buttons,rows,scale:devicePixelRatio,overflow:box.scrollWidth-box.clientWidth,
            dense:document.body.classList.contains("denseUI"),light:document.body.classList.contains("light")};
        });
        assert.ok(m.buttons.length&&m.buttons.every(b=>b[1])&&m.rows>=2&&m.overflow<=1,JSON.stringify(m));
        assert.deepEqual([m.dense,m.light],[compact,light]);
        assert.ok(Math.abs(m.scale-native[2]/96)<1e-5);
        return m;
      };
      const retry=await metrics();
      await prompt(p,label+" · 请点「重新比较」");
      await until(p,()=>panel.stage==="preview"&&!panel.working);
      const preview=await metrics();
      const visible=await p.locator("#syncDialog .step .path").evaluateAll(list=>
        list.map(el=>el.innerText.replace(el.querySelector("small")?.innerText??"","").trim()));
      for(const path of paths)assert.ok(visible.includes(path));
      await prompt(p,label+" · 看长路径和多行标签页，按一次 Tab 显示焦点");
      await until(p,()=>operatorLog.some(e=>e[1]==="Tab")&&document.activeElement.matches("#syncDialog :focus-visible"));
      const outline=await p.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle);
      assert.notEqual(outline,"none");
      await prompt(p,label+" · 核对焦点及确认、取消按钮，鼠标点击「取消」");
      await until(p,()=>!panel.visible&&!panel.working);
      assert.deepEqual(writes(await remote()),writes(before));
      await record(ctx,{step,compact,light,native,retry,preview,outline});
    }
    await prompt(p,"本档完成，正在清理测试窗口");
  },{fresh:true,prepare:({root})=>{
    for(const path of paths)put(root("A"),path,"## "+path+"\n\n测试正文\n");
  }}));
}
