// Isolated desktop profile, loopback certificate and random fixture credentials.
import assert from "node:assert/strict";
import {once} from "node:events";
import {execFileSync,spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {resolve,join} from "node:path";
import {register,pick,menu} from "../m2/stage24.mjs";
import {runDesktop} from "../desktop.mjs";

const layout=process.argv.includes("--layout"),switchOnly=process.argv.includes("--switch");
const build=execFileSync("cargo",["test","--offline","--locked","--bin","oh-my-vditor",
  "--manifest-path","src-tauri/Cargo.toml","--no-run","--message-format=json-render-diagnostics"],
  {encoding:"utf8",maxBuffer:16*1024*1024});
process.env.M0_TEST_EXE=build.trim().split(/\r?\n/).map(x=>JSON.parse(x)).find(x=>x.profile?.test&&x.executable).executable;
const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
await mkdir(".m0-test",{recursive:true});
const home=await mkdtemp(resolve(".m0-test/s3-")),a=layout?await mkdtemp(join(tmpdir(),"omv-s3-甲")):join(home,"甲"),b=join(home,"乙");
console.log("S3 fixture",home);
for(const path of [a,b]){
  await mkdir(path,{recursive:true});
  await writeFile(join(path,"本地.md"),"离线笔记\n");
}
if(layout){
  const options={cwd:a,windowsHide:true,env:{...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"NUL"}};
  execFileSync("git",["init","--quiet","-b","notes"],options);
  execFileSync("git",["remote","add","origin","https://example.invalid/demo.git"],options);
}
const server=spawn("python",["-X","utf8","-u","tests/s3/service.py"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
const lines=createInterface({input:server.stdout})[Symbol.asyncIterator](),done=once(server,"exit");
const setup=JSON.parse((await lines.next()).value);
process.env.OMV_TEST_DAV_CA=setup.ca;
const keys=setup.login.split("\n");
let profile;
const prepare=async dir=>{profile=dir;await register(dir,{a,b});};
const configs=async()=>Promise.all((await readdir(profile)).filter(k=>/^dav-v1-.*\.json$/.test(k)).map(k=>readFile(join(profile,k),"utf8")));
const open=async p=>{
  await p.locator('#tools [title=全局设置]').click();
  await p.locator("#tabs").getByText("同步",{exact:true}).click();
  await p.locator("#syncPrefs").waitFor();
};
const click=(p,label)=>p.locator("#s3").getByRole("button",{name:label,exact:true}).click();
async function snapshot(p,name){
  assert.ok(await p.locator("#syncPrefs").evaluate(el=>[el,el.closest("#settingsPane")].every(e=>e.scrollWidth<=e.clientWidth+1)));
  assert.equal(await p.locator('#syncPrefs input[type="password"]').count(),0);
  await p.locator("dialog.preferences").screenshot({path:join(home,name+".png")});
}
async function compare(p,viaMenu){
  if(viaMenu){await p.locator("#menus button").first().click();await menu(p,"同步");}
  else await p.locator("#sync").click();
  await p.locator("#syncDialog").getByText(/只读比较/).first().waitFor({timeout:10000});
  await p.locator("#syncDialog").getByText("取消",{exact:true}).click();
}
try{
  await runDesktop(async(p,ctx,pid)=>{
    p.setDefaultTimeout(7000);
    await pick(p,0);
    await open(p);
    await p.locator("#syncMethod:enabled").waitFor();
    const picker=p.locator("#syncMethod");
    assert.equal(await picker.inputValue(),"");
    assert.equal(await p.locator(".methods").count(),0);
    assert.deepEqual(await picker.locator("option").evaluateAll(rows=>rows.map(e=>e.value)),["","WebDAV","Git","S3"]);
    await snapshot(p,"methods");
    if(layout){
      await picker.selectOption("Git");
      await p.locator("#gitSettings input").first().waitFor();
      await snapshot(p,"git");
      await p.locator("#gitSettings").getByText("取消",{exact:true}).click();
      await p.locator("#tabs").getByText("外观与编辑").click();
      for(const name of ["紧凑","浅色"])await p.locator("#ranges").getByText(name,{exact:true}).click();
      await p.locator("#tabs").getByText("同步",{exact:true}).click();
      await p.locator("#syncMethod:enabled").waitFor();
      await snapshot(p,"compact");
    }
    await picker.selectOption("WebDAV");
    await p.locator("#dav input").first().waitFor();
    await snapshot(p,"dav");
    await p.locator("#dav").getByText("取消",{exact:true}).click();
    assert.equal(await picker.inputValue(),"");
    await picker.selectOption("S3");
    const area=p.locator("#s3");
    const inputs=area.locator("input");
    for(const [i,v] of ["https://127.0.0.1:"+setup.port,"us-east-1","test-notes","notes"].entries())await inputs.nth(i).fill(v);
    await area.locator("select").selectOption({label:"路径式"});
    await snapshot(p,"s3");
    assert.equal(await p.locator(".methods>section:not(#gitRuntime)").count(),1);
    const prompt=(step,cancel=false)=>execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/prompt.ps1","-ProcessId",String(pid),"-S3",String(step),...(cancel?["-Cancel"]:[])],
      {input:keys[step-1]+"\n",windowsHide:true,timeout:20000});
    if(switchOnly){
      await p.evaluate(()=>{
        const original=window.fetch;
        window.fetch=async(url,options)=>{
          const response=await original(url,options);
          if(String(url).endsWith("/s3_settings")){
            const {epoch,command}=JSON.parse(options.body);
            if(command.action==="test"){
              const {ticket}=await response.clone().json();
              if(ticket)window.retry=()=>window.__TAURI__.core.invoke("s3_settings",{epoch,command:{action:"save",ticket}});
            }
            if(command.action==="discard")window.discarded=true;
          }
          return response;
        };
      });
      await click(p,"测试连接");prompt(1);prompt(2);
      await area.getByText("确认保存绑定").waitFor();
      assert.equal(await p.evaluate(()=>typeof window.retry),"function");
      await picker.selectOption("WebDAV");
      await p.waitForFunction(()=>window.discarded);
      await assert.rejects(p.evaluate(()=>window.retry()),/stale/);
      assert.deepEqual(await configs(),[]);
      assert.equal(await area.count(),0);
      await p.locator("#dav input").first().waitFor();
      await picker.selectOption("");
      assert.equal(await p.locator(".methods").count(),0);
      console.log("Changing methods invalidates unsaved S3 confirmation OK");
      return;
    }
    if(layout){
      await click(p,"测试连接");prompt(1);prompt(2);
      await click(p,"确认保存绑定");
      try{
        await area.getByText("断开绑定").waitFor();
        await snapshot(p,"status");
        assert.ok(await picker.isDisabled());
        assert.equal(await p.locator(".workspaceSummary span").innerText(),"只读比较");
        const prior=JSON.parse((await configs())[0]).s3;
        await click(p,"更新凭据");
        await click(p,"测试连接");prompt(1);prompt(2);
        await click(p,"确认保存绑定");
        await area.getByText("断开绑定").waitFor();
        const after=JSON.parse((await configs())[0]).s3;
        assert.notEqual(prior.revision,after.revision);
        assert.equal(prior.id,after.id);
        await click(p,"只读比较");
        await p.locator("#syncDialog").getByText(/只读比较/).first().waitFor();
        await p.locator("#syncDialog").getByText("取消",{exact:true}).click();
      }finally{
        await click(p,"断开绑定");
        await click(p,"确认断开");
        await p.locator("#syncMethod:enabled").waitFor();
        assert.equal(await picker.inputValue(),"");
      }
      assert.deepEqual(JSON.parse((await configs())[0]),{binding:null,retired:[]});
      console.log("Three methods, appearance, credential rotation and settings preview OK");
      return;
    }
    await click(p,"测试连接");prompt(1,true);
    await area.getByText(/已取消/).waitFor();
    assert.deepEqual(await configs(),[]);
    await click(p,"测试连接");prompt(1);prompt(2);
    await area.getByText("确认保存绑定").waitFor();
    assert.deepEqual(await configs(),[]);
    await click(p,"确认保存绑定");
    await area.getByText("断开绑定").waitFor();
    try{
      const text=(await configs()).join("")+await p.content();
      assert.ok(keys.every(k=>!text.includes(k)));
      await snapshot(p,"bound");
      await p.keyboard.press("Escape");
      await compare(p,false);
      await compare(p,true);
      await pick(p,"\\乙");
      await open(p);
      await p.locator("#syncMethod:enabled").waitFor();
      await p.keyboard.press("Escape");
      await pick(p,0);
      await open(p);
    }finally{
      if(!await area.isVisible()){
        await p.keyboard.press("Escape");
        await open(p);
      }
      await click(p,"断开绑定");
      await click(p,"确认断开");
      await p.locator("#syncMethod:enabled").waitFor();
      assert.equal(await picker.inputValue(),"");
    }
    assert.deepEqual(JSON.parse((await configs())[0]),{binding:null,retired:[]});
    assert.equal(await readFile(join(a,"本地.md"),"utf8"),"离线笔记\n");
    server.stdin.write("{}\n");
    assert.equal(JSON.parse((await lines.next()).value).writes,0);
    console.log("S3 desktop OK");
  },{args,prepare});
}finally{
  server.stdin.end();
  await done;
  if(layout)await rm(a,{recursive:true,force:true});
}
