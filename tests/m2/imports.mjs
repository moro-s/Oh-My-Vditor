import assert from "node:assert/strict";
import {join} from "node:path";
import {readFile,readdir,mkdir} from "node:fs/promises";
import {writable,deny} from "./writable.mjs";
import {runDesktop} from "../desktop.mjs";

const {a,prepare,verify}=await writable();
const path="备选/报告.md";
const src="#editor textarea.vditor-sv";
const folder=join(a,"_attachments");
await mkdir(folder);
async function choose(p,name){
  await p.locator("#space").click();
  await p.locator("#popup").getByText("工作区设置").click();
  await p.locator(".workspaceName").filter({hasText:name}).click();
  await p.locator("#space").getByText(name,{exact:true}).waitFor();
}
async function select(p){
  const parent=p.locator('#list [title="备选"]');
  if(await parent.getAttribute("aria-expanded")==="false")await parent.click();
  await p.locator('#list [title="'+path+'"]').click();
  await p.locator('#editor:not([inert]) .bookPath[title="'+path+'"]').waitFor();
  await p.keyboard.press("Control+Alt+9");
  await p.locator(src).waitFor();
}
async function send(p,delay=false,batch=false){
  await p.locator(src).evaluate((el,{delay,batch})=>{
    el.focus();el.setSelectionRange(0,0);
    if(delay){
      const read=FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL=function(blob){
        FileReader.prototype.readAsDataURL=read;
        window.releaseCopy=()=>read.call(this,blob);
      };
    }
    const data=new DataTransfer();
    data.items.add(new File(["普通文本"],"文件.txt",{type:"text/plain"}));
    if(batch)data.items.add(new File(["第二个"],"另一份.txt",{type:"text/plain"}));
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  },{delay,batch});
  if(delay)await p.waitForFunction(()=>!!window.releaseCopy);
}
async function resume(p){
  await p.evaluate(()=>{window.releaseCopy();delete window.releaseCopy;});
  await p.waitForTimeout(500);
}
await runDesktop(async p=>{
  await p.keyboard.press("Control+Alt+9");
  await send(p);
  await p.locator("#notice").getByText(/请先在本地笔记库/).waitFor();
  await choose(p,"甲");
  await select(p);
  const input=p.locator(src);
  const initial=await input.inputValue();
  for(const action of ["cancel","composition","close","switch","library"]){
    await send(p,true,action==="cancel");
    if(action==="cancel")await p.locator("#editor .imports").getByText("取消导入").click();
    if(action==="composition")await input.evaluate(el=>{
      for(const type of ["compositionstart","compositionend"])el.dispatchEvent(new CompositionEvent(type,{bubbles:true}));
    });
    if(action==="close")await p.locator(".current .closeTab").click();
    if(action==="switch"){
      for(const title of ["项目","项目/嵌套","项目/嵌套/报告.md"])await p.locator('#list [title="'+title+'"]').click();
      await p.locator('#editor .bookPath[title="项目/嵌套/报告.md"]').waitFor();
    }
    if(action==="library")await choose(p,"乙");
    await resume(p);
    if(action==="cancel")assert.equal(await p.locator("#editor .imports").getByText(/已取消/).count(),2);
    if(action==="library")await choose(p,"甲");
    await select(p);
    assert.deepEqual(await readdir(folder),[],action);
    assert.equal(await input.inputValue(),initial);
    console.log("A05",action,"late copy blocked");
  }
  await deny(folder,"CreateFiles",async()=>{
    await send(p);
    await p.locator("#editor .imports").getByText("重试").waitFor();
    assert.deepEqual(await readdir(folder),[]);
  });
  await send(p,true);
  await input.fill("新输入");
  await resume(p);
  assert.equal(await input.inputValue(),"新输入");
  await p.locator("#editor .imports").getByText(/已取消/).waitFor();
  await p.keyboard.press("Control+s");
  await p.locator("#state").getByText("已保存",{exact:true}).waitFor();
  await send(p,true);
  await input.evaluate(el=>el.setSelectionRange(2,2));
  await resume(p);
  assert.equal(await input.inputValue(),"新输入");
  const retry=p.locator("#editor .imports").getByText("插入链接");
  await retry.waitFor();
  const expected="新输[文件.txt](../_attachments/文件.txt)入";
  await deny(join(a,"备选"),"CreateFiles",async()=>{
    await retry.click();
    await p.locator("#editor .imports").getByText(/已插入/).waitFor();
    await p.keyboard.press("Control+s");
    await p.locator("#notice").getByText(/附件已复制，正文未保存/).waitFor();
    assert.equal(await input.inputValue(),expected);
    assert.equal(await readFile(join(a,path),"utf8"),"新输入");
  });
  await p.getByText("确认合并并保存",{exact:true}).click();
  await p.locator("#state").getByText("已保存",{exact:true}).waitFor();
  assert.equal(await readFile(join(a,path),"utf8"),expected);
  assert.deepEqual(await readdir(folder),["文件.txt"]);
  await verify();
  console.log("A04/A05 unbound, denied, edit, selection, retry without duplicate OK");
},{prepare});
