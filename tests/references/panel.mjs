import {runDesktop} from "../desktop.mjs";
import {fixture,A,B,C,D,E,F,moved} from "./fixture.mjs";
import {select,pick,at,menu} from "../m2/stage24.mjs";
import assert from "node:assert/strict";
const f=await fixture();
async function totals(p,group,total){
  await p.locator('[data-group="'+group+'"] h4 small').filter({hasText:total}).waitFor({timeout:3500});
}
const waitNote=(p,path)=>p.locator('#editor:not([inert]) [title="'+path+'"]').first().waitFor();
await runDesktop(async p=>{
  await pick(p);
  await select(p,B);
  await p.locator("#showRefs").click();
  await totals(p,"in","2 篇 · 3 处");
  console.log("B",await p.locator("#references").innerText());
  const expected=["[查看结论](../项目甲/周报.md#结论)","[周报][r]",f.files[C].trim()];
  for(const line of expected){
    const path=line===expected[2]?C:A;
    await p.locator('[data-group="in"]').getByText(line,{exact:true}).click();
    await waitNote(p,path);
    await p.waitForFunction(s=>{const t=document.querySelector("#editor textarea.vditor-sv");return t.value.slice(t.selectionStart,t.selectionEnd)===s;},line,{timeout:2000});
    await totals(p,"out",path===A?"2 处":"1 处");
    await p.locator('#editor [title="返回引用位置"]').click();
    await waitNote(p,B);
  }
  for(const path of [D,E,F]){
    await select(p,path);
    await totals(p,"in","0 篇 · 0 处");
    await totals(p,"out","0 处");
    await totals(p,"issues","0 处");
  }
  for(const path of [A,C]){
    await select(p,path);
    for(const mode of ["ir","wysiwyg","sv"]){
      await p.locator('#editor [data-view="'+mode+'"]').click();
      await p.locator('[data-group=out] mark').first().click();
      await waitNote(p,B);
      await p.waitForFunction(()=>{const t=document.querySelector("#editor textarea.vditor-sv");return t.value.slice(t.selectionStart,t.selectionEnd).includes("结论");});
      await p.locator('#editor [title="返回引用位置"]').click();
      await waitNote(p,path);
      await p.locator('#editor [data-view="'+mode+'"][aria-pressed=true]').waitFor();
    }
  }
  await f.verify(true);
  console.log("REF02/03 navigation, exact uses, mode restoration and no writes");
  await select(p,B);
  for(const confirm of [false,true]){
    await at(p,B).click({button:"right"});
    await menu(p,"移动到文件夹");
    await p.locator("#change select").selectOption({label:"归档"});
    await p.locator("#change .primary").click();
    await p.locator("#change .linkReview").waitFor();
    assert.equal(await p.locator("#change .linkReview p").count(),3);
    if(!confirm){
      await p.locator("#change .actions").getByText("取消").click();
      await f.verify(true);
    }else{
      await p.locator("#change .primary").click();
      await p.locator("#change").waitFor({state:"detached"});
    }
  }
  for(const [path,raw] of Object.entries(f.files))assert.equal(await f.read(path===B?"归档/周报.md":path),moved[path]||raw);
  await select(p,"归档/周报.md");
  await totals(p,"in","2 篇 · 3 处");
  await f.verify();
  console.log("REF05 move, BOM and CRLF preserved");
},{prepare:f.prepare});
