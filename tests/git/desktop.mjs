// GT01.1 and GT01.3. No repository or endpoint supplied by a caller.
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {createServer} from "node:net";
import {once} from "node:events";
import {register,pick,select,invoke} from "../m2/stage24.mjs";
import {runDesktop} from "../desktop.mjs";
import {hash} from "../sync/fixtures.mjs";

assert.equal(process.argv.length,2);
const exe=resolve("src-tauri/target/release/oh-my-vditor.exe");
process.env.M0_TEST_EXE=exe;
const image=await readFile(exe);
assert.ok(image.includes("git_runtime"));
for(const key of ["OMV_TEST_DAV_CA","OMV_GIT_LAB","git01_authorization"])
  assert.ok(!image.includes(key));
const dir=await mkdtemp(resolve(".m0-test/git01-"));
const file=join(dir,"本机.md");
await writeFile(file,"本地原稿\n");
const external=[];
const trap=createServer(socket=>{external.push("tcp");socket.destroy();});
trap.listen(0,"127.0.0.1");
await once(trap,"listening");
const url="https://127.0.0.1:"+trap.address().port+"/R.git";
const scope="#gitRuntime";
try{
  await runDesktop(async(p,context)=>{
    const watch=value=>{
      const u=new URL(value);
      if(/^https?:$/.test(u.protocol)&&!["http://tauri.localhost","http://ipc.localhost"].includes(u.origin))external.push(u.hostname);
    };
    context.on("request",r=>watch(r.url()));
    (await p.evaluate(()=>performance.getEntriesByType("resource").map(e=>e.name))).forEach(watch);
    assert.equal(await p.locator("#syncStatus").innerText(),"仅本地");
    const send=invoke(p);
    await assert.rejects(send("git_runtime",{epoch:"empty"}),/stale/);
    await pick(p);
    const epoch=await p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").book);
    await assert.rejects(send("git_runtime",{epoch:epoch+"old"}),/stale/);
    for(const extra of [{repo:url},{command:"push"},{args:["status"]},{path:dir}])
      await assert.rejects(send("git_runtime",{epoch,...extra}),/denied/);
    for(const name of ["git_sync","git_execute","git_test"])
      await assert.rejects(send(name,{epoch,repo:url}),/not found/i);
    const runtime=await send("git_runtime",{epoch});
    assert.deepEqual(Object.keys(runtime).sort(),["minimum","supported","version"]);
    await p.locator("#sync").click();
    await p.locator("#syncMethod").selectOption("Git");
    const box=p.locator(scope);
    await box.locator("button").click();
    await box.getByText(runtime.supported?/版本符合要求/:/安装或升级/).waitFor();
    console.log("GT01.3",hash(image),runtime);
    // Simulate two detection results in the UI only. Rust checks its threshold separately.

    for(const version of [null,"2.53.0.windows.1"]){
      await p.route("http://ipc.localhost/git_runtime",r=>r.fulfill({
        headers:{"Tauri-Response":"ok","Access-Control-Allow-Origin":"*","Access-Control-Expose-Headers":"Tauri-Response"},
        json:{version,minimum:"2.54.0.windows.1",supported:false}
      }),{times:1});
      await box.locator("button").click();
      await box.getByText(version?/2\.53\.0/:/未检测到/).waitFor();
      assert.match(await box.textContent(),/为所有用户安装或升级/);
      assert.ok(await box.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
      await p.keyboard.press("Escape");
      await select(p,"本机.md");
      const src=p.locator("#editor textarea.vditor-sv");
      if(!await src.isVisible())await p.keyboard.press("Control+Alt+9");
      const content="离线保存 "+(version||"缺失")+"\n";
      await src.fill(content);
      await p.keyboard.press("Control+s");
      await p.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
      assert.equal(await readFile(file,"utf8"),content);
      await p.locator("#sync").click();
    await p.locator("#syncMethod").selectOption("Git");
    }
    assert.equal(await p.locator("#syncStatus").innerText(),"仅本地");
  },{prepare:profile=>register(profile,{a:dir})});
  assert.deepEqual(external,[]);
  console.log("PASS GT01.1 offline save x2, GT01.3 IPC, zero external requests");
}finally{trap.close();}
