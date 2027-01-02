import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,writeFile,readFile,rm,mkdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {runDesktop} from "../desktop.mjs";
import {menu,register,pick,select,invoke} from "../m2/stage24.mjs";

const build=execFileSync("cargo",["test","--offline","--locked","--bin","oh-my-vditor","--manifest-path","src-tauri/Cargo.toml","--no-run","--message-format=json-render-diagnostics"],{encoding:"utf8",maxBuffer:16777216});
process.env.M0_TEST_EXE=build.trim().split(/\r?\n/).map(x=>JSON.parse(x)).find(x=>x.profile?.test&&x.executable).executable;
const root=await mkdtemp(join(tmpdir(),"je-desktop-"));
const name="普通.md",text="# 普通 Markdown\n\n原文保持不变。\n";
const args=["--exact","--ignored","library::exchange::tests::je_desktop_worker"];
const shot=resolve(".m0-test/je-desktop");
const open=async p=>{
  await p.locator("#menus button").first().click();
  await menu(p,"Joplin 加密交换");
  await p.locator("dialog.exchange").waitFor();
};
const resp=json=>({headers:{"Tauri-Response":"ok","Access-Control-Allow-Origin":"*","Access-Control-Expose-Headers":"Tauri-Response"},json});
const stale=p=>assert.rejects(invoke(p)("exchange",{request:{action:"commit",token:"00000000-0000-4000-8000-000000000000",active:""}}),/失效/);
try{
  await mkdir(shot,{recursive:true});
  await writeFile(join(root,name),text);
  await runDesktop(async p=>{
    p.setDefaultTimeout(5500);
    await pick(p);
    await select(p,name);
    const epoch=await p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").book);
    const binding=()=>invoke(p)("s3_settings",{epoch,command:{action:"status"}});
    const before=await binding();
    await open(p);
    const dialog=p.locator("dialog.exchange");
    const click=s=>dialog.getByRole("button",{name:s,exact:true}).click();
    assert.equal(await dialog.locator("input").count(),0);
    await dialog.screenshot({path:join(shot,"start.png")});
    await click("加密导出");
    await dialog.getByText(/支持正文修改/).waitFor();
    const id="a".repeat(32),next="b".repeat(32);
    // Stub just the native picker result. No system prompts or user credentials.
    await p.route("http://ipc.localhost/exchange",async route=>{
      const {request}=route.request().postDataJSON();
      assert.equal(request.action,"preview");
      assert.equal(request.export,true);
      await route.fulfill(resp({token:crypto.randomUUID(),keys:[id,next],active:id,folders:2,count:1,tags:2,resources:5,
        warnings:["失效链接"],notes:[{path:"笔记/中文".repeat(13)+".md",tags:["学习","工作"]}]}));
    },{times:1});
    await click("选择副本并预览");
    await dialog.locator("select").selectOption(next);
    assert.equal(await dialog.locator("select").inputValue(),next);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await dialog.screenshot({path:join(shot,"preview.png")});
    await p.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    await stale(p);
    assert.deepEqual(await binding(),before);
    assert.equal(await readFile(join(root,name),"utf8"),text);
    console.log("JE desktop entry, simulated preview, cancel, unbound S3 status, plain Markdown OK");
  },{args,prepare:dir=>register(dir,{a:root}),afterRestart:async p=>{await stale(p);console.log("JE restart rejects invalid ticket OK");}});
}finally{await rm(root,{recursive:true,force:true});}
