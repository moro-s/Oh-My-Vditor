// Interactive JE04 / JE11. Only the generated CLI fixture and this process's dialogs.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readdir,readFile,stat} from "node:fs/promises";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {runDesktop} from "../desktop.mjs";
import {menu,register,invoke} from "../m2/stage24.mjs";

const ps=(script,input)=>execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-Command",script],
  {input,encoding:"utf8",windowsHide:true,timeout:900000,stdio:["pipe","pipe","pipe"]}).trim();
const sequence=()=>ps('Add-Type -Name Clip -Namespace JE -MemberDefinition \'[System.Runtime.InteropServices.DllImport("user32.dll")]public static extern uint GetClipboardSequenceNumber();\'; [JE.Clip]::GetClipboardSequenceNumber()');
const native=(pid,title,...args)=>execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File",
  "tests/joplin/folder.ps1","-ProcessId",String(pid),"-Title",title,...args],{windowsHide:true,timeout:35000});
async function audit(dir,markers){
  let count=0;
  for(const entry of await readdir(dir,{withFileTypes:true})){
    assert.ok(!entry.isSymbolicLink());
    const path=join(dir,entry.name);
    if(entry.isDirectory())count+=await audit(path,markers);
    else if(entry.isFile()){
      assert.ok((await stat(path)).size<128*1024*1024);
      const bytes=await readFile(path);
      for(const marker of markers)assert.ok(!bytes.includes(marker),"unexpected fixture content");
      count++;
    }
  }
  return count;
}

export async function observe(root,worker,password,manual){
  process.env.M0_TEST_EXE=worker;
  let privateDir,profile,token;
  const args=["--exact","--ignored","library::exchange::tests::je_desktop_worker"];
  const source=join(root,"A-exchange");
  const markers=[password,"虚构正文 📝","中文同名"].flatMap(s=>["utf8","utf16le"].map(enc=>Buffer.from(s,enc)));
  const before=await readdir(root);
  const clip=manual?null:sequence();
  if(!manual)assert.match(clip,/^[1-9]\d*$/);
  await runDesktop(async(p,ctx,pid)=>{
    await p.locator("#menus button").first().click();
    await menu(p,"Joplin 加密交换");
    const dialog=p.locator("dialog.exchange");
    const start=dialog.getByText("选择副本并预览",{exact:true});
    for(let step=manual&&!process.argv.includes("--last")?1:3;step<=3;step++){
      if(manual&&step===3){
        // Local reminder only. The WebView and command line never receive this value.
        ps('Add-Type -AssemblyName System.Windows.Forms; $code=[Console]::ReadLine(); [void][Windows.Forms.MessageBox]::Show("请记住本次虚构测试值，点确定后在 Joplin 凭据框手动输入。请勿复制。  "+$code,"JE04 · 第三步",0,64)',password+"\n");
      }
      await start.click();
      native(pid,"选择离线加密副本（包含 info.json）","-Destination",source);
      console.log("JE04 native",step,pid);
      if(!manual)execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/prompt.ps1",
        "-ProcessId",String(pid),"-Joplin"],{input:password+"\n",windowsHide:true,timeout:20000});

      if(step===1){
        await dialog.locator("button.primary:enabled").waitFor({timeout:900000});
        assert.equal(await dialog.locator('[role="alert"],ul').count(),0);
      }else if(step===2){
        await dialog.getByText(/主密码不正确/).waitFor({timeout:900000});
        assert.equal(await dialog.locator("ul").count(),0);
      }else{
        await dialog.getByText(/3 篇笔记 · 5 个附件/).waitFor({timeout:900000});
        assert.ok(!(await p.content()).includes(password));
        const request=!manual&&p.waitForRequest(r=>r.url()==="http://ipc.localhost/exchange"&&r.method()==="POST");
        await dialog.getByText("选择空目录并确认",{exact:true}).click();
        native(pid,"请选择独立空目录");
        await start.waitFor();
        if(request){token=(await request).postDataJSON().request.token;assert.ok(token);}
        await dialog.getByText("取消",{exact:true}).click();
      }
      console.log("JE04 completed",step);
    }
    assert.deepEqual(await readdir(root),before);
    if(!manual)console.log("JE11 clipboard sequence unchanged",sequence()===clip);
  },{
    args,prepare:async dir=>{privateDir=dir;await register(dir,{});},
    beforeRestart:async dir=>{
      await new Promise(resolve=>setTimeout(resolve,2000));
      profile=dir;
      console.log("JE11 inspected app and WebView files",await audit(privateDir,markers),await audit(profile,markers));
    },
    afterRestart:manual?undefined:async p=>{
      await assert.rejects(invoke(p)("exchange",{request:{action:"commit",token,active:""}}),/失效/);
    }
  });
  if(manual){assert.ok(!existsSync(privateDir));return;}
  assert.ok(!existsSync(profile)&&!existsSync(privateDir));
  console.log("JE11 real ticket rejected on restart, isolated profiles removed");
}
