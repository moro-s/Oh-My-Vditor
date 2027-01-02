// GT02. Temporary roots and ephemeral credentials only. No external arguments.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {readFile,readdir,writeFile,rename,mkdir,rmdir} from "node:fs/promises";
import {hash} from "../sync/fixtures.mjs";
import {join,resolve} from "node:path";
import {compile} from "../sync/harness.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,pick,invoke} from "../m2/stage24.mjs";

const {regular,worker}=compile();
const group=process.env.OMV_GT02;
assert.ok(!group||["release","binding","backend","switch","address","inline","manual","upgrade"].includes(group));
const server=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
const done=once(server,"exit"),stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
const read=async()=>JSON.parse((await stream.next()).value);
const control=cmd=>{server.stdin.write(cmd+"\n");return read();};
const setup=await read(),{root,origin,secret}=setup;
console.log("GT02 initial refs",setup.refs);
const a=join(root,"A"),b=join(root,"B"),u=join(root,"Unborn"),config=join(a,".git","config");
let profile;
const prepare=dir=>{profile=dir;return register(dir,{a,b,u,x:join(root,"seedA"),y:join(root,"extra")});};
const epoch=p=>p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").book);
const git=(p,e,action,args={})=>invoke(p)("git_settings",{epoch:e,command:{action,...args}});
const dav=(p,e,action,args={})=>invoke(p)("webdav_settings",{epoch:e,command:{action,...args}});
const ui=p=>p.locator("#gitSettings");
const click=(p,name)=>ui(p).getByRole("button",{name,exact:true}).click();
const open=async(p,name="A")=>{
  await pick(p,root+"\\"+name);
  await p.locator("#sync").click();
  await p.locator("#syncMethod").waitFor();
  return epoch(p);
};
const files=async()=>(await readdir(profile)).filter(s=>/^dav-v1-.*\.json$/.test(s)).map(s=>join(profile,s));
const submit=async p=>{
  await ui(p).getByLabel("应用令牌").fill(secret);
  await click(p,"测试连接");
};
const draft=(repo,account="demo",branch="notes")=>({remote:"origin",fingerprint:repo.fingerprint,
  branch,account,author:"Fixture",email:"fixture@example.invalid"});
async function test(p,e,d,revision=null,value=secret){
  const request=randomUUID();
  const data=await git(p,e,"test",{request,revision,draft:d,secret:value});
  return {...data,request};
}
const save=(p,e,ticket,confirm_initial=false)=>git(p,e,"save",{ticket,confirm_initial});
const check=(p,e,revision)=>git(p,e,"recheck",{request:randomUUID(),revision});
const disconnect=(p,e,revision)=>git(p,e,"disconnect",{revision});
const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
function audit(p){
  const seen=[];
  p.on("console",m=>seen.push(m.text()));
  p.on("request",r=>{
    seen.push(r.url());
    const body=r.postData()??"";
    if(!body.includes(secret)){seen.push(body);return;}
    // Only the dedicated test request may carry the raw synthetic credential.
    if(/\/(git|webdav)_settings$/.test(r.url())){
      const args=JSON.parse(body);
      if(args.command.action==="test"&&args.command.secret===secret)delete args.command.secret;
      seen.push(JSON.stringify(args));
    }else seen.push(body);
  });
  p.on("response",r=>{if(r.url().endsWith("/git_settings"))r.text().then(t=>seen.push(t)).catch(()=>{});});
  return async()=>{
    for(const path of await files())seen.push(await readFile(path,"utf8"));
    seen.push(await p.locator("body").innerText());
    assert.ok(!seen.some(s=>s.includes(secret)||s.includes(Buffer.from("demo:"+secret).toString("base64"))));
  };
}
try{
  if(group==="upgrade"){
    const old=resolve(process.env.BASELINE_EXE||".m0-test/accept-43dc6f7/windows/oh-my-vditor.exe");
    const baseline=hash(await readFile(old)),candidate=hash(await readFile(regular));
    assert.equal(baseline,"d95bb8b45c3d7a4860ce1388d0e472dd7954a60c7f47ab7978c61d5533721a65");
    assert.notEqual(candidate,baseline);
    const bytes=await readFile(regular);
    for(const key of ["OMV_GT04_HOME","OMV_GT06","OMV_TEST_DAV_CA","dav02_desktop_worker"])assert.ok(!bytes.includes(key));
    // Only the isolated worker trusts the test certificate. It seeds a real
    // Windows credential, then #15 reads the existing DAV binding offline.
    process.env.M0_TEST_EXE=worker;
    process.env.OMV_TEST_DAV_CA=setup.ca;
    let revision,count,round=0;
    const via=async(p,menu)=>{
      if(menu){
        await p.locator("#menus button").first().click();
        await p.locator("#popup").getByText("同步",{exact:true}).click();
      }else await p.locator("#sync").click();
      await p.locator("#syncPrefs").waitFor();
    };
    await runDesktop(async(p,ctx,pid)=>{
      await pick(p,a);
      const e=await epoch(p);
      const probe=dav(p,e,"test",{secret,draft:{service:origin,directory:"notes",account:"demo"},request:randomUUID()});
      revision=(await dav(p,e,"save",{ticket:(await probe).ticket})).revision;
      count=await control("status");
    },{args,prepare,beforeRestart:async()=>{
      // runDesktop passes this mutable argument list on each restart.
      args.length=0;
      process.env.M0_TEST_EXE=round++===0?old:regular;
      delete process.env.OMV_TEST_DAV_CA;
    },afterRestart:[async p=>{
      await pick(p,a);
      const prior=await dav(p,await epoch(p),"status");
      assert.equal(prior.revision,revision);
      await pick(p,b);
      assert.equal((await dav(p,await epoch(p),"status")).revision,null);
      assert.deepEqual(await control("status"),count);
    },async p=>{
      await pick(p,b);
      const e=await epoch(p);
      assert.equal((await git(p,e,"status")).revision,null);
      for(const menu of [true,false]){
        await via(p,menu);
        await p.locator("#syncMethod:enabled").waitFor();
        await p.keyboard.press("Escape");
        await p.locator("#syncPrefs").waitFor({state:"hidden"});
      }
      await assert.rejects(invoke(p)("git_preview",{epoch:e,revision:randomUUID(),request:randomUUID(),command:{action:"apply",ticket:randomUUID(),create:true}}),/stale|readonly/);
      assert.deepEqual(await control("status"),count);
      await pick(p,a);
      const current=await epoch(p);
      const state=await dav(p,current,"status");
      try{
        assert.equal(state.revision,revision);
        assert.ok(!state.git);
        await p.locator("#syncStatus").click();
        await p.locator("#dav").getByText("断开绑定").waitFor();
        assert.equal(await ui(p).count(),0);
        assert.ok(!await p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("syncPanel").davWritable));
        assert.deepEqual(await control("status"),count);
        await p.keyboard.press("Escape");
      }finally{await dav(p,current,"disconnect",{revision,remove:true});}
      assert.equal((await git(p,current,"status")).revision,null);
      console.log("GT07 upgrade",JSON.stringify({baseline,candidate,requests:count.length,extra:0}));
    }]});
  }
  if(group==="manual"){
    // Only use invented input in this isolated profile.
    process.env.M0_TEST_EXE=regular;
    await runDesktop(async p=>{
      const e=await open(p);
      await p.locator("#syncMethod").selectOption("Git");
      for(const [i,value] of ["notes","demo","Fixture","fixture@example.invalid"].entries())
        await ui(p).locator("input").nth(i).fill(value);
      console.log("GT02.3 在设置页核对 Git、回环地址和 demo，输入虚构令牌后点取消，不要测试连接。");
      await ui(p).waitFor({state:"detached",timeout:300000});
      assert.equal((await git(p,e,"status")).revision,null);
      assert.deepEqual(await control("status"),[]);
      assert.deepEqual(await files(),[]);
      console.log("取消已记录，表单外观需观察者确认。");
    },{prepare});
  }
  if(!group||group==="release"){
    process.env.M0_TEST_EXE=regular;
    assert.ok(!(await readFile(regular)).includes("OMV_TEST_DAV_CA"));
    await runDesktop(async(p,ctx,pid)=>{
      const verify=audit(p),e=await open(p);
      const {repo}=await git(p,e,"inspect");
      assert.equal(repo.remotes.origin,origin+"/R.git");
      assert.equal(repo.unborn,false);
      for(const extra of [{path:a},{url:origin},{args:["status"]}])
        await assert.rejects(invoke(p)("git_settings",{epoch:e,command:{action:"status"},...extra}),/denied/);
      await p.locator("#syncMethod").selectOption("Git");
      await ui(p).getByText("refs/heads/notes",{exact:true}).waitFor();
      for(const [i,value] of ["notes","demo","Fixture","fixture@example.invalid"].entries())await ui(p).locator("input").nth(i).fill(value);
      assert.ok(await ui(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert.equal(await ui(p).locator('input[type="password"]').count(),1);
      await click(p,"测试连接");
      await ui(p).getByText(/请输入有效的应用令牌/).waitFor();
      await submit(p);
      await ui(p).getByText(/无法验证服务器证书/).waitFor();
      assert.deepEqual(await control("status"),[]);
      assert.deepEqual(await files(),[]);
      await verify();
      await p.keyboard.press("Escape");
      for(const name of ["seedA","extra"]){
        await pick(p,root+"\\"+name);
        await assert.rejects(git(p,await epoch(p),"inspect"),/unsupported|repository/);
      }
      console.log("PASS GT02 regular: isolated clone, worktrees, IPC, empty token, untrusted TLS");
    },{prepare});
  }
  process.env.M0_TEST_EXE=worker;
  process.env.OMV_TEST_DAV_CA=setup.ca;
  if(group==="inline"){
    await runDesktop(async p=>{
      const verify=audit(p);
      await open(p);
      const method=p.locator("#syncMethod");
      for(const [backend,selector,values] of [["WebDAV","#dav",[origin,"notes","demo"]],
          ["Git","#gitSettings",["notes","demo","Fixture","fixture@example.invalid"]]]){
        const area=p.locator(selector),password=area.locator("input[type=password]");
        const button=name=>area.getByRole("button",{name,exact:true}).click();
        await method.selectOption(backend);
        await password.fill(secret);
        await button("取消");
        await area.waitFor({state:"detached"});
        await method.selectOption(backend);
        assert.ok(!await password.inputValue());
        for(const [i,value] of values.entries())await area.locator("input").nth(i).fill(value);
        assert.ok(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        const rejected=randomUUID();
        await password.fill(rejected);
        await button("测试连接");
        await area.getByText(/拒绝访问|认证失败|未通过认证/).waitFor({timeout:10000});
        assert.ok(await password.inputValue()===rejected&&await password.isEditable());
        await password.fill(secret);
        await button("测试连接");
        await area.getByText("确认保存绑定").waitFor();
        assert.ok(await password.inputValue()===secret&&!await password.isEditable());
        for(const path of await files())assert.deepEqual(JSON.parse(await readFile(path,"utf8")),{binding:null,retired:[]});
        await button("确认保存绑定");
        await area.getByText("断开绑定").waitFor();
        try{
          await button("检查已存连接");
          await area.getByText(/连接正常|目录可读/).waitFor();
          await verify();
        }finally{
          await button("断开绑定");
          await button("确认断开");
          await p.locator("#syncMethod:enabled").waitFor();
        }
        assert.deepEqual(JSON.parse(await readFile((await files())[0],"utf8")),{binding:null,retired:[]});
        console.log(backend,"inline cancellation, failed authentication, saved recheck and removal OK");
      }
    },{args,prepare,privateData:true});
  }
  if(!group||group==="binding"){
    let revision;
    await runDesktop(async(p,ctx,pid)=>{
      const verify=audit(p),e=await open(p);
      const {repo}=await git(p,e,"inspect");
      const d=draft(repo);
      await assert.rejects(git(p,e,"test",{secret,request:randomUUID(),draft:{...d,branch:"../bad"}}),/invalid/);
      for(const [mode,expected] of [["normal",/auth/],["deny",/denied/],["redirect",/redirect/]]){
        const count=(await control(mode)).length;
        await assert.rejects(test(p,e,d,null,mode==="normal"?randomUUID():secret),expected);
        assert.equal((await control("status")).length,count+1);
      }
      await control("normal");
      const init=await test(p,e,draft(repo,"demo","tag-only"));
      assert.ok(init.initial);
      await assert.rejects(save(p,e,init.ticket),/initial/);
      const cancel=await test(p,e,d);
      await git(p,e,"discard",{request:cancel.request});
      await assert.rejects(save(p,e,cancel.ticket),/stale/);
      assert.deepEqual(await files(),[]);
      console.log("PASS GT02 errors, initial confirmation, discarded ticket");
      await p.locator("#syncMethod").selectOption("Git");
      for(const [i,value] of ["notes","demo","Fixture","fixture@example.invalid"].entries())await ui(p).locator("input").nth(i).fill(value);
      await submit(p);
      await click(p,"确认保存绑定");
      await ui(p).getByText("断开绑定").waitFor();
      assert.equal(await p.locator("#syncStatus").innerText(),"Git 已绑定");
      const s=await git(p,e,"status");
      assert.equal(s.identity,"d***");assert.equal(s.reference,"refs/heads/notes");
      revision=s.revision;
      assert.ok(revision);
      await assert.rejects(dav(p,e,"test",{secret,draft:{service:origin,directory:"notes",account:"demo"},request:randomUUID()}),/backend/);
      await control("expired");
      await assert.rejects(check(p,e,revision),/auth/);
      await control("normal");
      await verify();
    },{prepare,args,afterRestart:async(p,ctx,pid)=>{
      const verify=audit(p),e=await open(p);
      assert.equal((await check(p,e,revision)).revision,revision);
      await click(p,"断开绑定");await click(p,"取消");
      const before=await readFile(config,"utf8");
      try{
        const {repo}=await git(p,e,"inspect");
        const c=await test(p,e,draft(repo,"other"),revision);
        await writeFile(config,before.replace("/R.git","/renamed.git"));
        await assert.rejects(save(p,e,c.ticket),/stale/);
        await assert.rejects(check(p,e,revision),/stale/);
      }finally{await writeFile(config,before);}
      assert.equal((await check(p,e,revision)).revision,revision);
      const {repo}=await git(p,e,"inspect");
      const c=await test(p,e,draft(repo,"other"),revision);
      const next=await save(p,e,c.ticket);
      assert.notEqual(next.revision,revision);
      assert.equal(next.identity,"o***");
      await assert.rejects(check(p,e,revision),/stale/);
      await assert.rejects(save(p,e,c.ticket),/stale/);
      const [file]=await files(),cfg=JSON.parse(await readFile(file,"utf8"));
      cfg.git.pending="a".repeat(40);
      await writeFile(file,JSON.stringify(cfg));
      await assert.rejects(disconnect(p,e,next.revision),/pending/);
      await assert.rejects(check(p,e,next.revision),/pending/);
      assert.equal((await git(p,e,"status")).pending,true);
      cfg.git.pending=setup.refs[0].split(" ")[1];
      await writeFile(file,JSON.stringify(cfg));
      assert.equal((await check(p,e,next.revision)).pending,false);
      await disconnect(p,e,next.revision);
      assert.deepEqual(JSON.parse(await readFile(file,"utf8")),{binding:null,retired:[]});
      await verify();
      console.log("PASS GT02 restart, stale address, identity, pending verification");
    }});
  }
  if(!group||group==="backend"){
    await runDesktop(async(p,ctx,pid)=>{
      const verify=audit(p),e=await open(p);
      const {repo}=await git(p,e,"inspect");
      const request=randomUUID();
      const probe=dav(p,e,"test",{secret,draft:{service:origin,directory:"notes",account:"demo"},request});
      const davBound=await dav(p,e,"save",{ticket:(await probe).ticket});
      await assert.rejects(git(p,e,"test",{secret,draft:draft(repo),request:randomUUID()}),/backend/);
      await dav(p,e,"disconnect",{revision:davBound.revision,remove:true});
      const rebound=await save(p,e,(await test(p,e,draft(repo))).ticket);
      assert.notEqual(rebound.revision,davBound.revision);
      const [file]=await files();
      await disconnect(p,e,rebound.revision);
      assert.deepEqual(JSON.parse(await readFile(file,"utf8")),{binding:null,retired:[]});
      await verify();
      console.log("PASS GT02 DAV ↔ Git");
    },{prepare,args});
  }
  if(!group||group==="address"){
    await runDesktop(async(p,ctx,pid)=>{
      const verify=audit(p),e=await open(p);
      const original=await readFile(config,"utf8");
      const {repo}=await git(p,e,"inspect");
      const originalBinding=await save(p,e,(await test(p,e,draft(repo))).ticket);
      await p.keyboard.press("Escape");
      await p.locator("#syncStatus").click();
      try{
        await writeFile(config,original.replace("/R.git","/Empty.git"));
        await click(p,"更改绑定");
        await ui(p).getByText(origin+"/Empty.git",{exact:true}).waitFor();
        await ui(p).locator("input").nth(1).fill("other");
        await submit(p);
        const accept=ui(p).locator("input[type=checkbox]");
        await accept.waitFor();
        assert.equal(await ui(p).locator("input").nth(1).inputValue(),"o***");
        assert.ok(await ui(p).getByRole("button",{name:"确认保存绑定"}).isDisabled());
        assert.equal((await git(p,e,"status")).revision,originalBinding.revision);
        assert.ok(await ui(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1&&
          [...el.querySelectorAll("label:not(.consent)")].every(l=>l.offsetHeight<50)));
        await accept.check();
        await click(p,"确认保存绑定");
        await ui(p).getByText(/origin · .*Empty[.]git/).waitFor();
        const changed=await git(p,e,"status");
        assert.equal(changed.url,origin+"/Empty.git");
        assert.notEqual(changed.revision,originalBinding.revision);
        await click(p,"断开绑定");
        await click(p,"确认断开");
        await p.locator("#syncMethod:enabled").waitFor();
        await p.locator("#syncMethod").selectOption("WebDAV");
        assert.ok(!await ui(p).isVisible());
        await p.locator("#dav").getByText("取消",{exact:true}).click();
        await p.locator("#syncMethod:enabled").waitFor();
        await verify();
      }finally{
        await writeFile(config,original);
        const active=await git(p,e,"status");
        if(active.revision)await disconnect(p,e,active.revision);
      }
      console.log("PASS GT02 changed address to empty repository, masked identity and explicit consent");
    },{prepare,args});
  }
  if(!group||group==="switch"){
    await runDesktop(async(p,ctx,pid)=>{
      await pick(p,root+"\\A");
      const first=await epoch(p),{repo}=await git(p,first,"inspect");
      const held=await test(p,first,draft(repo));
      const rev=(await save(p,first,held.ticket)).revision;
      const count=(await control("hold")).length;
      const late=check(p,first,rev).then(()=>"accepted",e=>String(e));
      for(let i=0;i<40&&(await control("status")).length===count;i++)await p.waitForTimeout(50);
      assert.equal((await control("status")).length,count+1);
      await pick(p,root+"\\B");
      await control("normal");
      assert.match(await late,/stale/);
      const second=await epoch(p),other=await git(p,second,"inspect");
      assert.equal(other.repo.remotes.origin,origin+"/R2.git");
      assert.equal(other.repo.format,"sha256");
      assert.equal(other.revision,null);
      await assert.rejects(check(p,second,rev),/stale/);
      const bTest=await test(p,second,draft(other.repo));
      await pick(p,root+"\\A");
      const current=await epoch(p);
      await assert.rejects(save(p,current,bTest.ticket),/stale/);
      await assert.rejects(check(p,first,rev),/stale/);
      await disconnect(p,current,rev);
      await pick(p,root+"\\Unborn");
      const empty=await epoch(p),s=await git(p,empty,"inspect");
      assert.ok(s.repo.unborn);
      const c=await test(p,empty,draft(s.repo));
      assert.ok(c.initial);
      await disconnect(p,empty,(await save(p,empty,c.ticket,true)).revision);
      const last=await test(p,empty,draft(s.repo));
      const backup=join(root,"prior");
      await rename(u,backup);
      try{
        await mkdir(u);
        await assert.rejects(save(p,empty,last.ticket,true),/stale|root/);
      }finally{
        await rmdir(u);await rename(backup,u);
      }
      console.log("PASS GT02 A → B → A in flight, SHA-256, unborn, replaced root");
    },{prepare,args});
  }
}finally{
  const result=await control("finish");
  server.stdin.end();
  assert.equal((await done)[0],0);
  assert.ok(!result.events.includes("unexpected"));
  assert.ok(result.same);
  console.log("Unchanged refs, objects, config, index and working files",result.events);
}
