import {runDesktop} from "../desktop.mjs";
import {writable} from "./writable.mjs";
import {pick,select} from "./stage24.mjs";
import {manifest} from "./fixtures.mjs";
import {readFile,writeFile,stat,mkdir} from "node:fs/promises";
import {join} from "node:path";
import assert from "node:assert/strict";

const {a,prepare,verify}=await writable();
const home="\uFEFF[周报](项目/周报.md#结论)\r\n";
const report="## 结论\r\n\n![图](../共享.png)\n";
const path="项目/周报.md",dest="归档/往年/周报.md";
const read=name=>readFile(join(a,name),"utf8");
await mkdir(join(a,"归档/往年"));
await writeFile(join(a,"首页.md"),home);
await writeFile(join(a,path),report);
const original=manifest(a);
const time=(await stat(join(a,"备选/报告.md"))).mtimeMs;
const at=(p,name)=>p.locator('#list [title="'+name+'"]');
const button=(p,name)=>p.locator("#change .actions").getByText(name,{exact:true}).click();
const source=p=>p.locator("#editor textarea.vditor-sv");
const next=home.replace("项目","归档/往年");
async function check(p){
  assert.equal(await read("首页.md"),next);
  assert.equal(await read(dest),report.replace("../","../../"));
  assert.equal((await stat(join(a,"备选/报告.md"))).mtimeMs,time);
  await p.locator(".tabTitle").getByText("首页",{exact:false}).first().click();
  await p.locator("#editor [data-view=sv]").click();
  await p.locator("#editor .vditor-preview a").getByText("周报").click();
  await p.locator('#editor .bookPath[title="'+dest+'"]').waitFor();
  assert.equal(await source(p).inputValue(),report.replace("../","../../").replace("\r\n","\n"));
  assert.equal(await p.locator(".tabTitle").getByText(/周报/).count(),1);
  await verify();
}
await runDesktop(async p=>{
  console.log("L02",a);
  await p.locator("#space").click();
  await p.locator("#popup").getByText("工作区设置").click();
  await p.locator(".workspaceName").first().click();
  await at(p,"首页.md").click();
  await p.locator("#editor [data-view=sv]").click();
  await p.locator("#editor .vditor-preview a").getByText("周报").click();
  await p.locator('#editor .bookPath[title="'+path+'"]').waitFor();
  await p.locator('#tools [title="全局设置"]').click();
  await p.locator("#tabs").getByText("保存与恢复",{exact:true}).click();
  await p.locator(".savePrefs input").first().uncheck();
  await p.locator(".preferences").getByText("完成").click();
  for(const action of ["取消","继续输入","过期","确认"]){
    await at(p,path).click({button:"right"});
    await p.locator("#popup").getByText("移动到文件夹").click();
    await p.locator("#change select").selectOption({label:"归档/往年"});
    await button(p,"预览");
    const preview=await p.locator("#change .linkReview").innerText();
    for(const v of ["首页.md",path,dest,"../共享.png","../../共享.png"])assert.ok(preview.includes(v),preview);
    if(action==="继续输入"){
      // A queued editor callback may arrive while the modal owns focus.
      await source(p).evaluate(el=>{
        el.value+="迟到的输入";
        el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:"迟到的输入"}));
      });
      await p.locator("#change .actions").getByText("保存后继续").waitFor();
      assert.equal(await read(path),report);
    }
    if(action==="过期"){
      await writeFile(join(a,"首页.md"),home+"第三方");
      await button(p,"确认移动到文件夹");
      await p.locator("#change [role=alert]").getByText(/过期/).waitFor();
      assert.equal(await read("首页.md"),home+"第三方");
      await writeFile(join(a,"首页.md"),home);
    }
    await button(p,action==="确认"?"确认移动到文件夹":"取消");
    await p.locator("#change").waitFor({state:"detached"});
    if(action!=="确认")assert.deepEqual(manifest(a),original);
    if(action==="继续输入"){
      assert.ok((await source(p).inputValue()).endsWith("迟到的输入"));
      await source(p).fill(report.replace("\r\n","\n"));
      await p.waitForFunction(()=>!document.querySelector(".current .dot"));
      console.log("L05 late input retained, preview blocked, disk intact");
    }
  }
  await check(p);
  console.log("L02/L05 preview, cancel, stale, apply, tabs OK");
},{prepare,afterRestart:async p=>{
  await p.locator("#space").click();
  await p.locator("#popup").getByText("工作区设置").click();
  await p.locator(".workspaceName").first().click();
  await at(p,"首页.md").click();
  await check(p);console.log("L02 restart OK");}});

const blockedImage="https://invalid.example/image.png";
const unsafe="![禁止远程]("+blockedImage+")\n\n<script>document.title='unsafe'</script>\n\n[危险](javascript:alert%281%29)\n\n![禁止](图.svg)";
await writeFile(join(a,"不可信.md"),unsafe);
await writeFile(join(a,"图.svg"),'<svg xmlns="http://www.w3.org/2000/svg"><script>document.title="unsafe"</script></svg>');
await runDesktop(async p=>{
  await p.locator("#space").click();
  await p.locator("#popup").getByText("工作区设置").click();
  await p.locator(".workspaceName").first().click();
  await at(p,"不可信.md").click();
  await p.locator("#editor [data-view=sv]").click();
  await p.locator("#editor .noteLinks summary").click();
  await p.locator("#editor .noteLinks button").getByText(/javascript/).click();
  await p.waitForTimeout(500);
  assert.notEqual(await p.title(),"unsafe");
  assert.equal(await source(p).inputValue(),unsafe);
  assert.equal(await read("不可信.md"),unsafe);
  assert.equal(await p.locator("#editor .noteLinks p").count(),2);
  console.log("A06 library remote image, script, SVG and protocol stayed inert");
},{prepare,blockedImage});

const file=join(a,"首页.md");
const raw="[跳到结论](#结论)\n\n[重复标题](#同名)\n\n## 同名\n\n前半段\n\n## 结论\n\n正文\n\n## 同名\n";
await writeFile(file,raw);
const before=await stat(file);
await runDesktop(async p=>{
  // Delay only the real targets reply. A preview can paint its encoded href first.
  await p.evaluate(()=>{
    const core=window.__TAURI__.core;
    const gate=new Promise(resolve=>{window.releaseTargets=resolve;});
    window.__TAURI__.core={...core,invoke:async(cmd,args,...rest)=>{
      const data=await core.invoke(cmd,args,...rest);
      if(cmd==="attachment" && args.request.action==="resources")
        await gate;
      return data;
    }};
  });
  await pick(p);await select(p,"首页.md");
  await p.locator("#editor [data-view=sv]").click();
  const selected=()=>p.waitForFunction(()=>{const el=document.querySelector("#editor textarea.vditor-sv");return el?.value.slice(el.selectionStart,el.selectionEnd)==="## 结论"});
  await p.locator("#editor .vditor-preview a").getByText("跳到结论").click();
  await p.evaluate(()=>window.releaseTargets());
  await selected();
  console.log("preview -> same note, unique heading selected");
  await p.locator("#editor textarea.vditor-sv").evaluate(el=>el.setSelectionRange(0,0));
  await p.locator("#editor .noteLinks summary").click();
  await p.locator("#editor .noteLinks button").getByText("#结论").click();
  await selected();
  console.log("links -> same note, unique heading selected");
  await p.locator("#editor .noteLinks button").getByText("#同名").click();
  await p.getByText(/目标标题重名/).first().waitFor();
  assert.equal(await p.locator(".tabTitle").getByText(/首页/).count(),1);
  assert.equal(await readFile(file,"utf8"),raw);
  assert.equal((await stat(file)).mtimeMs,before.mtimeMs);
  await verify();
  console.log("duplicate heading rejected; one tab; unchanged bytes and mtime");
},{prepare});