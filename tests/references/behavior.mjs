import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,C,D,originals} from "./fixture.mjs";
import {select,pick,click,at} from "../m2/stage24.mjs";
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";
const f=await fixture();
const source=p=>p.locator("#editor textarea.vditor-sv");
const title=path=>'#editor:not([inert]) .bookPath[title="'+path+'"]';
const insert='#editor [title="插入笔记链接"]';
const back='#editor [title="返回引用位置"]';
async function auto(p,enable){
  await p.locator('#tools [title="全局设置"]').click();
  await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().setChecked(enable);
  await click(p,".preferences","完成");
}
async function drop(p){
  await at(p,B).hover();
  const target=await at(p,"归档").boundingBox();
  await p.mouse.down();
  await p.mouse.move(target.x+22,target.y+10,{steps:12});
  await p.locator(".dropTarget").waitFor();await p.mouse.up();
  await p.locator(".linkReview").waitFor();
}
await runDesktop(async p=>{
  await pick(p);await select(p,A);await auto(p,false);
  await p.locator(".current .pinTab").click();
  await p.locator('#editor [data-view=sv]').click();
  const base=originals[A].slice(1).replaceAll("\r\n","\n");
  await source(p).evaluate(el=>{el.focus();el.setSelectionRange(0,2);});
  await p.evaluate(()=>{
    const t=window.__TAURI__.core;
    window.__TAURI__.core={...t,invoke:async(cmd,args,...rest)=>{
      const answer=await t.invoke(cmd,args,...rest);
      if(window.delay && cmd==="reference" && args.requestData.action==="candidates"){
        window.delay=false;
        await new Promise(r=>window.resume=r);
      }
      return answer;
    }};
    window.delay=true;
  });
  await p.locator(insert).click();await p.waitForFunction(()=>window.resume);
  await p.locator('#editor [data-view=ir]').click();
  await p.locator("#linkChooser").waitFor({state:"detached"});
  await p.locator('#editor [data-view=sv]').click();
  await p.locator(insert).click();
  await p.locator("#linkChooser input").first().fill("不存在的名字");
  await p.locator("#linkChooser").getByText(/无匹配项/).waitFor();
  await p.evaluate(()=>window.resume());
  assert.equal(await p.locator("#linkChooser [role=option]").count(),0);
  await p.keyboard.press("Escape");
  await p.locator(insert).click();await select(p,B);
  assert.equal(await p.locator("#linkChooser").count(),0);
  await p.locator("#showRefs").click();
  const incoming=p.locator("[data-group=in] button[data-place]");
  const total=n=>p.locator("[data-group=in] h4 small").filter({hasText:n}).waitFor();
  await total("2 篇 · 3 处");
  await select(p,A);
  await source(p).fill("草稿\n"+base);
  await p.locator(".current .dot").waitFor();
  await select(p,B);await total("2 篇 · 3 处");
  await incoming.first().click();
  await p.locator("#notice").filter({hasText:"请先保存"}).waitFor();
  await p.locator(title(B)).waitFor();
  await f.verify(true);
  await select(p,A);
  assert.equal(await source(p).inputValue(),"草稿\n"+base);
  await source(p).fill("草稿\n"+base+"\n\n[回首页](../首页.md)");
  await p.waitForTimeout(380);await p.keyboard.press("Control+s");
  await p.locator("#state").filter({hasText:/^已保存$/}).waitFor();
  await select(p,B);await incoming.first().click();
  await p.locator(title(A)).waitFor();
  await p.waitForFunction(()=>document.querySelector("#editor textarea.vditor-sv").selectionStart==="草稿\n📌 ".length);
  await p.locator(".current.pinned").waitFor();
  await p.locator("[data-group=out] mark").last().click();
  await p.locator(title(C)).waitFor();
  await p.locator(back).click();await p.locator(title(A)).waitFor();
  await p.locator(back).click();await p.locator(title(B)).waitFor();
  assert.equal(await p.locator(".docTab").count(),3);
  console.log("REF01/03 delayed response, empty query, dirty guard, revised offsets, pinned and two returns");
  await p.locator('#editor [data-view=sv]').click();
  await source(p).fill(originals[B]+"\n[回周记](../周记/本周.md)\n\n[[#结论]]\n");
  await p.waitForTimeout(380);await p.keyboard.press("Control+s");
  await total("3 篇 · 4 处");
  await select(p,A);await total("1 篇 · 1 处");
  await select(p,B);
  await source(p).fill(originals[B]);await p.waitForTimeout(400);await p.keyboard.press("Control+s");
  await total("2 篇 · 3 处");
  await select(p,A);
  await source(p).fill(base.replace("另见","[副本][r] 另见"));
  await p.waitForTimeout(400);await p.keyboard.press("Control+s");
  await p.locator("#state").filter({hasText:/^已保存$/}).waitFor();
  const repair=async(group,index,path,heading)=>{
    await p.locator('[data-group="'+group+'"] [title="重选引用目标"]').nth(index).click();
    const b=p.locator("#linkChooser");
    await b.getByText(path,{exact:true}).click();
    await b.getByText(heading,{exact:true}).click();
    await b.locator(".primary").click();
    await p.locator("#change .linkReview").waitFor();
  };
  await repair("out",1,D,"仅链接笔记");
  await p.locator("#change").getByText(/2 个使用点.*共享定义/).waitFor();
  await click(p,"#change .actions","确认修复引用");
  await p.locator("#change").waitFor({state:"detached"});
  const changed=originals[A].replace("另见","[副本][r] 另见").replace("[r]: ../项目甲","[r]: ../项目乙");
  assert.equal(await f.read(A),changed);
  await writeFile(join(f.a,B),originals[B].replace("结论","结论二"));
  await p.locator('#left [title="重新扫描"]').click();
  await p.locator("[data-group=issues] h4 small").filter({hasText:"1 处"}).waitFor();
  for(const action of ["取消","确认修复引用"]){
    await repair("issues",0,B,"# 结论二");
    assert.equal(await f.read(A),changed);
    await click(p,"#change .actions",action);
    await p.locator("#change").waitFor({state:"detached"});
  }
  assert.equal(await f.read(A),changed.replace("#结论","#结论二"));
  assert.equal(await f.read(C),originals[C]);
  console.log("REF03/05 self and reciprocal links, shared definition and targeted heading repair");
  await pick(p,1);await select(p,A);
  assert.equal(await p.locator(back).count(),0);
  await p.locator("#showRefs").click();await total("0 篇 · 0 处");
  assert.doesNotMatch(await p.locator("#references").innerText(),/甲组周报|查阅|查看结论/);
  await f.verify();
},{prepare:f.prepare});
const d=await fixture();
await runDesktop(async p=>{
  await pick(p);await select(p,B);
  for(const action of ["取消","确认移动到文件夹"]){
    await drop(p);
    assert.equal(await p.locator(".linkReview p").count(),3);
    await d.verify(true);
    await click(p,"#change .actions",action);
    await p.locator("#change").waitFor({state:"detached"});
  }
  assert.equal(await d.read(C),originals[C].replace("项目甲","归档"));
  assert.equal(await d.read(A),originals[A].replaceAll("项目甲","归档"));
  console.log("REF05 tree drag preview cancel and apply");
},{prepare:d.prepare});

const h=await fixture();
await runDesktop(async p=>{
  await pick(p);await select(p,B);
  await p.locator("#showRefs").click();
  const links=p.locator("[data-group=in] [data-place]");
  await links.first().click();await p.locator(title(A)).waitFor();
  await p.locator(".docTab").filter({has:p.locator('[title="'+B+'"]')}).locator(".closeTab").click();
  await p.locator(back).click();
  await p.locator("#notice").filter({hasText:"失效"}).waitFor();
  await p.locator(title(A)).waitFor();
  await select(p,B);
  await links.first().click();await p.locator(title(A)).waitFor();
  const {rename}=await import("node:fs/promises");
  await rename(join(h.a,B),join(h.home,"暂存"));
  await p.locator(back).click();
  await p.locator(back).waitFor({state:"detached"});
  await p.locator(title(A)).waitFor();
  await select(p,C);
  await p.locator("[data-group=out] mark").first().click();
  await p.waitForTimeout(220);
  await p.locator(title(C)).waitFor();
  await rename(join(h.home,"暂存"),join(h.a,B));
  await p.locator('[title="刷新引用"]').click();
  await p.locator("[data-group=out] mark").first().click();await p.locator(title(B)).waitFor();
  await p.locator(back).waitFor();
  await pick(p,1);await select(p,B);
  assert.equal(await p.locator(back).count(),0);
  await h.verify(true);
  console.log("REF03 stale history, externally missing file, retry and workspace isolation");
},{prepare:h.prepare});
