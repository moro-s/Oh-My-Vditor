// Only the temporary service that passed the race and interrupted PUT qualifies.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {suite,example,writes} from "./transfer-fixture.mjs?workspace";
import {F,N,K,J,P,variants as V,put,hash,content} from "../sync/fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {pick,register,select,menu} from "../m2/stage24.mjs";
import {button,close,idle,state} from "../sync/ui-driver.mjs";

const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
async function expect(p,stage,error=""){
  await p.waitForFunction(()=>!panel.working&&!space.busy,null,{timeout:90000});
  const s=await state(p);
  assert.deepEqual([s.stage,s.error],[stage,error]);
}
async function preview(p,viaMenu=false){
  if(viaMenu){await p.locator("#menus button").first().click();await menu(p,"同步");}
  else await p.locator("#sync").click();
  await p.locator("#syncDialog").waitFor();
  await expect(p,"preview");
  return p.evaluate(()=>panel.view.items);
}
async function confirm(p,stage="complete",error=""){
  await button(p,"确认同步");await expect(p,stage,error);
}
async function desktop(id,test,options={}){
  await example(id,async ctx=>{
    const {worker,setup,caseId,accounts,root,remote,trace}=ctx;
    await options.prepare?.(ctx);
    const service="https://127.0.0.1:"+setup.edge,directory="R/"+caseId;
    process.env.OMV_TEST_DAV_CA=setup.ca;
    process.env.OMV_TEST_DAV_ROOT=service+"/"+directory;
    process.env.M0_TEST_EXE=worker;
    let profile;
    await runDesktop(async(p,context,pid)=>{
      p.setDefaultTimeout(options.fresh?120000:12000);
      await p.evaluate(()=>{
        const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
        window.panel=stores.get("syncPanel");window.books=stores.get("books");window.space=stores.get("workspace");
        space.options.mode="sv";space.options.auto=false;
      });
      const entrances=async()=>{
        for(const viaMenu of [false,true]){
          if(viaMenu){await p.locator("#menus button").first().click();await menu(p,"同步");}
          else await p.locator("#sync").click();
          await p.locator("#syncPrefs").waitFor();
          await p.keyboard.press("Escape");
          await p.locator(".preferences").waitFor({state:"detached"});
          assert.equal(await p.evaluate(()=>document.activeElement.textContent.trim()),viaMenu?"文件":"同步");
        }
        assert.equal((await remote()).http.length,0);
      };
      if(id==="DAV06.sim")await entrances();
      await options.entrance?.({...ctx,p,pid},"single");
      await pick(p);
      await options.entrance?.({...ctx,p,pid},"local");
      if(id==="DAV06.sim")await entrances();
      await p.locator("#sync").click();
      const ui=p.locator("#dav");
      const click=name=>ui.getByRole("button",{name,exact:true}).click();
      const system=(script,extra=[],input)=>execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/"+script+".ps1","-ProcessId",String(pid),...extra],{input,windowsHide:true,timeout:18000});
      await p.locator("#syncMethod").selectOption("WebDAV");
      for(const [i,value] of [service,directory,"A"].entries())await ui.locator("input").nth(i).fill(value);
      await ui.getByLabel("应用密码").fill(accounts.A);
      await click("测试连接");
      await click("确认保存绑定");
      await ui.getByText("断开绑定").waitFor();
      const settings=async()=>{await p.locator("#syncStatus").click();await ui.waitFor();};
      const leave=async()=>{await p.keyboard.press("Escape");await p.locator(".preferences").waitFor({state:"detached"});};
      const probe=async()=>{
        await click("检查写入能力");system("probe-dialog",["-Answer","Yes"]);
        await ui.getByText(/已保留空测试目录/).waitFor();
        assert.ok(await p.evaluate(()=>panel.davWritable));
        await leave();
      };
      let failure;
      try{
        if(options.entrance){
          await leave();
          await options.entrance({...ctx,p,pid},"readonly");
          await settings();
        }
        if(id==="DAV06.2"||id==="DAV06.sim"){
          await leave();
          assert.equal(Object.keys(await preview(p,true)).length,5);
          assert.equal(await p.locator("#syncDialog .primary").count(),0);
          await close(p);
          assert.equal(writes(await remote()).length,0);
          await settings();
        }
        await probe();
        if(options.fresh){
          await test({...ctx,p,context,profile,pid,settings,leave,probe});
          return;
        }
        const n=writes(await remote()).length;
        const items=await preview(p);
        assert.equal(Object.keys(items).length,5);
        assert.equal(writes(await remote()).length,n);
        await confirm(p);
        const base=(await state(p)).info.last;
        assert.ok(base);
        await close(p);
        const b=await ctx.connect("B");
        assert.equal((await b.sync()).verified,5);
        await test({...ctx,p,context,profile,pid,base,settings,leave,probe,system,click});
        const next=await b.preview();
        const confirm_deletes=next.plan.steps.filter(s=>s.action==="delete_local").map(s=>s.path);
        await b.confirm(next,{approval:{updates:true,confirm_deletes}});
        const first=await remote(),counts=writes(first).length;
        for(let i=0;i<2;i++){
          assert.deepEqual(await preview(p),{});
          await button(p,"完成核对");await expect(p,"complete");await close(p);
          assert.equal((await b.sync()).verified,0);
        }
        const last=await remote();
        assert.equal(writes(last).length,counts);
        for(const side of ["A","B"])assert.deepEqual(content(await ctx.local(side)),content(last.files));
        assert.equal((await state(p)).info.pending,0);
        const log=await p.evaluate(()=>panel.info.log);
        for(const entry of log)assert.deepEqual(Object.keys(entry).sort(),["code","count","stage"]);
        assert.ok(!JSON.stringify(log).includes(accounts.A));
        trace.push(...log);
      }catch(e){
        failure=e;
        console.error(id,await state(p),e.name,e.stack?.match(/[\w-]+\.mjs:\d+/g)?.slice(0,4));
        throw e;
      }finally{
        try{
          if(await p.evaluate(()=>panel.visible)){
            await idle(p);await p.evaluate(()=>panel.dismiss());
          }
          if(!await ui.isVisible())await settings();
          await click("断开绑定");await click("确认断开");
          await p.locator("#syncMethod:enabled").waitFor({timeout:12000});
        }catch(cleanup){
          const code=await p.evaluate(async({service,directory})=>{
            const call=command=>window.__TAURI__.core.invoke("webdav_settings",{epoch:space.book,command});
            const {revision,draft}=await call({action:"status"});
            if(!draft)return "already removed";
            if(draft.service!==service||draft.directory!==directory||draft.account!=="A")return "different binding";
            await call({action:"disconnect",revision,remove:true});
            return "removed by revision";
          },{service,directory}).catch(e=>String(e));
          console.error("disconnect fallback",code);
          throw failure??cleanup;
        }
        const file=readdirSync(profile).find(n=>/^dav-v1-.*\.json$/.test(n));
        assert.deepEqual(JSON.parse(readFileSync(join(profile,file))),{binding:null,retired:[]});
        assert.equal((await state(p)).info.last,null);
      }
    },{args,prepare:dir=>{profile=dir;return register(dir,{a:root("A"),b:root("B")});},
      replacedImage:/^http:\/\/tauri\.localhost\/_attachments\/[^/]+\.png$/});
  },{empty:true,isolated:true,edge:true});
}

export {desktop,preview,confirm,expect,suite};
if(import.meta.main)await suite(async()=>{
  await desktop("DAV06.2",async({p,root,third,remote,base})=>{
    const added="周报.md";
    writeFileSync(root("A/"+N),V.N甲);
    writeFileSync(root("A/"+P),V.blue);
    writeFileSync(root("A/"+K),V.K甲);
    await third("replace",K,"远端也修改了\n");
    await third("DELETE",J);
    await third("PUT",added,V.U);
    await delay(2100);
    const items=await preview(p);
    assert.deepEqual(items,{[K]:"conflict",[N]:"upload",[P]:"upload",[J]:"delete_local",[added]:"download"});
    const before=await remote();
    const choose=async paths=>p.evaluate(paths=>{
      const list=panel.view.plan.steps;
      return panel.confirm(list.flatMap((s,i)=>paths.includes(s.path)?[i]:[]),[]);
    },paths);
    await choose([N,added]);
    await expect(p,"failed","dependency");
    assert.deepEqual((await remote()).files,before.files);
    await close(p);await preview(p);
    await choose([P,N,added]);
    await expect(p,"partial","partial");
    assert.equal((await state(p)).info.pending,2);
    assert.equal((await state(p)).info.last,base);
    assert.deepEqual(readFileSync(root("A/"+added)),V.U);
    assert.deepEqual(readFileSync(root("A/"+J)),F[J]);
    await close(p);await preview(p);
    await button(p,"查看差异");await button(p,"手动合并");
    await p.locator("#mergeBody").fill("合并后的待办\n");
    await p.keyboard.press("Escape");await button(p,"继续编辑");
    assert.equal(await p.locator("#mergeBody").inputValue(),"合并后的待办\n");
    await button(p,"应用合并稿");await idle(p);
    await button(p,"确认处理冲突");await expect(p,"partial","partial");
    await close(p);assert.deepEqual(await preview(p),{[J]:"delete_local"});
    await p.locator("#syncDialog label input").check();
    await p.evaluate(path=>Promise.all([panel.confirm([0],[path]),panel.confirm([0],[path])]),J);
    await expect(p,"complete");
    assert.ok((await state(p)).info.last>base);
    assert.equal((await remote()).files[K].sha256,hash(Buffer.from("合并后的待办\n")));
    await close(p);
  });

  await desktop("DAV06.3",async({p,root,third,remote,fault})=>{
    await select(p,K);await select(p,N);
    await p.waitForFunction(()=>space.active.ready&&books.indexStatus&&!books.indexing);
    await p.evaluate(async()=>{
      const node=space.active.node;
      await books.organize("tag",{name:"本地标签",color:"#476389"});
      await books.organize("assign",{node,tags:[books.prefs.tags[0].id]});
      await books.organize("star",{node});
      space.active.pinned=true;
      await space.rememberBook();
    });
    const extra="新增.md";
    put(root("A"),extra,"独立上传\n");
    assert.deepEqual(await preview(p),{[extra]:"upload"});
    await fault("slow","PUT",extra);
    await button(p,"确认同步");
    await button(p,"继续编辑当前笔记");
    assert.equal(await p.evaluate(()=>books.run("switch","b")),false);
    const src=p.locator("#editor textarea.vditor-sv");
    await src.fill(V.N乙.toString().replace(/^\uFEFF/,"").replaceAll("\r\n","\n"));
    await idle(p);
    await button(p,"查看结果");
    await expect(p,"failed","stale");
    assert.equal((await remote()).files[N].sha256,hash(F[N]));
    await close(p);
    await p.locator("#sync").click();
    await expect(p,"failed","unsaved");
    await button(p,"保存并比较");
    await expect(p,"preview");
    assert.deepEqual(await p.evaluate(()=>panel.view.items),{[N]:"upload"});
    await confirm(p);await close(p);
    const longDoc="长文.md";
    await third("PUT",longDoc,"正文\n\n".repeat(800));
    await delay(2100);
    await preview(p);await confirm(p);await close(p);
    await select(p,longDoc);
    await src.evaluate(el=>el.scrollTop=220);
    await delay(350);
    const scroll=await p.evaluate(()=>space.active.sourceScroll);
    assert.ok(scroll>0);
    await select(p,N);
    await third("replace",P,V.blue);
    await third("replace",N,V.N甲);
    await third("replace",extra,F[J]);
    await third("DELETE",K);
    await delay(2100);
    assert.deepEqual(await preview(p),{[P]:"download",[N]:"download",[extra]:"download",[K]:"delete_local"});
    await p.locator("#syncDialog label input").check();
    await button(p,"确认同步");
    assert.equal(await p.evaluate(()=>!!panel.editable),false);
    await expect(p,"complete");await close(p);
    await p.waitForFunction(()=>space.active.ready&&document.querySelector("#editor .vditor-preview img")?.naturalWidth===1);
    const result=await p.evaluate(async path=>{
      const n=space.active,epoch=space.book,invoke=window.__TAURI__.core.invoke;
      const refs=await invoke("reference",{epoch,requestData:{action:"panel",id:n.node}});
      const hits=await invoke("search_library",{epoch,query:"甲稿"});
      const c=document.createElement("canvas").getContext("2d");
      c.drawImage(document.querySelector("#editor .vditor-preview img"),0,0);
      return {path:n.relative,pinned:n.pinned,flags:books.prefs.notes[n.node],saved:n.saved,
        paths:space.opened.map(t=>t.relative),scroll:space.opened.find(t=>t.relative===path)?.sourceScroll,
        refs:refs.incoming.map(h=>space.paths[h.source]).sort(),hits:hits.map(h=>space.paths[h.id]),
        color:[...c.getImageData(0,0,1,1).data]};
    },longDoc);
    assert.equal(result.path,N);assert.ok(result.pinned&&result.flags.star&&result.flags.tags.length===1);
    assert.equal(result.saved,V.N甲.toString());assert.equal(result.scroll,scroll);
    assert.ok(!result.paths.includes(K));assert.deepEqual(result.hits,[N]);
    assert.deepEqual(result.refs,[extra,J].sort());assert.deepEqual(result.color,[0,0,255,255]);
  });

  await desktop("DAV06.6",async({p,root,base,remote,fault,settings,leave,probe,accounts})=>{
    const marker="DAV06-PRIVATE-7852",first="a.md",second="b.md";
    put(root("A"),first,marker);put(root("A"),second,"second");
    const before=await remote();
    await preview(p);
    await fault("reject","PUT",first);
    await confirm(p,"failed","denied");
    assert.equal((await state(p)).info.last,base);
    assert.deepEqual((await remote()).files,before.files);
    await close(p);
    await settings();await probe();
    await preview(p);
    await p.evaluate(()=>panel.confirm([0],[]));
    await expect(p,"partial","partial");
    assert.equal((await state(p)).info.pending,1);
    assert.equal((await state(p)).info.last,base);
    await close(p);
    await preview(p);await fault("drop-after","PUT",second);
    await confirm(p,"failed","unknown-result");
    assert.equal((await state(p)).info.last,base);
    const committed=await remote();
    assert.equal(committed.files[second].sha256,hash(Buffer.from("second")));
    await button(p,"复核提交结果");await expect(p,"preview");
    assert.deepEqual(await p.evaluate(()=>panel.view.items),{});
    assert.deepEqual(writes(await remote()),writes(committed));
    await button(p,"完成核对");await expect(p,"complete");await close(p);
    const original=(await state(p)).info;
    assert.equal(original.error,"");assert.equal(original.pending,0);
    const old=await p.evaluate(()=>space.book);
    await pick(p,await p.evaluate(()=>books.list.findIndex(x=>x.key==="b")));
    await p.evaluate(epoch=>panel.connect(epoch,"invalid-previous-callback"),old);
    assert.deepEqual((await state(p)).info,{endpoint:"",last:null,pending:null,error:"",log:[]});
    await pick(p,await p.evaluate(()=>books.list.findIndex(x=>x.key==="a")));
    await p.waitForFunction(()=>panel.info.endpoint==="WebDAV");
    assert.deepEqual((await state(p)).info,original);
    await settings();
    await p.evaluate(()=>{
      const core=window.__TAURI__.core;
      window.__TAURI__.core={...core,invoke:(cmd,args,...rest)=>{
        if(cmd==="save_copy"){window.diagnostic=args.text;return Promise.resolve(null);}
        return core.invoke(cmd,args,...rest);
      }};
    });
    await p.getByRole("button",{name:"导出脱敏诊断"}).click();
    const text=await p.evaluate(()=>window.diagnostic);
    assert.ok(text.includes('"denied"')&&text.includes('"unknown-result"')&&text.includes('"partial"'));
    assert.ok([marker,accounts.A,"://",".md","Authorization"].every(word=>!text.includes(word)));
    writeFileSync(root("evidence/diagnostic.md"),text);
    await leave();
  });

  await desktop("DAV06.sim",async({p,root,third,fault,remote,trace})=>{
    // Supplementary coverage only, never counted as real IME or display evidence.
    const paths=Array.from({length:8},(_,i)=>"中文资料与系统设计".repeat(5)+"-"+i+".md");
    for(const path of paths)put(root("A"),path,"新文档\n");
    writeFileSync(root("A/"+K),V.K甲);
    await third("replace",K,"远端待办\n");
    await delay(2100);
    assert.ok(await p.evaluate(()=>books.run("refresh")));
    await p.evaluate(()=>space.prefs.wrapTabs=true);
    for(const path of paths)await select(p,path);
    const cdp=await p.context().newCDPSession(p);
    const before=await remote();
    const check=async()=>{
      const m=await p.evaluate(()=>{
        const box=document.querySelector("#syncDialog");
        const rows=document.querySelector("#documents").offsetHeight/document.querySelector(".docTab").offsetHeight;
        const hit=[...box.querySelectorAll(".foot button")].every(el=>{
          const r=el.getBoundingClientRect();
          return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth+1&&
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
        });
        return {rows,hit,scale:devicePixelRatio,overflow:box.scrollWidth-box.clientWidth};
      });
      assert.ok(m.rows>=2&&m.hit&&m.overflow<=1);
      return m;
    };
    for(const scale of [1,1.5]){
      await cdp.send("Emulation.setDeviceMetricsOverride",{width:1280,height:720,deviceScaleFactor:scale,mobile:false});
      for(const compact of [false,true])for(const light of [false,true]){
        await p.evaluate(opts=>Object.assign(space.prefs,opts),{compact,light});
        await fault("status-503","PROPFIND","");
        await p.locator("#sync").click();await expect(p,"failed","later");
        await check();await button(p,"重新比较");await expect(p,"preview");
        const metrics=await check();
        assert.ok(Math.abs(metrics.scale-scale)<1e-5);
        assert.deepEqual((await p.locator("#syncDialog .step .path").evaluateAll(list=>list.map(el=>el.innerText.replace(el.querySelector('small')?.innerText??'','').trim()))).sort(),[...paths,K].sort());
        await p.keyboard.press("Tab");
        assert.ok(await p.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle!=="none"));
        trace.push({compact,light,metrics});
        await close(p);
      }
    }
    await preview(p,true);
    await p.locator("#syncDialog .inspect").focus();await p.keyboard.press("Enter");
    await p.locator("#goBack:focus").waitFor();
    await p.keyboard.press("Escape");await p.locator(".inspect:focus").waitFor();
    await button(p,"查看差异");await button(p,"手动合并");
    const merge=p.locator("#mergeBody");
    await merge.fill("保留合并稿\n");
    await merge.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      for(const key of ["Escape","Enter"])el.dispatchEvent(new KeyboardEvent("keydown",{key,isComposing:true,bubbles:true}));
      el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true}));
    });
    assert.equal(await merge.inputValue(),"保留合并稿\n");
    await p.keyboard.press("Escape");await p.locator("#continueEdit:focus").waitFor();
    await p.keyboard.press("Enter");assert.equal(await merge.inputValue(),"保留合并稿\n");
    await p.keyboard.press("Escape");await button(p,"放弃修改");await close(p);
    assert.deepEqual((await remote()).files,before.files);
    await preview(p);
    await button(p,"查看差异");await button(p,"保留双方 · 本机为原件");await idle(p);
    await button(p,"确认处理冲突");await expect(p,"partial","partial");
    await close(p);await preview(p);await confirm(p);await close(p);
  });

  await desktop("DAV06.guard",async({p,profile,root,remote,fault,base,third})=>{
    const before=await remote(),added="确认后上传.md";
    put(root("A"),added,"本机新增");
    // A held read must not let a second request queue up or cross workspaces.
    await fault("hold","PROPFIND","");
    await p.locator("#sync").click();
    await remote({wait:true});
    try{
      assert.equal(await p.evaluate(()=>books.run("switch","b")),false);
      await p.evaluate(()=>panel.compare());
      await button(p,"取消");
      await expect(p,"failed","cancelled");
      assert.equal((await state(p)).info.last,base);
    }finally{await fault("release","unused","");}
    await close(p);
    assert.deepEqual(writes(await remote()),writes(before));
    await select(p,N);
    const src=p.locator("#editor textarea.vditor-sv");
    await src.fill(V.N甲.toString().replace(/^\uFEFF/,"").replaceAll("\r\n","\n"));
    await third("replace",N,V.N乙);
    await third("DELETE",K);
    await third("PUT","待下载.md",V.U);
    await delay(2100);
    await p.locator("#sync").click();await expect(p,"failed","unsaved");
    await button(p,"保存并比较");await expect(p,"preview");
    assert.deepEqual(await p.evaluate(()=>panel.view.items),{[N]:"conflict",[K]:"delete_local",[added]:"upload","待下载.md":"download"});
    await button(p,"查看差异");await button(p,"手动合并");
    await p.locator("#mergeBody").fill(V.N合.toString().replace(/^\uFEFF/,"").replaceAll("\r\n","\n"));
    await button(p,"应用合并稿");await idle(p);
    await button(p,"确认处理冲突");
    assert.equal(await p.evaluate(()=>!!panel.editable),false);
    await expect(p,"partial","partial");
    assert.deepEqual(readFileSync(root("A/"+N)),V.N合);
    await close(p);await preview(p);
    await p.evaluate(()=>panel.confirm([panel.view.plan.steps.findIndex(s=>s.action==="download")],[]));
    await expect(p,"partial","partial");await close(p);
    assert.deepEqual(readFileSync(root("A/待下载.md")),V.U);
    await preview(p);await p.locator("#syncDialog label input").check();
    await fault("drop-before","PUT",added);
    await confirm(p,"failed","unknown-result");
    await button(p,"复核提交结果");await expect(p,"preview");
    assert.deepEqual(await p.evaluate(()=>panel.view.items),{[added]:"upload",[K]:"delete_local"});
    await p.locator("#syncDialog label input").check();
    await confirm(p);await close(p);
    const folder=readdirSync(profile).find(n=>/^dav-[a-f0-9]{64}-/.test(n));
    const receipt=join(profile,folder,"dav-transfer.json");
    writeFileSync(receipt,"invalid synthetic receipt");
    const frozen=await remote();
    await p.locator("#sync").click();await expect(p,"failed","state");
    await p.evaluate(()=>{
      const core=window.__TAURI__.core;
      window.__TAURI__.core={...core,invoke:(cmd,args,...rest)=>{
        if(cmd==="save_copy"){window.exported=args.text;return Promise.resolve(null);}
        return core.invoke(cmd,args,...rest);
      }};
    });
    await button(p,"导出本机已保存稿");await idle(p);
    assert.equal(await p.evaluate(()=>window.exported),V.N合.toString());
    p.once("dialog",dialog=>dialog.accept());
    await button(p,"隔离并重建");await expect(p,"preview");
    assert.ok(readdirSync(join(profile,folder)).some(n=>n.endsWith(".invalid")));
    assert.deepEqual(writes(await remote()),writes(frozen));
    assert.ok(await p.evaluate(()=>Object.values(panel.view.items).every(v=>v==="align")));
    await confirm(p);await close(p);
  });
});
