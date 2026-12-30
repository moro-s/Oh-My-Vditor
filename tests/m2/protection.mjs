import assert from "node:assert/strict";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename, symlink, unlink, readdir } from "node:fs/promises";
import { runDesktop } from "../desktop.mjs";
import { writable, deny, original } from "./writable.mjs";
import { manifest } from "./fixtures.mjs";

const path="项目/嵌套/报告.md";
async function verifyCommands(){
  const {a,b,prepare,verify}=await writable();
  const file=join(a,path);
  const before=manifest(a);

  // Replay opaque requests against the real desktop command boundary, with
  // only this fixture's test profile authorized. No real library is opened.
  await runDesktop(async page=>{
    const call=(command,args)=>page.evaluate(([cmd,args])=>window.__TAURI__.core.invoke(cmd,args),[command,args]);
    const scan=(key,previous=null)=>call("scan_library",{key,previous,request:randomUUID()});
    const reject=async (op,reason)=>{
      const message=await op.then(()=>null,e=>String(e));
      assert.ok(message && reason.test(message),String(message));
    };
    await reject(scan("无效"),/移除/);
    let tree=await scan("甲");
    const id=p=>tree.nodes.find(n=>n.path===p).id;
    const open=node=>call("open_node",{epoch:tree.epoch,id:node});
    const plan=(kind,source="",parent="",name="")=>call("plan_change",{epoch:tree.epoch,change:{kind,source,parent,name}});
    const apply=({token})=>call("apply_change",{epoch:tree.epoch,token});
    const save=(epoch,node,handle)=>call("library_io",{epoch,request:{action:"save_document",node,handle,text:"禁止写入"}});
    const epoch=tree.epoch,node=id(path),{handle}=await open(node);
    await reject(save(epoch,id("备选/报告.md"),handle),/不匹配/);
    await reject(save(epoch,node,randomUUID()),/授权/);
    await reject(open("../哨兵.md"),/无效/);
    const resource=(epoch,node,request)=>call("attachment",{epoch,node,request});
    const preview={action:"resources",text:"![](../../归档/共享.png)"};
    await reject(resource(epoch,"../哨兵.md",preview),/失效/);
    for(const bad of ["../","%2e%2e%2f","C:\\","\\\\host\\share","CON","bad:s"]){
      await reject(plan("note","",bad,"新建"),/无效目标/);
      await reject(resource(epoch,node,{action:"start",name:bad+"/x.txt",size:1}),/名称/);
      await reject(resource(epoch,node,{action:"open",href:bad+"/x.txt"}),/链接/);
      await reject(plan("move",bad,"","改名"),/失效/);
      await reject(plan("restore",bad,"","改名"),/无效回收/);
    }
    await deny(join(a,"归档"),"CreateFiles",async()=>{
      await reject(apply(await plan("note","",id("归档"),"只读")),/拒绝|denied|os error 5/i);
    });
    await deny(join(a,"项目/嵌套"),"CreateFiles",async()=>{
      await reject(save(epoch,node,handle),/只读|安全写入|拒绝|denied/i);
    });
    assert.equal(await readFile(file,"utf8"),original);
    const stale=await plan("note","",id("归档"),"新建");
    await plan("folder","","","过期");
    await reject(apply(stale),/失效/);
    const target=await plan("move",node,id("归档"),"报告.md");
    await rename(join(a,"归档"),join(a,"旧归档"));
    await symlink(b,join(a,"归档"),"junction");
    try {
      await reject(apply(target),/联接|重解析/);
      const result=await resource(epoch,node,preview);
      assert.deepEqual(result.images,{});
      assert.match(result.warnings.join(" "),/联接|重解析/);
    }
    finally {await unlink(join(a,"归档"));await rename(join(a,"旧归档"),join(a,"归档"));}
    const outdated=await plan("delete",node);
    tree=await scan("乙",epoch);
    await reject(save(epoch,node,handle),/切换/);
    await reject(resource(epoch,node,preview),/切换/);
    await reject(resource(tree.epoch,node,preview),/失效/);
    await reject(save(tree.epoch,id(path),handle),/授权/);
    await reject(call("search_library",{epoch,query:"报告"}),/切换/);
    await reject(apply(outdated),/失效/);
    await reject(open(node),/无效/);
    assert.deepEqual(manifest(a),before);
    await verify();
    console.log("B03/B04/B05 stale plans, forged grants, target junction and cross-workspace requests denied");

    tree=await scan("甲",tree.epoch);
    const remove=async p=>apply(await plan("delete",id(p)));
    await remove("归档");
    tree=await scan("甲");
    const trash=join(a,".omv/trash"), entries=await readdir(trash);
    assert.equal(entries.length,1);
    await deny(trash,"CreateDirectories",async()=>{
      await reject(remove(path),/拒绝|denied|os error 5/i);
    });
    assert.deepEqual(await readdir(trash),entries);
    const kept=join(a,".omv/原回收区");
    await rename(trash,kept);
    await writeFile(trash,"用户文件");
    await reject(remove(path),/目录|回收/);
    assert.equal(await readFile(trash,"utf8"),"用户文件");
    await rename(trash,join(a,".omv/用户文件"));
    await rename(kept,trash);
    const record=(await call("list_trash",{epoch:tree.epoch}))[0];
    await reject(plan("restore",record.id,"","../越界"),/名称/);
    await reject(plan("restore",record.id,"../","归档"),/无效目标/);
    await apply(await plan("restore",record.id,"","归档"));
    assert.equal(await readFile(file,"utf8"),original);
    await verify();
    console.log("N06/N07 ACL refusal, occupied trash, invalid restore and safe retry OK");
  },{prepare});
}

const src="#editor textarea.vditor-sv";
const click=(p,selector,label)=>p.locator(selector).getByText(label,{exact:true}).click();
async function choose(p,name){
  await p.locator("#space").click();
  await click(p,"#popup","工作区设置");
  await p.locator(".workspaceName").filter({hasText:name}).click();
}
async function verifyDrafts(){
  const {a,prepare,verify}=await writable();
  const file=join(a,path);
  let profile;
  await runDesktop(async p=>{
    await choose(p,"甲");
    await p.locator("#left [title=重新扫描]").waitFor();
    await p.locator('#tools [title="全局设置"]').click();
    await click(p,"#tabs","保存与恢复");
    await p.locator(".savePrefs input").first().uncheck();
    await click(p,".preferences","完成");
    for(const name of ["项目","项目/嵌套",path])await p.locator('#list [title="'+name+'"]').click();
    await p.locator("#editor:not([inert]) .bookPath").waitFor();
    await p.keyboard.press("Control+Alt+9");
    await p.locator(src).waitFor();
    await deny(join(profile,"workspace-甲"),"CreateFiles",async()=>{
      await p.locator(src).fill("待保存");
      await choose(p,"乙");
      await click(p,"#pending","保留草稿");
      await p.locator("#pending .problem").waitFor();
      await click(p,"#pending","取消");
      assert.equal(await p.locator(src).inputValue(),"待保存");
    });
    await p.locator(src).fill("未提交甲");
    await choose(p,"乙");
    await click(p,"#pending","保留草稿");
    await p.locator("#space").getByText("乙",{exact:true}).waitFor();
    assert.equal(await p.locator(".docTab").count(),0);
    await click(p,"#menus","文件");await click(p,"#popup","恢复草稿");
    await p.locator("#files fieldset:enabled").getByText("暂无可用的恢复草稿").waitFor();
    await p.locator('#files [title="关闭"]').click();
    await p.locator("#files").waitFor({state:"hidden"});
    await choose(p,"甲");
    await p.locator("#files .versions").waitFor();
    assert.equal(await p.locator("#files textarea").inputValue(),"\uFEFF未提交甲");
    await click(p,"#files","恢复到编辑区");
    await p.waitForFunction(sel=>document.querySelector(sel)?.value==="未提交甲",src);
    assert.equal(await readFile(file,"utf8"),original);
    console.log("B05 failed checkpoint, cancel, retain, isolation and draft restoration OK");
    await writeFile(file,"外部版本");
    await p.locator("#left [title=重新扫描]").click();
    await p.locator("#state").getByText("保存失败").waitFor();
    await p.keyboard.press("Control+s");
    // The comparison opens before the asynchronous disk read completes.
    await p.locator("#files fieldset:enabled .compareFiles").waitFor();
    assert.deepEqual(await p.locator(".compareFiles textarea").evaluateAll(rows=>rows.map(el=>el.value)),["外部版本","未提交甲"]);
    assert.equal(await readFile(file,"utf8"),"外部版本");
    await p.locator(".compareFiles textarea").last().fill("人工合并");
    await click(p,"#files","确认合并并保存");
    await p.locator("#files").waitFor({state:"hidden"});
    assert.equal(await readFile(file,"utf8"),"人工合并");
    await verify();
    console.log("B06 conflict after external write, buffer retained, compare and explicit merge OK");
    await p.locator(src).fill("移除前草稿");
    await p.locator("#state").getByText(/已留草稿/).waitFor();
    const local=join(profile,"workspace-甲");
    const snapshots=(await readdir(local)).filter(n=>/^(draft|history)-/.test(n));
    assert.ok(snapshots.some(n=>n.startsWith("draft-")) && snapshots.some(n=>n.startsWith("history-")));
    const copies=await Promise.all(snapshots.map(n=>readFile(join(local,n))));
    await p.locator("#space").click();
    await click(p,"#popup","工作区设置");
    await p.locator(".workspaceRow").filter({hasText:"甲"}).locator('[title="移除工作区"]').click();
    await click(p,".bookButtons","确认移除");
    await click(p,"#pending","保留草稿");
    await p.locator("#space").getByText("本次会话").waitFor();
    for(const [i,n] of snapshots.entries()) assert.deepEqual(await readFile(join(local,n)),copies[i]);
    assert.equal(await readFile(file,"utf8"),"人工合并");
    await verify();
    console.log("B07 removed grant with history, draft and file intact");
  },{prepare:async dir=>{profile=dir;await prepare(dir);}});
}

async function verifyQueue(){
  const {a,prepare,verify}=await writable();
  await runDesktop(async p=>{
    await choose(p,"甲");
    for(const name of ["备选","备选/报告.md"])await p.locator('#list [title="'+name+'"]').click();
    await p.locator("#editor:not([inert]) .bookPath").waitFor();
    await p.keyboard.press("Control+Alt+9");
    await p.locator(src).fill("切库前提交");
    await choose(p,"乙");
    await p.locator("#space").getByText("乙",{exact:true}).waitFor();
    assert.equal(await readFile(join(a,"备选/报告.md"),"utf8"),"切库前提交");
    await verify();
    await choose(p,"甲");
    await p.waitForFunction(sel=>document.querySelector(sel)?.value==="切库前提交",src);
    await verify();
    console.log("B05 queued library write drained before switching and reopening OK");
  },{prepare});
}

await verifyCommands();
await verifyDrafts();
await verifyQueue();
