import assert from "node:assert/strict";
import {join,resolve} from "node:path";
import {stat,writeFile,utimes,readFile} from "node:fs/promises";
import {generate} from "./fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {observeTree} from "./readonly.mjs";
import {register,pick,select,at,menu,click} from "./stage24.mjs";

const root=generate(resolve(".m0-test"),["T"]),a=join(root,"T/甲/中文 库"),b=join(root,"T/乙/中文 库");
const first="项目甲/周报.md",second="项目乙/周报.md";
const paths=["z.md","b.md","a.md","首页.md","只读.md"];
for(const path of paths.slice(0,3)){
  await writeFile(join(a,path),"排序");
  await utimes(join(a,path),10,path==="z.md"?20:10);
}
const order=new Map();
for(const path of paths)order.set(path,await stat(join(a,path),{bigint:true}));
const prepare=dir=>register(dir,{a,b});
const sheet=(p,label)=>click(p,"#organize",label);
const sort=async(p,label)=>{await p.locator('[title="排序和筛选"]').click();await menu(p,label);};
const more=async(p,label)=>{await p.locator('#editor [title="更多操作"]').click();await menu(p,label);};
const tag=(p,name)=>p.locator("#tags .entry").filter({hasText:name});
const count=async(p,name,n)=>tag(p,name).locator(".number").getByText(String(n),{exact:true}).waitFor();
async function assign(p,...names){
  await more(p,"编辑标签");
  for(const name of names)await p.locator("#organize label").filter({hasText:name}).locator("input").check();
  await sheet(p,"保存");await p.locator("#organize").waitFor({state:"detached"});
}
async function expectHits(p,paths){
  await p.waitForFunction(paths=>{
    const actual=[...document.querySelectorAll(".bookHit")].map(n=>n.title).sort();
    return JSON.stringify(actual)===JSON.stringify(paths) && (actual.length || document.querySelector("#list").innerText.includes("未找到"));
  },paths.sort());
}
const action=(p,label)=>click(p,"#change button",label);
async function operation(p,path,label,name){
  if(label==="恢复"){
    await p.locator('[title="最近删除"]').click();
    await p.locator("#change .binRow").filter({hasText:path}).click();
  }else{
    await at(p,path).click({button:"right"});await menu(p,label);
  }
  if(name)await p.locator("#change .field input").fill(name);
  if(label==="移动到文件夹")await p.locator("#change select").selectOption({label:"归档"});
  if(label!=="删除")await action(p,"预览");
  await action(p,"确认"+label);
  await p.locator("#change").waitFor({state:"detached"});
}
const monitor=observeTree(a);
try{
await runDesktop(async p=>{
  await pick(p);
  await select(p,first);
  for(const name of ["预备","甲","乙"]){
    await p.locator('[title="新建标签"]').click();
    await p.locator("#organize input:not([type=color])").fill(name);
    await sheet(p,"保存");await tag(p,name).waitFor();
  }
  await p.locator('[title="管理标签 预备"]').click();
  await p.locator("#organize input:not([type=color])").fill("共有");
  await p.locator("#organize input[type=color]").evaluate(el=>{el.value="#ff9966";el.dispatchEvent(new Event("input",{bubbles:true}));});
  await sheet(p,"保存");
  await assign(p,"共有","甲");await count(p,"共有",1);
  await p.locator("#editor .favorite").click();await p.locator("#editor .favorite.on").waitFor();
  await more(p,"取消收藏");await p.locator("#editor .favorite.on").waitFor({state:"hidden"});
  await more(p,"收藏笔记");await p.locator("#editor .favorite.on").waitFor();
  await select(p,second);await assign(p,"共有","乙");await count(p,"共有",2);
  const search=p.locator("#search");
  await search.fill("会议纪要");await expectHits(p,[first,second]);
  await tag(p,"共有").click();await sort(p,"只看收藏");await expectHits(p,[first]);
  await tag(p,"乙").click();await expectHits(p,[]);
  await click(p,".bookFilters","只看收藏");await expectHits(p,[second]);
  await tag(p,"乙").click();await expectHits(p,[first,second]);
  await click(p,".bookFilters","全部清除");
  for(const [label,key] of [["按修改时间","mtimeNs"],["按名称","name"],["按创建时间","birthtimeNs"],["默认顺序","name"]]){
    const expected=[...paths].sort((x,y)=>Number(key==="name"?0:order.get(y)[key]-order.get(x)[key]) || (x<y?-1:1));
    await sort(p,label);
    await p.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll("#list .document")].map(n=>n.title).filter(s=>!s.includes("/")))===JSON.stringify(expected),expected);
    assert.equal(await p.locator("#editor .bookPath").innerText(),second);
  }
  monitor.verify();
  console.log("Q06/Q07 filters, count, order and tie break, unchanged identity/mtime and zero library writes");
  await operation(p,second,"更名","移动.md");
  await operation(p,"项目乙/移动.md","移动到文件夹");
  await count(p,"共有",2);
  await operation(p,"归档/移动.md","删除");await count(p,"共有",1);
  await operation(p,"归档/移动.md","恢复");await count(p,"共有",2);
  await sort(p,"重建索引");await p.locator("#notice").filter({hasText:"已索引"}).waitFor();await count(p,"乙",1);
  await select(p,first);await p.locator("#editor .favorite.on").waitFor();
  await tag(p,"甲").click();await search.fill("会议纪要");
  await pick(p,1);await p.locator('#tags .empty').waitFor();
  assert.equal(await search.inputValue(),"");assert.equal(await p.locator(".bookFilters").count(),0);
  await pick(p,1);await count(p,"共有",2);
  console.log("Q06 move, rename, trash, restore, switch and same-name isolation OK");
},{prepare,afterRestart:async p=>{
  await pick(p);await count(p,"共有",2);
  await select(p,first);await p.locator("#editor .favorite.on").waitFor();
  assert.equal(await tag(p,"共有").locator("svg").evaluate(el=>el.style.getPropertyValue("--tag")),"#ff9966");
  const file=join(a,first);
  const saved=await readFile(file);
  for(const label of ["取消","确认删除"]){
    await p.locator('[title="管理标签 共有"]').click();await sheet(p,"删除标签");
    await p.locator("#organize p").filter({hasText:"2 篇"}).waitFor();await sheet(p,label);
    if(label==="取消")await count(p,"共有",2);
  }
  await tag(p,"共有").waitFor({state:"hidden"});
  assert.deepEqual(await readFile(file),saved);
  console.log("Q06 restart, color, delete cancel and confirm OK");
  await p.keyboard.press("Control+Alt+9");
  const editor=p.locator("#editor textarea.vditor-sv");
  await p.locator('#tools [title="全局设置"]').click();
  await click(p,"#tabs","保存与恢复");
  await p.locator(".savePrefs input").first().uncheck();await click(p,".preferences","完成");
  const before=await editor.inputValue();
  await editor.fill("缓冲新词"+before);
  await p.locator("#search").fill("缓冲新词");await expectHits(p,[]);
  await p.locator("#search").fill("Alpha");await expectHits(p,[first]);await p.locator(".bookHit").click();
  await p.waitForFunction(()=>{const el=document.querySelector("#editor textarea");return el?.value.slice(el.selectionStart,el.selectionEnd)==="Alpha";});
  assert.equal(await editor.inputValue(),"缓冲新词"+before);
  await editor.fill("缓冲新词");await p.keyboard.press("Control+s");
  await expectHits(p,[]);await p.locator("#search").fill("缓冲新词");await expectHits(p,[first]);
  console.log("Q02 saved-only, unsaved selection rebase and confirmed save OK");
}});
}finally{monitor.close();}
