// V03. Focus a starting control then use keyboard events throughout each operation.
import {runDesktop} from "../desktop.mjs";
import {writable} from "./writable.mjs";
import {at,pick} from "./stage24.mjs";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import assert from "node:assert/strict";
const {a,prepare,verify}=await writable();
const name="项目/计划.md",text="## 目标\n\n键盘复核";
await writeFile(join(a,name),text);
await runDesktop(async p=>{
  await pick(p,"甲");
  const press=k=>p.keyboard.press(k);
  const enter=selector=>p.locator(selector).press("Enter");
  const c=await p.context().newCDPSession(p);
  const settings='#tools [title="全局设置"]';
  const remote=[];
  p.on("request",r=>{const url=new URL(r.url());if(/^https?:$/.test(url.protocol)&&!["tauri.localhost","ipc.localhost"].includes(url.hostname))remote.push(url.hostname);});
  for(const [width,height] of [[760,540],[1100,820],[1524,1083]])for(const deviceScaleFactor of [1,1.5]){
    await c.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
    for(let i=0;i<2;i++){
      await enter('#tools [title="切换主题"]');
      await enter(settings);
      await p.locator("dialog.preferences").waitFor();
      await press("Tab");await press("Escape");
      await p.locator(settings+":focus").waitFor();
      await p.locator(".preferences").waitFor({state:"detached"});
      await enter("#sync");await p.locator(".preferences").waitFor();
      await press("Escape");await p.locator("#sync:focus").waitFor();
      await p.locator(".preferences").waitFor({state:"detached"});
      assert.equal(await p.locator("#syncStatus").innerText(),"仅本地");
      await press("Control+k");await p.locator("#search:focus").waitFor();
      await p.keyboard.insertText("键盘复核");
      await p.locator('.bookHit[title="'+name+'"]').waitFor();
      await press("Escape");
      await p.locator("#search:focus").waitFor();
      await enter('#left [title="最近删除"]');
      await p.locator("#change").waitFor();await press("Escape");
      await p.locator('#left [title="最近删除"]:focus').waitFor();
      await enter("#space");await press("ArrowDown");await press("Escape");
      await p.locator("#space:focus").waitFor();
    }
    console.log("V03 keyboard search, dialogs, focus, menus and local sync",width,deviceScaleFactor);
  }
  assert.deepEqual(remote,[]);
  await at(p,"项目").press("Enter");
  await at(p,name).press("Enter");
  await p.locator('#editor .bookPath[title="'+name+'"]').waitFor();
  const more='#editor [title="更多操作"]';
  for(const cancel of [true,false]){
    await enter(more);await p.locator("#popup button:focus").waitFor();
    await press("ArrowUp");await press("Enter");await p.locator("#change .linkReview").waitFor({state:"attached"});
    if(cancel)await press("Escape");else await enter("#change .actions .primary");
    await p.locator("#change").waitFor({state:"detached"});
  }
  await enter('#left [title="最近删除"]');await enter("#change .binRow");
  await enter("#change .actions .primary");await p.locator("#change .linkReview").waitFor({state:"attached"});
  await enter("#change .actions .primary");await p.locator("#change").waitFor({state:"detached"});
  assert.equal(await readFile(join(a,name),"utf8"),text);
  await enter("#space");await p.locator("#popup button:focus").waitFor();
  for(let i=0;i<3;i++)await press("ArrowDown");
  await press("ArrowRight");
  await p.locator("#formats button:focus").waitFor();
  if(!(await p.locator("#formats button:focus").innerText()).startsWith("乙"))await press("ArrowDown");
  await press("Enter");
  await p.locator("#space").getByText("乙",{exact:true}).waitFor();
  await verify();
  console.log("V03 keyboard tree, delete preview, cancel, restore, workspace switch OK");
},{prepare});
