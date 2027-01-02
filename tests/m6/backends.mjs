// Real pending state is produced only by the existing test-only worker.
// Nothing from the ephemeral service (keys, certificates, credentials) is archived.
import assert from "node:assert/strict";
import {once} from "node:events";
import {spawn,execFileSync} from "node:child_process";
import {createInterface} from "node:readline";
import {join} from "node:path";
import {cpSync,readFileSync,writeFileSync,unlinkSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {register,pick,invoke,scan} from "../m2/stage24.mjs";
import {manifest,hash} from "../m2/fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {connect,getEpoch} from "../git/session.mjs";
import {F,N,variants} from "../sync/fixtures.mjs";

const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
async function service(transfer,fn){
  const child=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py",...transfer?["transfer"]:[]],
    {stdio:["pipe","pipe","inherit"],windowsHide:true});
  const done=once(child,"exit");
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const read=async()=>JSON.parse((await lines.next()).value);
  const send=async cmd=>{child.stdin.write(cmd+"\n");return read();};
  const old={...process.env};
  try{
    const seed=Object.fromEntries(Object.entries(F).map(([k,v])=>[k,v.toString("base64")]));
    const setup=transfer?await send(JSON.stringify({seed,format:"sha1"})):await read();
    process.env.OMV_TEST_DAV_CA=setup.ca;
    if(transfer)Object.assign(process.env,{OMV_GT04_HOME:setup.root,OMV_GT04_URL:setup.url,OMV_GT06:"delivery"});
    const value=await fn(setup);
    const final=await send("finish");
    if(transfer)assert.deepEqual(final.rejections,[]);
    else assert.ok(final.same);
    return value;
  }finally{
    child.stdin.end();
    for(const k of ["OMV_TEST_DAV_CA","OMV_GT04_HOME","OMV_GT04_URL","OMV_GT06"]){
      if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];
    }
    assert.equal((await done)[0],0);
  }
}
function snapshot(profile,dest,secret){
  cpSync(profile,dest,{recursive:true,filter:p=>!p.endsWith("session.lock")});
  for(const {path,sha256} of manifest(dest).rows){
    if(!sha256)continue;
    const data=readFileSync(join(dest,path));
    assert.ok(!data.includes(secret)&&!data.includes("BEGIN PRIVATE KEY"));
  }
}
export async function backends(root,worker,exe){
  const g=join(root,"G"),git=join(g,"Git"),dav=join(g,"WebDAV"),local=join(g,"本地");
  let profile,phase;
  process.env.M0_TEST_EXE=worker;
  await service(false,async({origin,secret})=>{
    assert.match(origin,/^https:\/\/127\.0\.0\.1:\d+$/);
    await runDesktop(async(p,ctx,pid)=>{
      await pick(p,dav);
      const epoch=await getEpoch(p);
      const call=(action,data)=>invoke(p)("webdav_settings",{epoch,command:{action,...data}});
      const probe=call("test",{draft:{service:origin,directory:"notes",account:"demo"},request:randomUUID()});
      await p.waitForTimeout(180);
      execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/prompt.ps1","-ProcessId",String(pid)],
        {input:secret+"\n",timeout:18000,windowsHide:true});
      const {revision}=await call("save",{ticket:(await probe).ticket});
      try{
        assert.ok(revision);
        snapshot(profile,join(root,"dav-state"),secret);
      }finally{await call("disconnect",{revision,remove:true});}
    },{args,prepare:dir=>{profile=dir;return register(dir,{dav,local});}});
  });
  await service(true,async({secret,root:home,url})=>{
    assert.match(url,/^https:\/\/127\.0\.0\.1:\d+\//);
    const a=join(home,"A");
    await runDesktop(async(p,ctx,pid)=>{
      const api=await connect(p,pid,a,secret);
      try{
        const first=await api.compare();
        assert.ok(first.writable);
        assert.ok((await api.apply(first.ticket,true)).outcome.success);
        writeFileSync(join(a,N),variants.N甲);
        const plan=await api.compare();
        const fault=join(home,"fault");
        writeFileSync(fault,"fail-verified",{flag:"wx"});
        try{await assert.rejects(api.apply(plan.ticket),/fixture/);}
        finally{unlinkSync(fault);}
        const recovery=(await api.status()).recovery;
        phase=recovery.phase;
        assert.equal(phase,"remote");
        try{
          snapshot(profile,join(root,"pending-state"),secret);
          cpSync(a,join(root,"pending-worktree"),{recursive:true});
        }finally{
          assert.equal((await api.recover(recovery.batch)).outcome.pushed,false);
        }
        cpSync(a,git,{recursive:true});
      }finally{await api.disconnect();}
    },{args,prepare:dir=>{profile=dir;return register(dir,{git:a});}});
  });
  process.env.M0_TEST_EXE=exe;
  const env={SystemRoot:process.env.SystemRoot,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"NUL",GIT_OPTIONAL_LOCKS:"0",GIT_ALLOW_PROTOCOL:""};
  const run=(...cmd)=>execFileSync("git.exe",["-c","core.quotepath=false",...cmd],{cwd:git,encoding:"utf8",env,windowsHide:true}).trimEnd();
  const count=Number(run("rev-list","--count","HEAD"));
  assert.ok(count>=2);
  writeFileSync(join(git,N),"本地修改\n");
  writeFileSync(join(git,"未跟踪.md"),"新笔记\n");
  const dirty=run("status","--porcelain","-z").split("\0").filter(Boolean);
  assert.deepEqual(dirty,[" M "+N,"?? 未跟踪.md"]);
  const before=manifest(g);
  await runDesktop(async p=>{
    const call=invoke(p);
    const {epoch}=await scan(call,"git");
    const request=await call("begin_index",{epoch});
    await call("sync_index",{epoch,request,force:true});
    assert.equal((await call("search_library",{epoch,query:"本地修改"})).length,1);
  },{prepare:dir=>register(dir,{git})});
  assert.deepEqual(manifest(g),before);
  const fixed=before.rows.filter(r=>r.sha256&&!r.path.includes("/.git/"));
  writeFileSync(join(root,"G-inventory.json"),JSON.stringify(before.rows),{flag:"wx"});
  return {files:hash(JSON.stringify(fixed)),count,dirty,phase};
}
