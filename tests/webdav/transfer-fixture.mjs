// DAV04 and DAV05. Only disposable NTFS grants, ephemeral CA and loopback service.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {readFileSync,writeFileSync,readdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {createFixture,inventory,content,hash,put,frozen,F} from "../sync/fixtures.mjs";

const delivery=new URL(import.meta.url).searchParams.has("delivery");
const desktop=new URL(import.meta.url).searchParams.has("workspace");
const recovery=new URL(import.meta.url).searchParams.has("recovery");
const group=(delivery?process.env.OMV_DAV07:desktop?process.env.OMV_DAV06:recovery?process.env.OMV_DAV05:process.env.OMV_DAV04)??"";
const selected=id=>{
  const filter=id.startsWith("DAV07.")?process.env.OMV_DAV07:group;
  return !filter||filter.split(",").some(prefix=>id.startsWith(prefix));
};
const manifest="src-tauri/Cargo.toml";
const artifacts=execFileSync("cargo",["test",...(desktop&&process.env.OMV_DAV07?.includes("DAV07.size")?["--release","--features","custom-protocol"]:[]),"--bin","oh-my-vditor","--manifest-path",manifest,
  "--locked","--offline","--no-run","--message-format=json-render-diagnostics"],{encoding:"utf8",maxBuffer:16*1024*1024})
  .trim().split(/\r?\n/).map(x=>JSON.parse(x)).filter(r=>r.executable&&r.profile?.test);
assert.equal(artifacts.length,1);
const worker=artifacts[0].executable;
const binary=hash(readFileSync(worker));
console.log("DAV binary",binary);
function pipe(exe,args,prefix=""){
  const child=spawn(exe,args,{stdio:["pipe","pipe","inherit"],windowsHide:true});
  const done=once(child,"exit"),stream=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=data=>child.stdin.write(JSON.stringify(data)+"\n");
  async function receive(){
    for(;;){
      const {done,value}=await stream.next();
      if(done)throw Error("unexpected runner exit");
      if(value.startsWith(prefix))return JSON.parse(value.slice(prefix.length));
    }
  }
  return {child,send,receive,kill:async()=>{child.kill();await done;},end:async()=>{if(child.killed)return;child.stdin.end();const [code]=await done;assert.equal(code,0);}};
}
const server=pipe("wsl.exe",["-d","Ubuntu-24.04","--exec","python3","-B","-u",
  "tests/webdav/transfer.py",".m0-test/m40-packages"]);
const accounts=Object.fromEntries([..."ABCD"].map(s=>[s,randomUUID()]));
const seed=Object.fromEntries(Object.entries(F).map(([k,v])=>[k,v.toString("base64")]));
const encode=v=>Buffer.from(v).toString("base64");
const digest=bytes=>({bytes:bytes.length,sha256:hash(bytes)});
const writes=r=>r.http.filter(s=>/^(PUT|DELETE|MKCOL) /.test(s));
let setup,passed=0;
async function example(id,test,{empty=false,edge=false,isolated=false,initial=true}={}){
  if(!selected(id))return;
  console.log("start",id);
  const fixture=await createFixture(),root=s=>join(fixture.home,s),caseId=randomUUID();
  const clients=[],trace=[];
  const remote=async(op={})=>{
    server.send(op);
    const result=await server.receive();
    assert.deepEqual(result.errors,[]);
    return result;
  };
  if(recovery||delivery){empty=true;edge=true;}
  const r=await remote({case:caseId,files:empty?{}:seed});
  assert.deepEqual(content(r.files),empty?{}:frozen().files);
  if(!empty)for(const [p,bytes] of Object.entries(F))put(root("B"),p,bytes);
  async function connect(side){
    const p=pipe(worker,["--exact","library::dav::transfer_lab::dav04_worker","--ignored","--nocapture"],"DAV04 ");
    clients.push(p);
    p.send({...await fixture.grant(side),case:caseId,port:edge?setup.edge:setup.port,ca:setup.ca,password:accounts[side]});
    assert.ok((await p.receive()).ready);
    const call=async data=>{
      p.send(data);
      const res=await p.receive();
      if(recovery||delivery)trace.push({side,action:data.action??data,error:res.error,next:res.next,verified:res.verified,
        pause:res.pause,items:res.items,status:res.status,success:res.last_success});
      return res;
    };
    const preview=async(error=null)=>{
      const v=await call({action:"preview"});
      assert.equal(v.error??null,error,JSON.stringify(v.error));
      return v;
    };
    const confirm=async(v,{error=null,approval={updates:true},pause,inject}={})=>{
      let res=await call({action:"confirm",token:v.token,approval,pause});
      if(pause){
        assert.equal(res.pause,pause.at,JSON.stringify(res));
        const answer=await inject();
        res=await call(answer??"continue");
      }
      if(Array.isArray(error))assert.ok(error.includes(res.error),JSON.stringify(res));
      else assert.equal(res.error,error,JSON.stringify(res));
      return res;
    };
    const state=()=>JSON.parse(readFileSync(root("P"+side+"/dav-transfer.json"),"utf8"))[0];
    return {side,pid:p.child.pid,call,preview,confirm,state,kill:p.kill,signal:p.send,
      sync:async(options)=>confirm(await preview(),options),
      path:p=>join(root(side),p),write:(p,bytes)=>writeFileSync(join(root(side),p),bytes),
      add:(p,bytes)=>put(root(side),p,bytes),remove:p=>unlinkSync(join(root(side),p)),
      read:p=>readFileSync(join(root(side),p)),backups:()=>readdirSync(root("P"+side)).filter(n=>n.endsWith(".bak")).map(n=>readFileSync(root("P"+side+"/"+n)))};
  }
  try{
    const a=desktop?null:await connect("A"),b=desktop?null:await connect("B");
    if(recovery||delivery&&initial){
      assert.equal((await a.sync()).verified,5);
      assert.equal((await b.sync()).verified,5);
    }else if(!empty)for(const client of [a,b])assert.equal((await client.sync()).verified,5);
    const third=async(c,path,body)=>{await remote({c,path,body:body&&encode(body)});};
    const fault=async(kind,method,path)=>{await remote({fault:{kind,method,path}});};
    const local=s=>inventory(root(s));
    const reopened=await test({a,b,third,remote,root,local,fault,connect,trace,setup,worker,...(desktop?{caseId,accounts}:{})});
    if(!isolated){
      const start=await remote(),before=[await local("A"),await local("B")];
      for(const [i,client] of [reopened?.a??a,reopened?.b??b].entries()){
        for(let loop=0;loop<2;loop++){
          const v=await client.preview();
          assert.deepEqual(v.items,{});
          if(recovery||delivery)assert.equal(v.resume,null);
          assert.equal((await client.confirm(v)).verified,0);
        }
        assert.deepEqual(await local(client.side),before[i]);
        assert.deepEqual(content(before[i]),content(start.files));
      }
      if(delivery)for(const client of [reopened?.a??a,reopened?.b??b]){
        const receipt=client.state();
        assert.ok(!receipt.pending&&!receipt.awaiting?.length&&!receipt.batch&&!receipt.blocked&&!receipt.disputed.length);
      }
      const after=await remote();
      assert.deepEqual(writes(after),writes(start));
      assert.deepEqual(after.files,start.files);
    }
    const final=await remote({end:true});
    assert.equal(readFileSync(root("outside/哨兵.md"),"utf8"),"不可读写");
    const evidence={...final,id,binary,trace,A:await local("A"),B:await local("B")};
    writeFileSync(root(delivery||id.startsWith("DAV07.")?"evidence/dav07.json":desktop?"evidence/dav06.json":recovery?"evidence/dav05.json":"evidence/dav04.json"),JSON.stringify(evidence,null,2),{flag:"wx"});
    if(desktop||delivery)console.log("PASS",id,fixture.run,"writes",writes(final).length);
    else console.log("PASS",id,fixture.run,"writes",writes(final).join(","),"A/B",Object.keys(a.state().base).length,Object.keys(b.state().base).length);
    passed++;
  }finally{
    for(const p of clients)await p.end();
  }
}

export async function suite(run){
try{
  server.send(accounts);
  setup=await server.receive();
  assert.ok(Number.isInteger(setup.port)&&Number.isInteger(setup.edge));
  await run();
  assert.ok(passed>0);
}finally{await server.end();}
console.log(delivery||process.env.OMV_DAV07?"DAV07 total":desktop?"DAV06 total":recovery?"DAV05 total":"DAV04 total",passed);
}
export {example,selected,digest,writes,pipe,encode};
