import {chmodSync,readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {desktop,preview,confirm,expect,suite} from "./workspace.mjs";
import {state,button,close} from "../sync/ui-driver.mjs";
import {at,select} from "../m2/stage24.mjs";
import {K,N,J,F,hash} from "../sync/fixtures.mjs";

await suite(async()=>{
  await desktop("DAV07.rebind",async({p,caseId,settings,leave,click,system,probe,accounts,remote,fault,trace})=>{
    const alternate=randomUUID();
    const before=await remote({secondary:alternate});
    const ui=p.locator("#dav");
    const rebind=async dir=>{
      await settings();
      await click("修改配置或密码");
      await ui.locator("input").nth(1).fill("R/"+dir);
      await ui.getByText(/隔离旧记录/).waitFor();
      await ui.getByLabel("应用密码").fill(accounts.A);
      await click("测试连接");
      await click("确认保存绑定");
      await ui.getByText("断开绑定").waitFor();
      await p.waitForFunction(()=>panel.info.last===null&&!panel.davWritable);
      assert.deepEqual((await state(p)).info,{endpoint:"WebDAV",last:null,error:"",pending:null,log:[]});
      await leave();
    };
    assert.deepEqual(await preview(p),{});await close(p);
    await rebind(alternate);
    assert.deepEqual(Object.values(await preview(p)),Array(5).fill("upload"));
    assert.equal(await p.locator("#syncDialog .primary").count(),0);
    await close(p);
    await rebind(caseId);
    assert.deepEqual(Object.values(await preview(p)),Array(5).fill("align"));
    await close(p);
    assert.deepEqual((await remote()).files,before.files);
    await settings();await probe();await preview(p);await confirm(p);await close(p);
    await fault("hold","PROPFIND","");await p.locator("#sync").click();
    await remote({wait:true});
    try{
      const result=await p.evaluate(async()=>{
        const send=command=>window.__TAURI__.core.invoke("webdav_settings",{epoch:space.book,command});
        try{await send({action:"test",secret:"fixture",request:crypto.randomUUID(),draft:{service:"",account:"",directory:""}});}
        catch(e){return String(e);}
      });
      assert.equal(result,"busy");
      await button(p,"取消");await expect(p,"failed","cancelled");
    }finally{await fault("off","none","");}
    await close(p);
    trace.push({alternate:5,original:5,during:"busy"});
  });
  await desktop("DAV07.move",async({p,root,third,remote,trace})=>{
    const dest="归档/会议.md";
    await select(p,N);
    await at(p,N).click({button:"right"});
    await p.locator("#popup").getByText("移动到文件夹").click();
    await p.locator("#change select").selectOption({label:"归档"});
    const choose=name=>p.locator("#change").getByRole("button",{name,exact:true}).click();
    await choose("预览");
    assert.ok((await p.locator("#change .linkReview").innerText()).includes(J));
    await choose("确认移动到文件夹");
    await p.locator("#change").waitFor({state:"detached"});
    const index=readFileSync(root("A/"+J),"utf8");
    assert.equal(index,F[J].toString().replace("项目%20甲/","归档/"));
    await third("DELETE",N);
    const items=await preview(p);
    assert.deepEqual(items,{[N]:"align",[dest]:"upload",[J]:"upload"});
    await confirm(p);await close(p);
    const r=await remote();
    assert.ok(!r.files[N]);assert.equal(r.files[dest].sha256,hash(F[N]));
    await select(p,J);
    await p.locator("#editor .vditor-preview a").getByText("去会议").click();
    await p.locator('#editor .bookPath[title="'+dest+'"]').waitFor();
    trace.push({items,link:index});
  });
  await desktop("DAV07.queue",async({p,remote,root,trace})=>{
    await select(p,K);await select(p,N);
    const start=await remote();
    const key=await p.evaluate(async()=>{
      const n=space.active,key=crypto.randomUUID();
      await window.__TAURI__.core.invoke("library_io",{epoch:space.book,request:{action:"checkpoint",key,
        document:n.key,name:n.name,text:n.saved+"恢复草稿",base:n.saved,review:false}});
      return key;
    });
    await p.locator("#sync").click();await expect(p,"failed","recovery");await close(p);
    assert.ok(await p.evaluate(async key=>{
      const draft=(await space.catalog()).drafts.find(d=>d.key===key);
      await window.__TAURI__.core.invoke("library_io",{epoch:space.book,request:{action:"discard_draft",key}});
      return draft?.text.endsWith("恢复草稿");
    },key));
    const source=p.locator("#editor textarea.vditor-sv");
    const text=await source.inputValue();
    await source.fill(text+"本机修改");
    await select(p,K);
    await p.locator("#sync").click();await expect(p,"failed","unsaved");await close(p);
    await select(p,N);assert.equal(await source.inputValue(),text+"本机修改");
    await source.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      el.value+="xin";
      el.dispatchEvent(new InputEvent("input",{isComposing:true,bubbles:true,data:"xin"}));
    });
    await p.locator("#sync").click();
    await expect(p,"failed","composing");
    assert.equal((await remote()).http.length,start.http.length);
    await source.evaluate(el=>{
      el.value=el.value.slice(0,-3);
      el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:""}));
    });
    if(await p.locator("#syncDialog").isVisible())await close(p);
    await p.locator("#sync").click();await expect(p,"failed","unsaved");
    chmodSync(root("A/"+N),0o444);
    try{await button(p,"保存并比较");await expect(p,"failed","save");}
    finally{chmodSync(root("A/"+N),0o644);}
    assert.deepEqual(readFileSync(root("A/"+N)),F[N]);
    assert.equal(await source.inputValue(),text+"本机修改");
    assert.equal((await remote()).http.length,start.http.length);
    await close(p);
    assert.equal(await p.evaluate(async()=>{
      const save=space.channel(space.active).flush("save");
      const proposal=panel.compare();
      const ok=await save;await proposal;return ok;
    }),true);
    await expect(p,"preview");
    assert.deepEqual(await p.evaluate(()=>panel.view.items),{[N]:"upload"});
    await confirm(p);await close(p);
    trace.push({queued:true,composition:"synthetic"});
  });
});
