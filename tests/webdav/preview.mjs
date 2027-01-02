// DAV03. Real Apache + two independent WebView2 processes. Only synthetic data.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {mkdtemp,mkdir,utimes,readdir,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {compile} from "../sync/harness.mjs";
import {F,K,content,frozen,inventory,put,variants} from "../sync/fixtures.mjs";
import {register,pick} from "../m2/stage24.mjs";
import {runDesktop} from "../desktop.mjs";

const layout=process.env.OMV_DAV_RESULTS==="1";
const {worker}=compile();
await mkdir(".m0-test",{recursive:true});
const home=await mkdtemp(resolve(".m0-test/dav-preview-"));
const fake=Object.fromEntries([..."ABCD"].map(k=>[k,randomUUID()]));
const server=spawn("wsl.exe",["-d","Ubuntu-24.04","--exec","python3","-B","-u","tests/webdav/reading.py",".m0-test/m40-packages","--ui"],
  {stdio:["pipe","pipe","inherit"],windowsHide:true});
const done=once(server,"exit"),lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
server.stdin.write(JSON.stringify(fake)+"\n");
server.stdin.write(JSON.stringify(Object.fromEntries(Object.entries(F).map(([path,bytes])=>[path,bytes.toString("base64")])))+"\n");
const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
let passed=false;
try{
  const setup=JSON.parse((await lines.next()).value);
  assert.ok(Number.isInteger(setup.port));
  process.env.OMV_TEST_DAV_CA=setup.ca;
  process.env.M0_TEST_EXE=worker;
  for(const user of layout?["B"]:["A","B"]){
    const root=join(home,user);
    await mkdir(root);
    for(const [path,value] of Object.entries(F)){
      put(root,path,user==="B"&&path===K?variants.K甲:value);
      await utimes(join(root,path),1700000000,1700000000);
    }
    put(root,"本地.md","local\n");
    const before=await inventory(root);
    const expected=frozen();
    assert.deepEqual(content(before)[K],user==="A"?expected.files[K]:expected.variants.K甲);
    let profile;
    const configs=async()=>Promise.all((await readdir(profile)).filter(n=>/^dav-v1-.*\.json$/.test(n)).map(n=>readFile(join(profile,n),"utf8")));
    await runDesktop(async(p,ctx,pid)=>{
      await pick(p);
      if(layout){
        await p.locator('#tools [title=全局设置]').click();
        await p.locator("#tabs").getByText("外观与编辑").click();
        for(const mode of ["紧凑","浅色"])await p.locator("#ranges").getByText(mode,{exact:true}).click();
        await p.locator("#tabs").getByText("同步",{exact:true}).click();
      }else await p.locator("#sync").click();
      const ui=p.locator("#dav");
      const click=name=>ui.getByRole("button",{name,exact:true}).click();
      const system=(script,extra=[],input)=>execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/"+script+".ps1","-ProcessId",String(pid),...extra],{input,windowsHide:true,timeout:18000});
      await p.locator("#syncMethod").selectOption("WebDAV");
      for(const [i,value] of ["https://127.0.0.1:"+setup.port,"R",user].entries())await ui.locator("input").nth(i).fill(value);
      await ui.getByLabel("应用密码").fill(fake[user]);
      await click("测试连接");
      await click("确认保存绑定");
      await ui.getByText("断开绑定").waitFor();
      try{
        const saved=await configs();
        await click("只读比较");
        await ui.locator('[role=status]').filter({hasText:"未应用变更"}).waitFor();
        const rows=ui.locator(".comparison .line");
        assert.equal(await rows.count(),10);
        assert.equal(await rows.filter({hasText:"内容相同"}).count(),user==="A"?5:4);
        assert.equal(await rows.filter({hasText:"仅远端"}).count(),4);
        assert.equal(await rows.filter({hasText:"仅本地"}).count(),1);
        assert.ok((await rows.filter({hasText:K}).innerText()).includes(user==="B"?"内容不同":"内容相同"));
        assert.ok(await ui.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await p.waitForFunction(()=>{
          const bounds=document.querySelector("#syncPrefs").getBoundingClientRect();
          const row=document.querySelector(".comparison .line").getBoundingClientRect();
          return row.top>=bounds.top-1&&row.bottom<=bounds.bottom+1;
        });
        await p.locator("dialog.preferences").screenshot({path:join(home,user+".png")});
        if(layout){
          const long=rows.filter({hasText:"周报 +#100%.markdown"});
          await long.scrollIntoViewIfNeeded();
          assert.ok(await long.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
          await p.locator("dialog.preferences").screenshot({path:join(home,"paths.png")});
          assert.deepEqual(await configs(),saved);
          return;
        }
        await click("检查写入能力");
        system("probe-dialog",["-Answer",user==="A"?"No":"Yes"]);
        await ui.getByText(user==="A"?/未发送探测请求/:/已保留空测试目录/).waitFor();
        assert.equal(await rows.count(),0);
        assert.deepEqual(await configs(),saved);
        assert.ok(!(await p.content()).includes(fake[user]));
      }finally{
        await click("断开绑定");
        await click("确认断开");
        await p.locator("#syncMethod:enabled").waitFor();
        const [cleared]=await configs();
        assert.deepEqual(JSON.parse(cleared),{binding:null,retired:[]});
      }
    },{args,prepare:dir=>{profile=dir;return register(dir,{[user]:root});}});
    assert.deepEqual(await inventory(root),before);
    console.log("DAV03",user,"preview OK",home);
  }
  passed=true;
}finally{
  server.stdin.end();
  const report=JSON.parse((await lines.next()).value);
  const [code]=await done;
  console.log("fixture",report);
  assert.equal(code,0);
  if(passed){
    assert.equal(report.unchanged,true);
    assert.equal(report.dirs,layout?0:1);
    assert.equal(report.empty,true);
    assert.equal(report.apache.filter(r=>r==="MKCOL 201").length,layout?0:1);
    assert.equal(report.apache.filter(r=>r==="DELETE 204").length,layout?0:1);
  }
}
