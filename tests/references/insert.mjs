import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,E,originals} from "./fixture.mjs";
import {select,pick} from "../m2/stage24.mjs";
import assert from "node:assert/strict";
const modes=["sv","ir","wysiwyg"];
const variants=["段落位置","列表位置","表格位置"];
const test={};
for(const mode of modes){
  for(const text of variants)test[mode+text+".md"]=originals[E].replace(text,"查看结论").replace("./图.png","资料/图.png");
  test["周记/"+mode+".md"]=originals[A]+"\r\n\r\n输入";
}
const f=await fixture(test);
const chooser="#linkChooser";
async function setup(p,path,mode){
  await select(p,path);
  await p.locator('#editor [data-view='+mode+']').click();
  await p.locator('#editor [data-view='+mode+'][aria-pressed=true]').waitFor();
  await p.waitForTimeout(180);
}
async function location(p,mode,phrase,collapse=false){
  await p.evaluate(({mode,phrase,collapse})=>{
    const el=document.querySelector(mode==="sv"?"#editor textarea.vditor-sv":'#editor .vditor-'+mode+' pre[contenteditable]');
    el.focus();
    if(mode==="sv"){
      const i=el.value.indexOf(phrase),end=i+phrase.length;
      el.setSelectionRange(collapse?end:i,end);
    }else{
      const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      for(let n=walk.nextNode();n;n=walk.nextNode()){
        const i=n.data.indexOf(phrase);
        if(i<0)continue;
        const sel=getSelection(),end=i+phrase.length;
        sel.setBaseAndExtent(n,collapse?end:i,n,end);
        return;
      }
      throw Error("missing "+phrase);
    }
  },{mode,phrase,collapse});
}
async function choose(p,alias){
  const box=p.locator(chooser);
  const search=box.locator(".find input").first();
  await search.fill("周报");
  for(const path of [B,"项目乙/周报.md"])await box.getByText(path,{exact:true}).waitFor();
  await search.fill("甲组周报");
  assert.equal(await box.locator('[role=option]').count(),1);
  await search.fill("项目甲/周报");
  await p.keyboard.press("#");
  await box.getByText("# 结论",{exact:true}).click();
  const label=box.locator('[aria-label="显示文字"]');
  if(alias)await label.fill(alias);
  else assert.equal(await label.inputValue(),"查看结论");
  await box.locator(".primary").click();
  await box.waitFor({state:"detached",timeout:2500});
}
async function verify(p,path,expected){
  await p.waitForTimeout(350);
  await p.keyboard.press("Control+s");
  await p.waitForTimeout(450);
  assert.equal(await f.read(path),expected);
}
await runDesktop(async p=>{
  await pick(p);
  await p.locator('#tools [title="全局设置"]').click();
  await p.locator("#tabs").getByText("保存与恢复",{exact:true}).click();
  await p.locator(".savePrefs input").first().uncheck();
  await p.locator(".preferences").getByText("完成").click();
  for(const mode of modes){
    for(const text of variants){
      const name=mode+text+".md";
      console.log(name);
      await setup(p,name,mode);
      await location(p,mode,"查看结论");
      await p.locator('#editor [title="插入笔记链接"]').click();
      await choose(p);
      const next=test[name].replace("查看结论","[查看结论](项目甲/周报.md#结论)");
      await verify(p,name,next);
      await p.locator('#editor [data-type=undo]').first().click();
      await verify(p,name,test[name]);
      await p.locator('#editor [data-type=redo]').first().click();
      await verify(p,name,next);
    }
    const name="周记/"+mode+".md";
    await setup(p,name,mode);
    await location(p,mode,"输入",true);
    await p.keyboard.type("[[",{delay:70});
    await p.locator(chooser).waitFor({timeout:1800});
    await choose(p,"查看结论");
    await verify(p,name,test[name]+"[查看结论](../项目甲/周报.md#结论)");
    console.log(mode,"REF01 trigger and selection roundtrip OK");
  }
  await f.verify();
},{prepare:f.prepare,replacedImage:/png/i});

const auto=await fixture({[B]:originals[B]+"\n查看结论\n"});
const saved=auto.files[B].replace("查看结论","[结论](#结论)");
await runDesktop(async p=>{
  await p.locator('#editor [title="插入笔记链接"]').click();
  assert.equal(await p.locator("#linkChooser").count(),0);
  await pick(p);await setup(p,B,"sv");
  await location(p,"sv","查看结论");
  await p.locator('#editor [title="插入笔记链接"]').click();
  const box=p.locator(chooser);
  await box.getByText(B,{exact:true}).click();
  await box.getByText("# 结论",{exact:true}).click();
  await box.locator('[aria-label="显示文字"]').fill("结论");
  await p.keyboard.press("Enter");
  await p.locator(".current .dot").waitFor();
  await p.locator("#state").filter({hasText:/^已保存$/}).waitFor();
  assert.equal(await auto.read(B),saved);
  await p.locator("#showRefs").click();
  await p.locator("[data-group=in] h4 small").filter({hasText:"3 篇 · 4 处"}).waitFor();
  assert.equal(await auto.read(A),originals[A]);
  console.log("REF01 self anchor and autosave");
},{prepare:auto.prepare,afterRestart:async p=>{
  if(!await p.locator('#left [title="重新扫描"]').count())await pick(p);
  await setup(p,B,"sv");
  assert.equal(await p.locator("#editor textarea.vditor-sv").inputValue(),saved);
  await setup(p,A,"sv");
  assert.equal(await p.locator("#editor textarea.vditor-sv").inputValue(),originals[A].slice(1).replaceAll("\r\n","\n"));
  console.log("REF01 restart, both notes confirmed");
}});
