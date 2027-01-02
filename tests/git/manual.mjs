// GT06.5/6, SY06.4. Only fixtures and initial focus are automated in operator steps.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {randomUUID} from "node:crypto";
import {readFileSync,writeFileSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {runDesktop} from "../desktop.mjs";
import {compile} from "../sync/harness.mjs";
import {register,pick,select} from "../m2/stage24.mjs";
import {F,N,K,J,variants,put} from "../sync/fixtures.mjs";
import {connect} from "./session.mjs";

const group=process.env.OMV_GT_MANUAL;
const resumeSubject=group==="push"&&process.env.OMV_GT_SUBJECT_FROM==="2";
assert.ok(["entry","push","merge"].includes(group));
const build=compile(),run=randomUUID(),steps=[];
const file=".m0-test/gt-manual-"+group+"-"+run+".json";
const evidence={run,group,build:build.info,steps,ok:false};
function persist(){writeFileSync(file,JSON.stringify(evidence,null,2)+"\n");}
const child=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py","transfer"],
  {stdio:["pipe","pipe","inherit"],windowsHide:true});
const exited=once(child,"exit"),lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
async function control(command){
  child.stdin.write(command+"\n");
  const row=await lines.next();
  if(row.done)throw Error("fixture exited");
  return JSON.parse(row.value);
}
const wait=(p,fn,arg=null)=>p.waitForFunction(fn,arg,{timeout:1200000});
const button=(p,text)=>p.locator("#gitPreview").getByRole("button",{name:text,exact:true});
async function say(p,text){
  await p.evaluate(text=>{
    const bar=document.getElementById("operator");
    if(bar.matches(":popover-open"))bar.hidePopover();
    bar.textContent=text;
    bar.showPopover();
  },text);
  console.log(text);
}
async function begin(p,title){
  await p.evaluate(()=>{
    const bar=document.createElement("button");
    bar.id="operator";bar.popover="manual";
    bar.style.cssText="position:fixed;inset:auto 0 0;margin:0;width:100%;font-size:15px;min-height:28px;line-height:1.4;background:#174da0;color:white;white-space:normal;border:0";
    document.body.append(bar);
    bar.onclick=e=>{
      if(!e.isTrusted)return;
      window.started=true;bar.style.pointerEvents="none";bar.tabIndex=-1;
    };
    window.actions=[];
    for(const name of ["click","keydown","input","compositionstart","compositionend","change"]){
      window.addEventListener(name,e=>{
        if(!e.isTrusted&&name!=="compositionend")return;
        const target=e.target;
        const field=target.matches("#gitPreview .subject input")?"subject":target.matches("#gitCompare textarea")?"merge":null;
        if(name==="click"){
          const b=target.closest("button,summary");
          if(!b)return;
          const code=b.id==="sync"?"sidebar":b.closest("#popup")&&b.innerText.trim()==="同步"?"menu":
            b.matches("summary")?"summary":b.closest("#gitPreview,#gitCompare")?"preview":"other";
          actions.push([name,code,e.detail]);
        }else if(name==="keydown"&&["Escape","Enter","Tab"," "].includes(e.key)){
          actions.push([name,e.key,e.isComposing||e.keyCode===229]);
        }else if(name==="change"&&target.matches("#gitPreview select")){
          actions.push([name,target.value]);
        }else if(field&&name.startsWith("composition")){
          actions.push([name,field,e.isTrusted,!e.data,/\p{Script=Han}/u.test(e.data)]);
        }else if(field&&name==="input")actions.push([name,field,e.inputType,e.isComposing]);
      },true);
    }
  });
  await p.bringToFront();
  await say(p,"M5 · "+title+" · 点此开始验证（仅临时库）");
  await wait(p,()=>window.started);
}
async function record(p,id,details={}){
  const events=await p.evaluate(()=>actions.splice(0));
  steps.push({id,...details,events});persist();console.log("recorded",id);
  return events;
}
async function open(p,menu,label){
  const target=menu?"menu":"sidebar";
  await say(p,label+" · 点击"+(menu?"左上「文件」→「同步」":"左下角「同步」"));
  await wait(p,t=>actions.some(e=>e[0]==="click"&&e[1]===t&&e[2]>0)&&!!document.querySelector("#syncPrefs"),target);
}
async function close(p,menu,label){
  await say(p,label+" · 按 Esc 关闭设置");
  await wait(p,()=>!document.querySelector(".preferences"));
  await p.waitForTimeout(120);
  const returned=await p.evaluate(menu=>document.activeElement===document.querySelector(menu?"#menus button":"#sync"),menu);
  await record(p,label,{menu,returned});
  assert.ok(returned);
}
async function preview(p){
  await button(p,"只读预览").waitFor();
  await say(p,"点击 Git 下方的「只读预览」，稍等核对结果");
  await button(p,"取消预览").waitFor();
  await p.locator("#gitPreview .results").waitFor();
}
async function readonly(p,pid,a,secret){
  const A=await connect(p,pid,a,secret);
  try{
    await begin(p,"只读预览 5–6");
    for(const menu of [false,true]){
      await open(p,menu,menu?"6/6":"5/6");
      await preview(p);
      assert.equal(await button(p,"同步这些变更").count(),0);
      await p.locator("#gitPreview [role=status]").filter({hasText:/当前只读/}).waitFor();
      await close(p,menu,"核对当前只读、没有同步确认按钮");
    }
  }finally{await A.disconnect();}
}
async function unbound(p,b,from){
  for(const menu of [false,true]){
    if(!menu&&from===2)continue;
    await open(p,menu,menu?"2/6":"1/6");
    await p.getByText(/同步尚未启用。请先打开笔记库/).waitFor();
    await close(p,menu,"核对单文件提示");
  }
  await say(p,"正在打开临时库，请稍候…");
  await pick(p,b);
  for(const menu of [false,true]){
    await open(p,menu,menu?"4/6":"3/6");
    await p.locator("#gitSettings").getByText("配置 Git").waitFor();
    await close(p,menu,"核对未绑定库的「配置 Git」");
  }
  assert.deepEqual(await control("metrics"),[]);
}

try{
  const seed=Object.fromEntries(Object.entries(F).map(([k,v])=>[k,v.toString("base64")]));
  const {root,url,ca,secret}=await control(JSON.stringify({seed,format:"sha1"}));
  const a=join(root,"A"),b=join(root,"B"),prepare=d=>register(d,{a,b});
  const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
  delete process.env.OMV_GT04_URL;delete process.env.OMV_GT04_HOME;delete process.env.OMV_GT06;
  Object.assign(process.env,{M0_TEST_EXE:build.worker,OMV_TEST_DAV_CA:ca});
  if(group!=="entry")Object.assign(process.env,{OMV_GT04_HOME:root,OMV_GT04_URL:url});
  console.log("evidence",file);
  if(group==="entry"){
    const from=Number(process.env.OMV_GT_ENTRY_FROM??1);
    assert.ok([1,2,5].includes(from));
    evidence.from=from;
    // Bind in a new profile to avoid racing a capability change when switching roots.
    if(from<5)await runDesktop(async p=>{
      await begin(p,"入口与只读");
      await unbound(p,b,from);
      await say(p,"正在配置只读库，新窗口将自动打开，请勿操作凭据框…");
    },{args,prepare});
  }
  await runDesktop(async(p,_,pid)=>{
    p.setDefaultTimeout(1200000);
    if(group==="entry")return readonly(p,pid,a,secret);
    await writable(p,pid,a,secret);
  },{args,prepare});
  const result=await control("finish");
  evidence.pushes=result.pushes.length;evidence.rejections=result.rejections.length;
  assert.equal(evidence.pushes,group==="entry"?0:1);
  assert.equal(evidence.rejections,group==="push"?2:0);
  evidence.ok=true;
}finally{
  child.stdin.end();
  const [code]=await exited;
  evidence.ok&&=code===0;
  persist();
  assert.equal(code,0);
}
console.log("PASS",group,run);

async function theme(p,light,compact){
  await p.evaluate(options=>{
    const w=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace");
    Object.assign(w.prefs,options);
  },{light,compact,wrapTabs:true});
}
async function layout(p){
  const info=await p.evaluate(()=>{
    const box=document.querySelector(".preferences");
    const tab=document.querySelector(".docTab");
    return {light:document.body.classList.contains("light"),compact:document.body.classList.contains("denseUI"),
      rows:Math.round(document.querySelector("#documents").offsetHeight/tab.offsetHeight),
      overflow:Math.max(...[box,...box.querySelectorAll("#content,#settingsPane,#options,#gitPreview")].map(n=>n.scrollWidth-n.clientWidth))};
  });
  console.log("layout",info);
  assert.ok(info.rows>=2&&info.overflow<=1);
  return info;
}
async function input(p,kind){
  const field=p.locator(kind==="subject"?"#gitPreview .subject input":"#gitCompare textarea");
  const name=kind==="subject"?"提交说明":"合并稿";
  await field.waitFor();
  await wait(p,kind=>document.activeElement.matches(kind==="subject"?"#gitPreview .subject input":"#gitCompare textarea"),kind);
  await field.evaluate(n=>n.setSelectionRange(n.value.length,n.value.length));
  await record(p,kind+"-focus",{layout:await layout(p)});
  for(const [i,key] of ["Esc","空格","Enter"].entries()){
    if(kind==="subject"&&resumeSubject&&!i)continue;
    const value=await field.inputValue();
    const before=await control("status");
    const guide=name+" "+(i+1)+"/3 · 微软拼音中文模式输入 xin，出现候选后只按一次 "+key+"，等提示变化";
    await say(p,guide);
    let attempts=0;
    for(;;){
      await wait(p,kind=>actions.some(e=>e[0]==="compositionstart"&&e[1]===kind&&e[2])&&
        actions.some(e=>e[0]==="compositionend"&&e[1]===kind),kind);
      await p.waitForTimeout(400);
      assert.equal(await field.count(),1);
      assert.ok(await field.evaluate(n=>n===document.activeElement&&!document.querySelector("#gitCompare .discard[open]")));
      const next=await field.inputValue();
      const events=await p.evaluate(()=>actions);
      const typed=events.some(e=>e[0]==="input"&&e[1]===kind&&e[2]==="insertCompositionText");
      const inserted=next.slice(value.length);
      const ok=typed&&next.startsWith(value)&&[next===value,/^\p{Script=Han}+$/u.test(inserted),/^xin$/i.test(inserted)][i];
      if(ok)break;
      await record(p,kind+"-incomplete-"+i,{typed,delta:next.length-value.length});
      if(++attempts>3)throw Error("IME not verified");
      await say(p,"未匹配，请退格删掉刚才多出的字母或汉字，再等提示");
      await wait(p,([kind,v])=>document.querySelector(kind==="subject"?"#gitPreview .subject input":"#gitCompare textarea")?.value===v,[kind,value]);
      await field.evaluate(n=>n.setSelectionRange(n.value.length,n.value.length));
      await p.evaluate(()=>actions.length=0);
      await say(p,"请重试 · "+guide);
    }
    assert.deepEqual(await control("status"),before);
    await record(p,kind+"-"+i,{focused:true,unchangedRemote:true});
  }
  return field.inputValue();
}
async function push(p,A){
  const before=await control("status");
  const last=(await A.status()).last;
  for(const menu of [false,true]){
    await theme(p,menu,false);
    await control("protect");
    if(!menu&&resumeSubject){
      await say(p,"准备提交说明，稍候…");
      await p.locator("#sync").click();
      await button(p,"只读预览").click();
    }else{
      await open(p,menu,menu?"浅色 · 2/2":"深色 · 1/2");
      await preview(p);
    }
    await button(p,"同步这些变更").waitFor();
    const info=await layout(p);
    if(!menu&&resumeSubject)await button(p,"同步这些变更").click();
    else await say(p,"核对待上传、长路径及最近核验时间，点「同步这些变更」");
    const subject=p.locator("#gitPreview .subject input");
    await subject.waitFor();
    assert.ok(await subject.evaluate(n=>n===document.activeElement));
    if(!menu&&!resumeSubject){
      await say(p,"点击「返回预览」，观察焦点");
      await subject.waitFor({state:"hidden"});
      assert.ok(await button(p,"同步这些变更").evaluate(n=>n===document.activeElement));
      await say(p,"按 Enter 再次打开提交说明，等待提示");
      await subject.waitFor();
    }
    if(!menu)await input(p,"subject");
    await say(p,"核对提交说明和目标后，点「确认同步」（仅临时库，服务会拒推）");
    await p.locator("#gitPreview [role=status]").filter({hasText:"服务端拒绝推送"}).waitFor();
    const state=await control("status");
    assert.equal(state.rejections.length,menu?2:1);
    assert.deepEqual(state.pushes,before.pushes);
    assert.equal(state.head,before.head);
    assert.equal((await A.status()).last,last);
    await record(p,"rejected",{menu,layout:info,keptHead:true});
    await say(p,"核对拒推和下一步提示，点击「重新比较」");
    await button(p,"同步这些变更").waitFor();
    await say(p,"核对变更仍在，点「取消预览」");
    await button(p,"只读预览").waitFor();
    await close(p,menu,"已取消预览");
  }
}
async function writable(p,pid,a,secret){
  const tabs=Array.from({length:9},(_,i)=>"中文资料与系统设计".repeat(5)+"-"+i+".md");
  for(const path of tabs)put(a,path,"临时资料\n");
  const A=await connect(p,pid,a,secret);
  try{
    const initial=await A.compare();
    assert.ok((await A.apply(initial.ticket,true)).outcome?.pushed);
    await theme(p,false,group==="merge");
    for(const path of tabs)await select(p,path);
    const long="中文资料与系统设计/团队共享项目笔记与会议归档/".repeat(2);
    for(const id of ["甲","乙"])put(a,long+"变更-"+id+".md","测试\n");
    if(group==="merge"){
      await control("note-now");
      writeFileSync(join(a,N),variants.N甲);
      unlinkSync(join(a,K));
    }else writeFileSync(join(a,J),"临时上传\n");
    await p.waitForTimeout(1800);
    await begin(p,group==="merge"?"差异与合并":"提交与拒推");
    if(group==="push")await push(p,A);
    else await merge(p,a);
    await say(p,"本组操作已结束，正在核对并移除测试绑定…");
  }finally{await A.disconnect();}
}


async function merge(p,a){
  const before=await control("status");
  const item=path=>p.locator("#gitPreview .decision").filter({hasText:path});
  const openNote=item(N).getByText("查看差异");
  const box=p.locator("#gitCompare");
  const method=text=>box.getByRole("button",{name:text,exact:true});
  for(const keyboard of [false,true]){
    if(!keyboard&&process.env.OMV_GT_MERGE_FROM==="keyboard")continue;
    await theme(p,keyboard,true);
    await say(p,"正在准备对比，请稍候…");
    if(keyboard){
      await p.locator("#menus button").first().click();
      await p.locator("#popup").getByText("同步",{exact:true}).click();
    }else await p.locator("#sync").click();
    await button(p,"只读预览").click();
    await openNote.waitFor();
    await item(K).waitFor();
    const info=await layout(p);
    await openNote.evaluate(n=>n.scrollIntoView({block:"center"}));
    await p.evaluate(()=>actions.length=0);
    if(keyboard){
      await openNote.focus();
      await say(p,"键盘 · 按 Enter 打开会议.md 的对比窗口");
    }else{
      await say(p,"鼠标 · 核对待办.md 的删除方向，点击会议.md 旁的「查看差异」");
    }
    await box.waitFor();
    await box.locator(".pair.changed").first().waitFor();
    const metrics=await box.evaluate(d=>({
      overflow:d.scrollWidth-d.clientWidth,
      changes:d.querySelectorAll(".pair.changed").length,
      columns:d.querySelectorAll(".version").length
    }));
    assert.ok(metrics.columns===2&&metrics.overflow<=1);
    const opened=await record(p,keyboard?"keyboard-diff":"mouse-diff",{layout:info,metrics});
    assert.ok(opened.some(e=>e[0]==="click"&&e[1]==="preview"&&(keyboard?e[2]===0:e[2]>0)));
    if(!keyboard){
      await say(p,"核对两栏高亮，点「保留双方，远端另存」，再点「应用到预览」");
      await p.locator("#gitPreview .gitItem").filter({hasText:"冲突-远端"}).first().waitFor();
      await say(p,"核对原件和冲突副本，向上滚动点击「取消预览」");
      await button(p,"只读预览").waitFor();
      await close(p,false,"已取消，原文件未变");
    }else{
      await method("保留双方，本机另存").focus();
      await say(p,"按一次 Tab 到「手动合并」，再按 Enter，等待拼音提示");
      const merged=await input(p,"merge");
      const area=box.locator("textarea");
      await say(p,"按 Esc 检查是否询问放弃");
      const discard=box.locator(".discard[open]");
      await discard.waitFor();
      await wait(p,()=>document.activeElement.innerText?.trim()==="继续编辑");
      await say(p,"按 Enter 继续编辑，核对刚才的文字");
      await discard.waitFor({state:"hidden"});
      assert.equal(await area.inputValue(),merged);
      await wait(p,()=>document.activeElement.matches("#gitCompare textarea"));
      await say(p,"再次按 Esc 后，按 Tab 到「放弃合并稿」，再按 Enter");
      await box.waitFor({state:"hidden"});
      const events=await record(p,"keyboard-close",{retained:true});
      assert.ok(events.some(e=>e[0]==="keydown"&&e[1]==="Tab"));
      assert.ok(await openNote.evaluate(n=>document.activeElement===n));
      await close(p,true,"焦点应回到查看差异");
    }
    assert.deepEqual(await control("status"),before);
    assert.deepEqual(readFileSync(join(a,N)),variants.N甲);
  }
}
