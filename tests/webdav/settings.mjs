// DAV02: local release UI, then isolated test executable with an ephemeral CA.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {mkdtemp,mkdir,writeFile,readFile,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {compile} from "../sync/harness.mjs";
import {register,pick,select} from "../m2/stage24.mjs";
import {runDesktop} from "../desktop.mjs";

const layout=["1","compact"].includes(process.env.OMV_DAV_LAYOUT);
const {regular,worker}=layout?{regular:resolve("src-tauri/target/release/oh-my-vditor.exe")}:compile();
await mkdir(".m0-test",{recursive:true});
const home=await mkdtemp(resolve(".m0-test/dav-account-"));
const a=join(home,"甲"),b=join(home,"乙");
for(const folder of [a,b]){
  await mkdir(folder);
  await writeFile(join(folder,"本地.md"),"原文\n");
}
const ui=p=>p.locator("#dav");
const button=(p,name)=>ui(p).getByRole("button",{name,exact:true}).click();
async function open(p){
  await p.locator('#tools [title=全局设置]').click();
  await p.locator("#tabs").getByText("同步",{exact:true}).click();
  await p.locator("#syncMethod").waitFor();
}
async function configure(p,service,folder,user){
  await p.locator("#syncMethod").selectOption("WebDAV");
  for(const [i,value] of [service,folder,user].entries())await ui(p).locator("input").nth(i).fill(value);
  assert.equal(await p.locator('input[type="password"]').count(),0);
  assert.ok(await ui(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1));
}
const prepare=dir=>register(dir,{a,b});
if(layout){
  process.env.M0_TEST_EXE=regular;
  await runDesktop(async p=>{
    await pick(p,"\\甲");
    await p.locator("#sync").click();
    for(const style of process.env.OMV_DAV_LAYOUT==="compact"?["compact"]:["modern","compact"]){
      if(style==="compact"){
        await p.locator("#tabs").getByText("外观与编辑").click();
        for(const mode of ["紧凑","浅色"])await p.locator("#ranges").getByText(mode,{exact:true}).click();
        await p.locator("#tabs").getByText("同步",{exact:true}).click();
      }
      await configure(p,"https://dav.example.com","笔记/工作","demo");
      const area=p.locator("dialog.preferences");
      const test=ui(p).getByText("测试连接",{exact:true});
      assert.ok(await test.evaluate(el=>el.offsetHeight>=26&&getComputedStyle(el).backgroundColor!=="rgba(0, 0, 0, 0)"));
      assert.ok(await test.evaluate(el=>{
        const bounds=el.closest("#syncPrefs").getBoundingClientRect(),rect=el.getBoundingClientRect();
        return rect.bottom<=bounds.bottom+1&&rect.top>=bounds.top;
      }),"the entire action row must fit");
      await area.screenshot({path:join(home,style+".png")});
    }
    console.log("DAV02 layouts OK",home);
  },{prepare});
  process.exit(0);
}
if(!process.env.OMV_SKIP_LOCAL){
  process.env.M0_TEST_EXE=regular;
  await runDesktop(async p=>{
    await pick(p,"\\甲");
    await open(p);
    await configure(p,"https://dav.example.com","笔记/工作","demo");
    await p.locator("dialog.preferences").screenshot({path:join(home,"settings.png")});
    await ui(p).locator("input").first().fill("http://127.0.0.1");
    await button(p,"测试连接");
    await ui(p).getByText(/请使用 HTTPS/).waitFor();
    await button(p,"取消");
    console.log("DAV02 ordinary UI OK",home);
  },{prepare});
}
const server=spawn("wsl.exe",["-d","Ubuntu-24.04","--exec","python3","-B","-u","tests/webdav/binding.py",".m0-test/m40-packages"],
  {stdio:["pipe","pipe","inherit"],windowsHide:true});
const done=once(server,"exit"),lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
const fake=Object.fromEntries([..."ABCD"].map(k=>[k,randomUUID()]));
server.stdin.write(JSON.stringify(fake)+"\n");
let profile,completed=false;
try{
  const setup=JSON.parse((await lines.next()).value);
  assert.ok(Number.isInteger(setup.port));
  process.env.OMV_TEST_DAV_CA=setup.ca;
  process.env.M0_TEST_EXE=worker;
  const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
  const configs=async()=>Promise.all((await readdir(profile)).filter(n=>/^dav-v1-.*\.json$/.test(n)).map(n=>readFile(join(profile,n),"utf8")));
  await runDesktop(async(p,ctx,pid)=>{
    await pick(p,"\\甲");
    await open(p);
    await configure(p,"https://127.0.0.1:"+setup.port,"R/项目 甲","A");
    await button(p,"测试连接");
    execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/prompt.ps1","-ProcessId",String(pid)],
      {input:fake.A+"\n",windowsHide:true,timeout:21000});
    await ui(p).getByText("确认保存绑定").waitFor();
    assert.deepEqual(await configs(),[]);
    await button(p,"确认保存绑定");
    await ui(p).getByText("断开绑定").waitFor();
    const [record]=await configs();
    assert.ok(record&&!record.includes(fake.A));
    assert.ok(!(await p.content()).includes(fake.A));
    await p.keyboard.press("Escape");
    await pick(p,"\\乙");
    await open(p);
    await p.locator("#syncMethod:enabled").waitFor();
    assert.ok(!(await p.locator("#syncPrefs").innerText()).includes("项目 甲"));
    console.log("test → confirm → switch OK");
  },{args,prepare:dir=>{profile=dir;return prepare(dir);},afterRestart:async p=>{
    await pick(p,"\\甲");
    await open(p);
    await button(p,"检查已存连接");
    await ui(p).getByText(/目录可读/).waitFor();
    const before=await configs();
    await button(p,"断开绑定");
    await button(p,"取消");
    assert.deepEqual(await configs(),before);
    await button(p,"断开绑定");
    await button(p,"确认断开");
    await p.locator("#syncMethod:enabled").waitFor();
    const [cleared]=await configs();
    assert.deepEqual(JSON.parse(cleared),{binding:null,retired:[]});
    await p.keyboard.press("Escape");
    await select(p,"本地.md");
    const src=p.locator("#editor textarea.vditor-sv");
    if(!await src.isVisible())await p.keyboard.press("Control+Alt+9");
    await src.fill("离线修改\n");
    await p.keyboard.press("Control+s");
    await p.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
    assert.equal(await readFile(join(a,"本地.md"),"utf8"),"离线修改\n");
    assert.equal(await readFile(join(b,"本地.md"),"utf8"),"原文\n");
    console.log("restart → recheck → cancel → disconnect → offline save OK");
  }});
  completed=true;
}finally{
  server.stdin.end();
  const report=(await lines.next()).value;
  const [code]=await done;
  console.log("fixture",report);
  assert.equal(code,0);
  if(completed)assert.deepEqual(JSON.parse(report),{apache:["PROPFIND 207","PROPFIND 207"],injected:[],second_target:0,unchanged:true});
}
