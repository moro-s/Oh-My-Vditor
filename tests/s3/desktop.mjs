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

const compatible=process.argv.includes("--compatible");
const upgrade=process.argv.includes("--upgrade");
const inline=process.argv.includes("--inline"),fit=process.argv.includes("--fit");
const privacy=process.argv.includes("--privacy");
const manual=process.argv.includes("--manual");
const layout=process.argv.includes("--layout"),switchOnly=process.argv.includes("--switch");
const build=execFileSync("cargo",["test","--offline","--locked","--bin","oh-my-vditor",
  "--manifest-path","src-tauri/Cargo.toml","--no-run","--message-format=json-render-diagnostics"],
  {encoding:"utf8",maxBuffer:16*1024*1024});
process.env.M0_TEST_EXE=build.trim().split(/\r?\n/).map(x=>JSON.parse(x)).find(x=>x.profile?.test&&x.executable).executable;
const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
await mkdir(".m0-test",{recursive:true});
const home=await mkdtemp(resolve(".m0-test/s3-")),a=layout||privacy?await mkdtemp(join(tmpdir(),"omv-s3-甲")):join(home,"甲"),b=join(home,"乙");
console.log("S3 fixture",home);
for(const path of [a,b]){
  await mkdir(path,{recursive:true});
  await writeFile(join(path,"本地.md"),"离线笔记\n");
}
if(layout||privacy){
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
  assert.ok(await p.locator('#syncPrefs input[type="password"]').evaluateAll(list=>list.every(e=>!e.value)));
  await p.locator("dialog.preferences").screenshot({path:join(home,name+".png")});
}
async function compare(p,viaMenu){
  if(viaMenu){await p.locator("#menus button").first().click();await menu(p,"同步");}
  else await p.locator("#sync").click();
  await p.locator("#syncDialog").getByText(/只读比较/).first().waitFor({timeout:10000});
  await p.locator("#syncDialog").getByText("取消",{exact:true}).click();
}
try{
  if(privacy){
    const {audit}=await import("./upgrade.mjs");
    const visit=async(p,enter)=>{
      await pick(p,0);
      await open(p);
      const picker=p.locator("#syncMethod:enabled");
      for(const method of ["Git","WebDAV","S3"]){
        await picker.selectOption(method);
        const password=p.locator("#syncPrefs input[type=password]");
        assert.ok(!await password.inputValue());
        if(enter)await password.fill(keys[1]);
      }
      const area=p.locator("#s3"),id=area.getByLabel("Access Key ID");
      assert.ok(!await id.inputValue());
      if(enter){
        await id.fill(keys[0]);
        for(const [i,v] of ["https://127.0.0.1:"+setup.port,"us-east-1","test-notes","notes"].entries())
          await area.locator("input").nth(i).fill(v);
        await area.locator("select").selectOption({label:"路径式"});
        await click(p,"测试连接");
        await area.getByText("确认保存绑定").waitFor();
        await p.keyboard.press("Escape");
        await p.locator("dialog.preferences").waitFor({state:"hidden"});
      }
      assert.deepEqual(await configs(),[]);
      assert.ok((await readdir(profile)).some(f=>/^dav-v1-.*\.lock$/.test(f)));
    };
    await runDesktop(p=>visit(p,true),{args,prepare,privateData:true,beforeRestart:async web=>{
      await new Promise(resolve=>setTimeout(resolve,2000));
      console.log("S304 inspected files",await audit(profile,keys),await audit(web,keys));
    },afterRestart:p=>visit(p,false)});
    server.stdin.write("{}\n");
    assert.equal(JSON.parse((await lines.next()).value).writes,0);
    console.log("S304 unconfirmed credentials after closing and restarting OK");
  }else if(upgrade){
    const {exercise}=await import("./upgrade.mjs");
    await exercise({args,prepare,configs,open,click,setup,keys,a,server,lines});
  }else await runDesktop(async(p,ctx,pid)=>{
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
    if(fit){
      assert.ok(await area.evaluate(el=>{
        const pane=el.closest("#settingsPane").getBoundingClientRect();
        const button=el.querySelector("button.primary").getBoundingClientRect();
        return button.bottom<=pane.bottom+1&&button.top>=pane.top&&
          [...el.querySelectorAll("label")].every(l=>l.scrollWidth<=l.clientWidth+1&&l.offsetHeight<50);
      }));
      console.log("S3 settings fields and action row fit");
      return;
    }
    const id=area.getByLabel("Access Key ID"),password=area.getByLabel("Secret Access Key");
    async function test(user=keys[0],key=keys[1]){
      await id.fill(user);
      await password.fill(key);
      await click(p,"测试连接");
    }
    if(manual){
      console.log("S304 在设置页输入虚构 ID 和密钥后点取消，不要测试连接");
      await area.waitFor({state:"detached",timeout:300000});
      assert.deepEqual(await configs(),[]);
      return;
    }
    if(inline){
      assert.equal(await password.getAttribute("type"),"password");
      await inputs.nth(0).fill("https://oss-cn-hangzhou.aliyuncs.com");
      await inputs.nth(1).focus();
      assert.equal(await inputs.nth(1).inputValue(),"oss-cn-hangzhou");
      await id.fill(keys[0]);
      await password.fill(keys[1]);
      await inputs.nth(1).fill("wrong");
      await click(p,"测试连接");
      await area.getByText(/需要区域/).waitFor();
      assert.ok(await id.inputValue()===keys[0]&&await password.inputValue()===keys[1]);
      await inputs.nth(0).fill("https://127.0.0.1:"+setup.port);
      await inputs.nth(1).fill("us-east-1");
      await area.locator("select").selectOption({label:"路径式"});
      for(const [user,key,notice] of [["",keys[1],/ID 格式/],[keys[0],"",/请输入有效/],["ASIA123",keys[1],/临时会话/],[keys[0],"bad key",/请输入有效/]]){
        await test(user,key);
        await area.getByText(notice).waitFor();
        assert.ok(await id.inputValue()===user&&await password.inputValue()===key);
      }
      // Correct only the invalid secret. Retry with the existing ID.
      await password.fill(keys[1]);
      await click(p,"测试连接");
      await area.getByText("确认保存绑定").waitFor();
      assert.ok(await id.inputValue()===keys[0]&&await password.inputValue()===keys[1]);
      assert.ok(!await id.isEditable()&&!await password.isEditable());
      assert.deepEqual(await configs(),[]);
      await click(p,"取消");
      await area.waitFor({state:"detached"});
      assert.deepEqual(await configs(),[]);
      await picker.selectOption("S3");
      assert.ok(!await id.inputValue()&&!await password.inputValue());
      for(const [i,v] of ["https://127.0.0.1:"+setup.port,"us-east-1","test-notes","notes"].entries())await inputs.nth(i).fill(v);
      await area.locator("select").selectOption({label:"路径式"});
      await test();
      await click(p,"确认保存绑定");
      await area.getByText("断开绑定").waitFor();
      try{
        const text=(await configs()).join("")+await p.content()+await p.evaluate(()=>JSON.stringify(localStorage));
        assert.ok(keys.every(k=>!text.includes(k)));
        await click(p,"更新凭据");
        assert.ok(!await id.inputValue()&&!await password.inputValue());
        await test();
        await click(p,"确认保存绑定");
        await area.getByText("断开绑定").waitFor();
      }finally{
        await click(p,"断开绑定");
        await click(p,"确认断开");
        await picker.waitFor({state:"visible"});
      }
      await p.locator("#syncMethod:enabled").waitFor();
      assert.deepEqual(JSON.parse((await configs())[0]),{binding:null,retired:[]});
      server.stdin.write("{}\n");
      assert.equal(JSON.parse((await lines.next()).value).writes,0);
      console.log("S304 inline input, validation, cancellation, rotation, cleanup, zero writes OK");
      return;
    }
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
      await test();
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
    if(compatible){
      console.log("S3 compatibility: binding isolated test profile");
      const answer=choice=>execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/probe-dialog.ps1",
        "-ProcessId",String(pid),"-Answer",choice,"-S3Compatible"],{windowsHide:true,timeout:18000});
      const inspect=async()=>{
        server.stdin.write(JSON.stringify({mode:"no-conditions"})+"\n");
        return JSON.parse((await lines.next()).value);
      };
      await inspect();
      await test();
      await click(p,"确认保存绑定");
      try{
        await area.getByText("启用兼容同步",{exact:true}).waitFor();
        await click(p,"启用兼容同步");
        answer("No");
        await area.getByText(/已取消/).waitFor();
        assert.equal((await inspect()).writes,0);
        await click(p,"启用兼容同步");
        answer("Yes");
        await area.getByText("恢复只读",{exact:true}).waitFor();
        await click(p,"比较变更");
        const dialog=p.locator("#syncDialog");
        await dialog.getByText(/兼容同步 ·/).waitFor();
        assert.equal((await inspect()).writes,0);
        await dialog.getByText("确认同步",{exact:true}).click();
        await p.locator('#syncDialog[aria-label="同步完成"]').waitFor({timeout:15000});
        await dialog.getByText("关闭",{exact:true}).click();
        const result=await inspect();
        assert.equal(result.writes,1);
        assert.ok(result.files["notes/本地.md"]);
        await click(p,"恢复只读");
        await click(p,"只读比较");
        await dialog.getByText(/只读比较/).first().waitFor();
        assert.equal(await dialog.getByText("确认同步",{exact:true}).count(),0);
        await dialog.getByText("取消",{exact:true}).click();
        assert.equal((await inspect()).writes,1);
      }catch(e){
        console.error("Compatible fixture failed at", e.stack?.match(/desktop[.]mjs:\d+/)?.[0],e.name);
        throw e;
      }finally{
        if(await p.locator("#syncDialog").isVisible())await p.keyboard.press("Escape");
        await click(p,"断开绑定");
        await click(p,"确认断开");
        await p.locator("#syncMethod:enabled").waitFor();
      }
      console.log("S3 compatibility: consent, read-only preview, write and revoke OK");
      return;
    }
    if(layout){
      await test();
      await click(p,"确认保存绑定");
      try{
        await area.getByText("断开绑定").waitFor();
        await snapshot(p,"status");
        assert.ok(await picker.isDisabled());
        assert.equal(await p.locator(".workspaceSummary span").innerText(),"只读比较");
        const prior=JSON.parse((await configs())[0]).s3;
        await click(p,"更新凭据");
        await test();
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
    assert.deepEqual(await configs(),[]);
    await test();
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
  },{args,prepare,privateData:true});
}finally{
  server.stdin.end();
  await done;
  if(layout||privacy)await rm(a,{recursive:true,force:true});
}
