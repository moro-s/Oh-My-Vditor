import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {readFileSync,writeFileSync,appendFileSync,lstatSync,existsSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {tmpdir} from "node:os";
import {createFixture,inventory,hash,content,frozen} from "./fixtures.mjs";

export function compile(){
  assert.equal(process.platform,"win32");
  assert.equal(process.argv.length,2,"temporary roots only; arguments are not supported");
  for(let dir=resolve(tmpdir());;dir=dirname(dir)){
    assert.ok(!lstatSync(dir).isSymbolicLink()&&!existsSync(join(dir,".git")),"unsafe temporary parent");
    if(dir===dirname(dir))break;
  }
  const drive=execFileSync("powershell.exe",["-NoProfile","-Command",
    "$d=[IO.DriveInfo]::new([IO.Path]::GetPathRoot([IO.Path]::GetTempPath())); $d.DriveType.ToString()+' '+$d.DriveFormat"],{windowsHide:true,encoding:"utf8"});
  assert.equal(drive.trim(),"Fixed NTFS");
  const records=execFileSync("cargo",["test","--release","--locked","--offline","--manifest-path",
    "src-tauri/Cargo.toml","--no-run","--message-format=json-render-diagnostics"],{encoding:"utf8",maxBuffer:16*1024*1024})
    .trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const bins=records.filter(r=>r.profile?.test&&r.executable&&r.target.name==="oh-my-vditor");
  assert.equal(bins.length,1,"expected exactly one native Rust test binary");
  const worker=bins[0].executable, regular=resolve("src-tauri/target/release/oh-my-vditor.exe");
  const info={regular:hash(readFileSync(regular)),worker:hash(readFileSync(worker))};
  assert.notEqual(info.worker,info.regular);
  console.log("builds",info);
  return {regular,worker,info};
}

export async function openCase(build,id,fn){
  const lab=await createFixture();
  const dir=key=>join(lab.home,key);
  console.log(id,lab.home);
  const save=(name,record)=>writeFileSync(dir("evidence/"+name+".json"),JSON.stringify(record,null,2)+"\n",{flag:"wx"});
  save("builds",build.info);
  const children=new Set();
  // Only anonymous traffic counts and stages for UI diagnostics.
  const record=entry=>{
    const {pid,request,response}=entry;
    const row=id.startsWith("SY06.")?{pid,action:request.action,event:response.event,index:response.index,
      error:response.error,counts:response.counts}:entry;
    appendFileSync(dir("evidence/requests.jsonl"),JSON.stringify(row)+"\n");
  };
  let seq=0;
  async function snapshot(label){
    const all={};
    for(const name of ["A","B","R","R2","PA","PB","seed","outside"])all[name]=await inventory(dir(name));
    save(++seq+"-"+label,all);
    return all;
  }
  const initial=await snapshot("initial");
  assert.deepEqual(content(initial.A),frozen().files);
  assert.deepEqual(content(initial.seed),frozen().files);
  for(const name of ["B","R","R2","PA","PB"])assert.deepEqual(initial[name],{});
  async function start(grant,error){
    const child=spawn(build.worker,["--exact","library::sync::lab::worker","--nocapture"],{
      env:{...process.env,OMV_SYNC_LAB:"pipe-v1"},stdio:["pipe","pipe","inherit"],windowsHide:true
    });
    const done=once(child,"exit");
    children.add(child);
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    async function call(data,want,signal){
      let reached=false;
      const timer=setTimeout(()=>child.kill(),id.startsWith("SY07.3-")?1200000:90000);
      try{
        child.stdin.write(JSON.stringify(data)+"\n");
        while(true){
          const {value,done:ended}=await lines.next();
          assert.ok(!ended,"native worker stopped");
          if(!value.startsWith("SYNC "))continue;
          const response=JSON.parse(value.slice(5));
          const request=data===grant?{action:"start",side:data.side,endpoint:data.endpoint}:data;
          if(response.event && typeof signal==="function"){
            record({pid:child.pid,request,response});
            child.stdin.write(await signal(response)+"\n");
            continue;
          }
          if(response.event){
            assert.ok(signal&&!reached,"unexpected boundary");
            assert.deepEqual(response,{event:data.fault.barrier.at,index:data.fault.barrier.index});
            reached=true;
            record({pid:child.pid,request,response,signal});
            if(signal==="kill"){
              assert.ok(child.kill("SIGKILL"));
              const exit=await done;
              assert.notEqual(exit[0],0);
              record({pid:child.pid,request:{action:"terminated"},response:{exit}});
              children.delete(child);
              return;
            }
            child.stdin.write(signal+"\n");
            continue;
          }
          if(signal && typeof signal!=="function")assert.ok(reached,"worker did not reach expected boundary "+JSON.stringify(response).slice(0,240));
          record({pid:child.pid,request,response});
          if(typeof signal==="function")return response;
          if(Array.isArray(want))assert.ok(want.includes(response.error),JSON.stringify(response));
          else assert.equal(response.error,want,JSON.stringify(response).slice(0,320));
          return response;
        }
      }finally{clearTimeout(timer);}
    }
    const first=await call(grant,error);
    async function close(){
      child.stdin.end();
      assert.equal((await done)[0],0);
      children.delete(child);
    }
    if(error){
      assert.ok(Object.values(first.counts).every(n=>n===0));
      await close();
      return;
    }
    assert.equal(first.ok,"ready");
    return {
      call,close,pid:child.pid,side:grant.side,
      preview:async (options={},err)=>call({action:"preview",...options},err),
      fill:(view,err,fault,options={})=>call({action:"fill",token:view.ok.token,fault,...options},err)
    };
  }
  const connect=async (side="A",endpoint="R",fresh=false)=>start(await lab.grant(side,endpoint,fresh));
  try{
    await fn({lab,dir,start,connect,snapshot,save,initial});
    const final=await snapshot("final");
    assert.deepEqual(final.outside,initial.outside);
    assert.deepEqual(final.seed,initial.seed);
    assert.deepEqual(final.R2,initial.R2);
    for(const profile of ["PA","PB"])assert.ok(Object.keys(final[profile]).every(path=>{
      const k=id.startsWith("SY06.")?path.replace(/^[a-f0-9-]{36}\//,""):path;
      return /^(verified|progress)-R2?\.(json|previous)$/.test(k)||/^[a-f0-9-]+\.(backup|intent|copy|quarantine)$/.test(k)||/^[a-f0-9-]+\.(grant|used)$/.test(k);
    }));
    console.log(id,"OK");
  }finally{
    for(const child of children)if(child.exitCode===null)child.kill();
  }
}

export async function settle({connect,snapshot,dir},a,b,options={}){
  a??=await connect();
  b??=await connect("B");
  for(const client of [a,b,a]){
    const view=await client.preview(options);
    assert.ok(!Object.values(view.ok.items).includes("conflict"));
    await client.fill(view);
  }
  const before=await snapshot("settled");
  for(const client of [a,b]){
    for(const reverse of [false,true]){
      const view=await client.preview({...options,reverse});
      assert.deepEqual(view.ok.items,{});
      const result=await client.fill(view);
      for(const key of ["attempts","creates","reads","replacements","removals","verified"])assert.equal(result.counts[key],view.counts[key]);
    }
  }
  const after=await snapshot("empty-twice");
  for(const profile of ["PA","PB"]){
    const receipt=JSON.parse(readFileSync(join(dir(profile),"verified-R.json"),"utf8"));
    assert.equal(receipt.schema,2);
    const live=Object.entries(receipt.files).filter(([,v])=>v!=="absent");
    const actual=Object.fromEntries(live.map(([path,v])=>[path,{bytes:v.present.bytes,sha256:v.present.sha256}]));
    assert.deepEqual(actual,content(after.R));
    assert.deepEqual(Object.keys(receipt.identities).sort(),Object.keys(after.R).sort());
    for(const path of Object.keys(after.R))assert.deepEqual(content(after[profile.slice(1)])[path],actual[path]);
  }
  assert.deepEqual(after,before);
  await a.close();
  await b.close();
  return after;
}
