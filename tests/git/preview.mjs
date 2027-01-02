// GT03. Independent fixture snapshots include every user ref, FETCH_HEAD,
// index, pack, ignored file, unrelated branch and outside sentinel.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {writeFile,utimes} from "node:fs/promises";
import {join} from "node:path";
import {compile} from "../sync/harness.mjs";
import {F,N,J,K,P,variants,frozen} from "../sync/fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,pick,invoke} from "../m2/stage24.mjs";

const {worker}=compile(),filter=process.env.OMV_GT03?.split(",");
const chosen=group=>!filter||filter.includes(group);
const groups=["empty","common","scope","index","history","fault","peer","sha256","integrity"];
assert.ok(!filter||filter.every(v=>groups.includes(v)));
const server=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py","preview"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
const done=once(server,"exit"),stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
const control=async cmd=>{server.stdin.write(cmd+"\n");return JSON.parse((await stream.next()).value);};
const setup=await control(JSON.stringify(Object.fromEntries(Object.entries(F).map(([p,v])=>[p,v.toString("base64")]))));
const {root,head,tree,secret}=setup;
console.log("GT03",head,tree);
const expected=frozen().files;
for(const name of Object.keys(F))assert.equal(setup.expected[name],expected[name].sha256);
const a=join(root,"A"),b=join(root,"B"),u=join(root,"Unborn"),peer=join(root,"Peer");
const prepare=dir=>register(dir,{a,b,u,peer});
const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
process.env.OMV_TEST_DAV_CA=setup.ca;
process.env.M0_TEST_EXE=worker;
const getEpoch=p=>p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").book);
async function connect(p,pid,path){
  await pick(p,path);
  const epoch=await getEpoch(p);
  const git=(action,opt={})=>invoke(p)("git_settings",{epoch,command:{action,...opt}});
  const {repo,revision:prior}=await git("inspect");
  let revision=prior;
  if(!revision){
    const request=randomUUID(),draft={remote:"origin",fingerprint:repo.fingerprint,
      branch:"notes",account:"demo",author:"Fixture",email:"fixture@example.invalid"};
    const pending=git("test",{draft,request}).then(data=>({data}),e=>({error:String(e)}));
    await p.waitForTimeout(160);
    execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/prompt.ps1","-ProcessId",String(pid),"-Git"],
      {input:secret+"\n",timeout:18000,windowsHide:true});
    const {data,error}=await pending;
    if(error)throw Error(error);
    revision=(await git("save",{ticket:data.ticket,confirm_initial:data.initial})).revision;
  }
  let request;
  const call=(action,extra={})=>invoke(p)("git_preview",{epoch,request,revision,command:{action,...extra}});
  const compare=()=>{request=randomUUID();return call("compare");};
  return {compare,verify:ticket=>call("verify",{ticket}),cancel:()=>call("cancel"),disconnect:()=>git("disconnect",{revision})};
}
async function unchanged(label,operation){
  await control("freeze");
  try{await operation();}
  finally{await control("check");}
  console.log("PASS",label);
}
function same(view,empty=false){
  assert.equal(view.blocked,null);
  assert.ok(view.ticket);
  assert.equal(view.plan.steps.length,5);
  for(const {path,action,expected:row} of view.plan.steps){
    assert.equal(action,empty?"upload":"align");
    assert.equal(row.local.sha256,expected[path].sha256);
    assert.equal(row.local.bytes,expected[path].bytes);
    assert.equal(row.remote?.sha256,empty?undefined:row.local.sha256);
  }
}
try{
  for(const [label,path] of [["empty",u],["common",a]]){
    if(!chosen(label))continue;
    let prior;
    await unchanged(label+" × 2 + cancel + restart",()=>runDesktop(async(p,ctx,pid)=>{
      const api=await connect(p,pid,path);
      try{
        const first=await api.compare();
        same(first,path===u);
        prior=first.plan;
        await api.cancel();
        await assert.rejects(api.verify(first.ticket),/stale/);
        const again=await api.compare();
        assert.deepEqual(again.plan,prior);
        assert.ok((await api.verify(again.ticket)).verified);
        await assert.rejects(api.verify(again.ticket),/stale/);
      }catch(error){
        await api.disconnect();
        throw error;
      }
    },{prepare,args,afterRestart:async(p,ctx,pid)=>{
      const api=await connect(p,pid,path);
      try{
        assert.deepEqual((await api.compare()).plan,prior);
        await p.locator("#sync").click();
        const box=p.locator("#gitPreview");
        await box.getByText("只读预览",{exact:true}).click();
        await box.getByText(/复核预览/).waitFor();
        assert.ok(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await box.getByText("取消预览",{exact:true}).click();
        await box.getByText("只读预览",{exact:true}).waitFor();
      }finally{await api.disconnect();}
    }}));
  }
  if(groups.slice(2).some(chosen))await runDesktop(async(p,ctx,pid)=>{
    if(chosen("sha256")){
      const api=await connect(p,pid,b);
      try{await unchanged("sha256",async()=>{const v=await api.compare();same(v);assert.equal(v.remote.length,64);});}
      finally{await api.disconnect();}
    }
    if(chosen("integrity")){
      const api=await connect(p,pid,b);
      try{
        await writeFile(join(b,"selected.png"),F[P]);
        await writeFile(join(b,"asset.md"),"![image](selected.png)");
        await unchanged("explicit attachment choice + verify",async()=>{
          await p.locator("#sync").click();
          const box=p.locator("#gitPreview");
          await box.getByText("只读预览",{exact:true}).click();
          await box.getByText(/本机跳过/).click();
          await box.getByText("纳入本次预览",{exact:true}).click();
          const row=box.locator(".row").filter({hasText:"selected.png"});
          await row.getByText(/附件/).waitFor();
          await box.getByText("复核预览",{exact:true}).click();
          await box.getByText(/复核一致/).waitFor();
          await row.getByText(/附件/).waitFor();
          await box.getByText("取消预览",{exact:true}).click();
          await p.keyboard.press("Escape");
        });
        const prior=await api.compare();
        assert.equal(prior.local_skipped["selected.png"],"confirmation");
        await writeFile(join(b,"asset.md"),"changed");
        await unchanged("saved edit invalidates preview",()=>assert.rejects(api.verify(prior.ticket),/stale/));
        await control("missing-history");
        await unchanged("missing local historical blob",()=>assert.rejects(api.compare(),/objects/));
      }finally{await api.disconnect();}
    }
    if(chosen("peer")){
      const api=await connect(p,pid,peer);
      try{
        await writeFile(join(peer,N),variants.N乙);
        await unchanged("second independent clone",async()=>{
          assert.equal((await api.compare()).plan.steps.find(s=>s.path===N).action,"conflict");
        });
      }finally{await api.disconnect();}
    }
    if(!["fault","scope","history","index"].some(chosen))return;
    const api=await connect(p,pid,a);
    try{
      if(chosen("fault")){
        for(const [mode,reason] of [["vanished",/vanished/],["truncated",/objects/],["deny",/denied/]]){
          await control(mode);
          await unchanged(mode,()=>assert.rejects(api.compare(),reason));
        }
        await control("normal");
        await unchanged("retry",async()=>same(await api.compare()));
      }
      if(chosen("scope")){
        await control("extra");
        for(const [name,raw] of Object.entries({".gitignore":"ignored.md\n","ignored.md":"ignore",
          "draft.tmp":"tmp","credentials.md":"synthetic","photo.png":F[P],"_resources/unused.txt":"unused",
          "new.md":"![image](photo.png)","tmp.bin":"unsupported",[N]:variants.N甲}))await writeFile(join(a,name),raw);
        await utimes(join(a,K),1,1);
        await unchanged("scope",async()=>{
          const v=await api.compare(),by=Object.fromEntries(v.plan.steps.map(s=>[s.path,s.action]));
          assert.equal(by[N],"conflict");
          assert.equal(by[K],"align");
          assert.equal(by["new.md"],"upload");
          assert.equal(by["_resources/unused.txt"],"upload");
          assert.ok(v.unreferenced.includes("_resources/unused.txt"));
          for(const [name,reason] of Object.entries({"ignored.md":"ignored",".git":"excluded","credentials.md":"excluded","draft.tmp":"excluded","photo.png":"confirmation","tmp.bin":"type"})){
            assert.equal(v.local_skipped[name],reason);
            assert.ok(!by[name]);
          }
          assert.equal(v.remote_skipped["script.bin"],"tracked");
          assert.ok(!by["script.bin"]);
        });
      }
      if(chosen("history")){
        const prior=await api.compare();
        await control("same-tree");
        await unchanged("same tree, new commit",async()=>{
          await assert.rejects(api.verify(prior.ticket),/stale/);
          const v=await api.compare();
          assert.equal(v.tree,prior.tree);assert.notEqual(v.remote,prior.remote);
          assert.deepEqual(v.plan,prior.plan);
        });
      }
      if(chosen("index")){
        for(const mode of ["staged","partial","other","unmerged","unpushed"]){
          await control(mode);
          await unchanged(mode,async()=>{
            if(mode==="unmerged")return assert.rejects(api.compare(),/unmerged/);
            const v=await api.compare();
            assert.ok(!v.plan&&!v.ticket);
            if(mode==="unpushed"){
              assert.equal(v.blocked,"unpushed");assert.equal(v.unpushed.length,1);
            }else{assert.equal(v.blocked,"staged");assert.deepEqual(v.staged,[mode==="other"?"other.bin":J]);}
          });
        }
      }
      if(chosen("history")){
        await control("unrelated");
        await unchanged("unrelated",async()=>assert.equal((await api.compare()).blocked,"unrelated"));
      }
    }finally{await api.disconnect();}
  },{prepare,args});
}finally{
  const result=await control("finish");server.stdin.end();
  assert.equal((await done)[0],0);
  console.log("GT03 unchanged",result);
}
