// DAV04. Only disposable NTFS grants, ephemeral CA and loopback service.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {readFileSync,writeFileSync,readdirSync,unlinkSync,renameSync,existsSync} from "node:fs";
import {join,resolve} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {createFixture,inventory,content,hash,put,frozen,F,N,K,P,variants as V} from "../sync/fixtures.mjs";

const group=process.env.OMV_DAV04??"";
const selected=id=>!group||group.split(",").some(prefix=>id.startsWith(prefix));
const manifest="src-tauri/Cargo.toml";
const artifacts=execFileSync("cargo",["test","--bin","oh-my-vditor","--manifest-path",manifest,
  "--locked","--offline","--no-run","--message-format=json-render-diagnostics"],{encoding:"utf8",maxBuffer:16*1024*1024})
  .trim().split(/\r?\n/).map(x=>JSON.parse(x)).filter(r=>r.executable&&r.profile?.test);
assert.equal(artifacts.length,1);
const worker=artifacts[0].executable;
console.log("DAV04 binary",hash(readFileSync(worker)));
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
  return {child,send,receive,end:async()=>{child.stdin.end();const [code]=await done;assert.equal(code,0);}};
}
const server=pipe("wsl.exe",["-d","Ubuntu-24.04","--exec","python3","-B","-u",
  "tests/webdav/transfer.py",".m0-test/m40-packages"]);
const accounts=Object.fromEntries([..."ABCD"].map(s=>[s,randomUUID()]));
const seed=Object.fromEntries(Object.entries(F).map(([k,v])=>[k,v.toString("base64")]));
const encode=v=>Buffer.from(v).toString("base64");
const digest=bytes=>({bytes:bytes.length,sha256:hash(bytes)});
const writes=r=>r.http.filter(s=>/^(PUT|DELETE|MKCOL) /.test(s));
let setup,passed=0;
async function example(id,test,{empty=false,edge=false,isolated=false}={}){
  if(!selected(id))return;
  console.log("start",id);
  const fixture=await createFixture(),root=s=>join(fixture.home,s),caseId=randomUUID();
  const clients=[];
  const remote=async(op={})=>{
    server.send(op);
    const result=await server.receive();
    assert.deepEqual(result.errors,[]);
    return result;
  };
  const r=await remote({case:caseId,files:empty?{}:seed});
  assert.deepEqual(content(r.files),empty?{}:frozen().files);
  if(!empty)for(const [p,bytes] of Object.entries(F))put(root("B"),p,bytes);
  async function connect(side){
    const p=pipe(worker,["--exact","library::dav::transfer_lab::dav04_worker","--ignored","--nocapture"],"DAV04 ");
    clients.push(p);
    p.send({...await fixture.grant(side),case:caseId,port:edge?setup.edge:setup.port,ca:setup.ca,password:accounts[side]});
    assert.ok((await p.receive()).ready);
    const call=async data=>{p.send(data);return p.receive();};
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
    return {side,call,preview,confirm,state,
      sync:async(options)=>confirm(await preview(),options),
      path:p=>join(root(side),p),write:(p,bytes)=>writeFileSync(join(root(side),p),bytes),
      add:(p,bytes)=>put(root(side),p,bytes),remove:p=>unlinkSync(join(root(side),p)),
      read:p=>readFileSync(join(root(side),p)),backups:()=>readdirSync(root("P"+side)).filter(n=>n.endsWith(".bak")).map(n=>readFileSync(root("P"+side+"/"+n)))};
  }
  try{
    const a=await connect("A"),b=await connect("B");
    if(!empty)for(const client of [a,b])assert.equal((await client.sync()).verified,5);
    const third=async(c,path,body)=>{await remote({c,path,body:body&&encode(body)});};
    const fault=async(kind,method,path)=>{await remote({fault:{kind,method,path}});};
    const local=s=>inventory(root(s));
    await test({a,b,third,remote,root,local,fault,connect});
    if(!isolated){
      const start=await remote(),before=[await local("A"),await local("B")];
      for(const [i,client] of [a,b].entries()){
        for(let loop=0;loop<2;loop++){
          const v=await client.preview();
          assert.deepEqual(v.items,{});
          assert.equal((await client.confirm(v)).verified,0);
        }
        assert.deepEqual(await local(client.side),before[i]);
        assert.deepEqual(content(before[i]),content(start.files));
      }
      const after=await remote();
      assert.deepEqual(writes(after),writes(start));
      assert.deepEqual(after.files,start.files);
    }
    const final=await remote({end:true});
    assert.equal(readFileSync(root("outside/哨兵.md"),"utf8"),"不可读写");
    const evidence={...final,A:await local("A"),B:await local("B")};
    writeFileSync(root("evidence/dav04.json"),JSON.stringify(evidence,null,2),{flag:"wx"});
    console.log("PASS",id,fixture.run,"writes",writes(final).join(","),"A/B",Object.keys(a.state().base).length,Object.keys(b.state().base).length);
    passed++;
  }finally{
    for(const p of clients)await p.end();
  }
}

const updates={updates:true};
const del=path=>({approval:{...updates,confirm_deletes:[path]}});
async function run(){
  await example("1-seed",async({a,b,remote,local})=>{
    const initial=await local("A"),v=await a.preview();
    assert.equal(v.plan.transfer_bytes,243);
    assert.deepEqual(Object.values(v.items),Array(5).fill("upload"));
    await a.call({action:"cancel"});
    await a.confirm(v,{error:"stale"});
    assert.deepEqual((await remote()).files,{});
    assert.deepEqual(writes(await remote()),[]);
    assert.deepEqual(await local("A"),initial);
    assert.equal((await a.sync()).verified,5);
    assert.deepEqual(content((await remote()).files),frozen().files);
    assert.equal((await b.sync()).verified,5);
    for(const [p,bytes] of Object.entries(F))assert.deepEqual(b.read(p),bytes);
    assert.equal(writes(await remote()).filter(v=>v==="PUT 201").length,5);
  },{empty:true});
  await example("1-parent",async({a,b,third})=>{
    const path="新建/深层/周报 +#100%.md";
    a.add(path,V.U);
    await a.sync({pause:{at:"parent",path:"新建"},inject:()=>third("MKCOL","新建")});
    await b.sync();
    assert.deepEqual(b.read(path),V.U);
  });
  await example("1-collision",async({a,b,third,remote})=>{
    const path="抢先.md";
    a.add(path,V.U);
    await a.sync({error:"changed",pause:{at:"submit",path},inject:()=>third("PUT",path,V.U乙)});
    assert.deepEqual(a.read(path),V.U);
    assert.deepEqual(content((await remote()).files)[path],digest(V.U乙));
    assert.equal(a.state().base[path],undefined);
    // Simulate an explicit manual choice on a disposable copy after proving both values survived.
    a.write(path,V.U乙);
    await wait(2100);
    await a.sync();await b.sync();
  });
  await remaining();
}

try{
  server.send(accounts);
  setup=await server.receive();
  assert.ok(Number.isInteger(setup.port)&&Number.isInteger(setup.edge));
  await run();
  assert.ok(passed>0);
}finally{await server.end();}
console.log("DAV04 total",passed);
async function remaining(){
  for(const stage of ["preview","submit"])for(const op of ["replace","delete","recreate"]){
    await example("2-"+stage+"-"+op,async({a,b,third,remote})=>{
      a.write(N,V.N甲);
      const v=await a.preview(),before=a.state();
      async function race(){
        if(op!=="replace")await third("DELETE",N);
        if(op!=="delete")await third(op==="replace"?"replace":"PUT",N,V.N乙);
      }
      if(stage==="preview"){
        await race();
        if(op!=="delete")await wait(2100);
        await a.confirm(v,{error:"stale"});
      }else{
        await a.confirm(v,{error:"changed",pause:{at:"submit",path:N},inject:race});
        assert.ok(a.backups().some(bytes=>bytes.equals(F[N])));
        assert.ok(writes(await remote()).includes("PUT 412"));
      }
      assert.deepEqual(a.state(),before);
      assert.deepEqual(a.read(N),V.N甲);
      assert.deepEqual(content((await remote()).files)[N],op==="delete"?undefined:digest(V.N乙));
      // Preserve the edited candidate separately before explicit fixture reconciliation.
      writeFileSync(join(a.path(".."),"evidence","pending-A.md"),a.read(N),{flag:"wx"});
      if(op==="delete"){
        a.remove(N);
        await a.sync();await b.sync(del(N));
      }else{
        if(stage==="submit")await wait(2100);
        a.write(N,V.N乙);await a.sync();await b.sync();
      }
    });
  }
  await nextCases();
}
async function nextCases(){
  for(const mode of ["replace","locked","stage"]){
    await example("3-"+mode,async({a,b,root,local})=>{
      b.write(N,V.N乙);
      await b.sync();
      const before=await local("A"),state=a.state();
      let locker;
      try{
        const result=await a.sync({
          pause:{at:mode==="stage"?"stage":"submit",path:N},
          error:mode==="stage"?"no-space":mode==="locked"?["source","locked"]:"stale",
          inject:async()=>{
            if(mode==="stage")return "stage-error";
            if(mode==="replace"){
              execFileSync(process.execPath,["-e",
                "const f=require('node:fs'),p=process.argv[1];f.writeFileSync(p+'.change',Buffer.from(process.argv[2],'base64'));f.renameSync(p+'.change',p)",
                a.path(N),encode(V.N甲)],{windowsHide:true});
            }else{
              locker=pipe("pwsh.exe",["-NoProfile","-Command",
                "$ErrorActionPreference='Stop';$f=[IO.File]::Open([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())),'Open','ReadWrite','None');try{[Console]::WriteLine('true');[void][Console]::ReadLine()}finally{$f.Dispose()}"]);
              locker.child.stdin.write(encode(a.path(N))+"\n");
              assert.ok(await locker.receive());
            }
          }
        });
        assert.equal(result.verified,0);
      }finally{if(locker)await locker.end();}
      assert.deepEqual(a.state(),state);
      assert.ok(a.backups().some(bytes=>bytes.equals(F[N])));
      if(mode==="replace"){
        assert.deepEqual(a.read(N),V.N甲);
        writeFileSync(root("evidence/external.md"),a.read(N));
        a.write(N,F[N]);
      }else assert.deepEqual(await local("A"),before);
      assert.equal((await a.sync()).verified,1);
      assert.deepEqual(a.read(N),V.N乙);
    });
  }
  await deletions();
}
async function deletions(){
  await example("4-confirm",async({a,b,remote})=>{
    a.remove(K);
    let v=await a.preview();
    await a.call({action:"cancel"});
    await a.confirm(v,{error:"stale"});
    await a.sync({error:"delete-confirmation"});
    await a.sync({...del("归档"),error:"delete-confirmation"});
    assert.deepEqual(writes(await remote()),[]);
    const before=await a.preview();
    await a.confirm(before,del(K));
    await a.confirm(before,{...del(K),error:"stale"});
    await b.sync(del(K));
    assert.ok(b.backups().some(v=>v.equals(F[K])));
    assert.ok(a.backups().some(v=>v.equals(F[K])));
    assert.deepEqual(writes(await remote()),["DELETE 204"]);
  });
  await example("4-changed",async({a,b,remote,third})=>{
    a.remove(K);
    await a.sync({...del(K),pause:{at:"submit",path:K},inject:()=>third("replace",K,V.K甲),error:"changed"});
    const r=await remote();
    assert.deepEqual(writes(r),["PUT 204","DELETE 412"]);
    assert.deepEqual(content(r.files)[K],digest(V.K甲));
    assert.ok(a.backups().some(v=>v.equals(F[K])));
    await wait(2100);
    a.add(K,V.K甲);
    await a.sync();await b.sync();
  });
  await example("4-linked",async({a,b,remote})=>{
    a.remove(P);
    await a.sync({...del(P),error:"dependency"});
    assert.deepEqual(writes(await remote()),[]);
    assert.deepEqual(content((await remote()).files)[P],digest(F[P]));
    a.add(P,F[P]);
    assert.deepEqual((await b.preview()).items,{});
  });
  await example("4-both",async({a,b,remote,third})=>{
    a.remove(K);b.remove(K);
    await third("DELETE",K);
    for(const c of [a,b]){
      const v=await c.preview();
      assert.deepEqual(v.items,{[K]:"align"});
      await c.confirm(v);
      assert.equal(c.state().base[K],"absent");
    }
    assert.deepEqual(writes(await remote()),["DELETE 204"]);
  });
  await moves();
}
async function moves(){
  const old="_attachments/示例.png",dest="_resources/图 新.png",doc="归档/图片测试.md";
  const body=path=>Buffer.from("# 新图\n\n![示例](../"+path.replace(" ","%20")+")\n");
  for(const failure of ["image","note","delete"]){
    await example("5-"+failure,async({a,b,remote,fault})=>{
      a.add(old,V.green);a.add(doc,body(old));
      const first=await a.preview();
      assert.deepEqual(first.plan.steps.map(s=>s.path),[old,doc]);
      await a.confirm(first);await b.sync();
      renameSync(a.path(old),a.path(dest));
      a.write(doc,body(dest));
      const v=await a.preview();
      const paths=[dest,doc,old],index=["image","note","delete"].indexOf(failure);
      assert.deepEqual(v.plan.steps.map(s=>s.path),paths);
      await fault("reject",failure==="delete"?"DELETE":"PUT",paths[index]);
      const result=await a.confirm(v,{...del(old),error:"denied"});
      assert.equal(result.verified,index);
      const mid=content((await remote()).files);
      assert.deepEqual(mid[old],digest(V.green));
      assert.deepEqual(mid[doc],digest(body(index===2?dest:old)));
      assert.deepEqual(mid[dest],index?digest(V.green):undefined);
      const next=await a.preview();
      assert.deepEqual(next.plan.steps.map(s=>s.path),paths.slice(index));
      await a.confirm(next,del(old));
      const r=await remote();
      assert.deepEqual(r.events.filter(([m])=>["PUT","DELETE"].includes(m))
        .filter(([, ,code])=>code!==403).map(([m,c])=>[m,c]),
        [["PUT","exclusive"],["PUT","exclusive"],["PUT","exclusive"],["PUT","match"],["DELETE","match"]]);
      await b.sync(del(old));
      assert.deepEqual(b.read(dest),V.green);
      assert.deepEqual(b.read(doc),body(dest));
      assert.ok(!existsSync(b.path(old)));
    },{edge:true});
  }
  await faults();
}
async function faults(){
  for(const [mode,code] of [["interrupt","response"],["half","mismatch"],["transform","mismatch"],
    ["unverified","denied"],["weak","weak"]]){
    await example("6-"+mode,async({a,remote,fault,connect})=>{
      const base=a.state().base;
      a.write(N,V.N甲);
      const v=await a.preview();
      await fault(mode,"PUT",N);
      const result=await a.confirm(v,{error:code});
      assert.equal(result.verified,0);
      const s=a.state(),r=await remote();
      assert.deepEqual(s.base,base);
      assert.equal(s.pending.path,N);
      assert.deepEqual(a.read(N),V.N甲);
      assert.ok(a.backups().some(bytes=>bytes.equals(F[N])));
      const actual=content(r.files)[N];
      if(mode==="interrupt")assert.deepEqual(actual,digest(F[N]));
      else if(mode==="half")assert.deepEqual(actual,digest(V.N甲.subarray(0,Math.floor(V.N甲.length/2))));
      else if(mode==="transform")assert.notEqual(actual.sha256,digest(V.N甲).sha256);
      else assert.deepEqual(actual,digest(V.N甲));
      if(["half","transform","weak"].includes(mode))assert.ok(s.blocked);
      await fault("off","none","");
      const reopened=await connect("A");
      await reopened.preview(s.blocked?"unsafe":"pending");
      await a.confirm(v,{error:"stale"});
      assert.deepEqual(writes(await remote()),writes(r));
      assert.equal(r.events.filter(e=>e[0]==="PUT").length,1);
    },{edge:true,isolated:true});
  }
  await example("6-conditions",async({a,connect,remote,fault})=>{
    a.write(N,V.N甲);
    const v=await a.preview(),before=a.state().base;
    await fault("ignore-probe","none","");
    const report=await a.call({action:"requalify"});
    assert.ok(report.failure&&report.possible_file.startsWith(".omv-dav-"));
    await a.confirm(v,{error:"stale"});
    await a.preview("unsafe");
    await (await connect("A")).preview("unsafe");
    const r=await remote();
    assert.ok(r.events.some(([m,c,s,,,action])=>m==="PUT"&&c==="match"&&s===204&&action==="ignore"));
    assert.ok(r.files[report.possible_file]);
    assert.deepEqual(content(r.files)[N],frozen().files[N]);
    assert.deepEqual(a.state().base,before);
    assert.ok(a.state().blocked);
  },{edge:true,isolated:true});
  // A quarantined binding is never cleared or retried here. Recreate the
  // independently verified checkpoint on a newly qualified clean service
  // and explicitly adopt the saved candidate. Automatic recovery is DAV05.
  await example("6-safe",async({a,b,remote})=>{
    assert.deepEqual(a.read(N),F[N]);
    a.write(N,V.N甲);
    const v=await a.preview();
    await a.confirm(v,{error:"updates",approval:{}});
    assert.deepEqual(writes(await remote()),[]);
    await a.sync();
    await b.sync();
    assert.deepEqual(b.read(N),V.N甲);
    assert.deepEqual(content((await remote()).files)[N],digest(V.N甲));
  });
  await desktop();
}
async function desktop(){
  if(!selected("3-editor")&&!selected("5-index"))return;
  const {runDesktop}=await import("../desktop.mjs");
  const {register,pick}=await import("../m2/stage24.mjs");
  const {stripTypeScriptTypes}=await import("node:module");
  const source=stripTypeScriptTypes(readFileSync("web/sync.ts","utf8")).replace("export function","function");
  process.env.M0_TEST_EXE=resolve("src-tauri/target/release/oh-my-vditor.exe");
  console.log("desktop",hash(readFileSync(process.env.M0_TEST_EXE)));
  for(const id of ["3-editor","5-index"]){
    await example(id,async({a,b,root,local})=>{
      const editor=id==="3-editor",path=editor?K:N;
      const dest="_attachments/移动.png";
      const changed=editor?V.K甲:Buffer.from(V.N甲.toString().replace("图.png","移动.png"));
      if(!editor){b.add(dest,V.blue);b.remove(P);}
      b.write(path,changed);
      await b.sync(editor?{}:del(P));
      const before=await local("A");
      await runDesktop(async page=>{
        let v,late=editor;
        await page.exposeFunction("davFixture",async(op,token,approval)=>{
          if(op==="preview"){
            v=await a.preview();
            return {token:v.token,items:v.items,writable:v.writable};
          }
          if(op==="cancel")return a.call({action:"cancel"});
          assert.equal(token,v.token);
          const fail=late;
          late=false;
          return a.confirm(v,{approval,error:fail?"dirty":null,pause:{at:"submit",path},
            inject:async()=>{
              if(fail)await page.evaluate(()=>{
                const {w,src}=window.testView;
                if(!w.busy)throw Error("download not exclusive");
                const el=src();
                el.value+="输入仍在\n";
                el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));
              });
              return await page.evaluate(()=>window.testView.guard())?"continue":"dirty";
            }});
        });
        await pick(page);
        await page.evaluate("window.makeSession=("+source.trim()+")");
        await page.evaluate(async path=>{
          const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
          const w=stores.get("workspace"),b=stores.get("books");
          const invoke=window.__TAURI__.core.invoke;
          w.options.mode="sv";
          w.options.auto=false;
          const session=window.makeSession(w,b,{
            preview:()=>window.davFixture("preview"),cancel:()=>window.davFixture("cancel"),
            confirm:(token,approval,guard)=>{
              window.testView.guard=guard;
              return window.davFixture("confirm",token,approval);
            },open:(epoch,id)=>invoke("open_node",{epoch,id})
          });
          window.testView={w,b,session,invoke,src:()=>document.querySelector("#editor textarea.vditor-sv")};
          await b.open(b.nodes.find(n=>n.path===path).id);
        },path);
        await page.waitForFunction(p=>window.testView.w.active?.relative===p&&window.testView.w.active.ready,path);
        const preview=()=>page.evaluate(()=>window.testView.session.preview());
        const confirm=()=>page.evaluate(x=>window.testView.session.confirm(x),editor?updates:del(P).approval);
        if(editor){
          assert.deepEqual((await preview()).items,{[K]:"download"});
          await assert.rejects(confirm(),/dirty/);
          assert.ok(await page.evaluate(()=>window.testView.w.active.draft.text.includes("输入仍在")));
          assert.deepEqual(await local("A"),before);
          assert.ok(a.backups().some(b=>b.equals(F[K])));
          const saved=await page.evaluate(async()=>{
            const {w,src}=window.testView,n=w.active;
            const channel=w.channel(n);
            await channel.flush("checkpoint");
            const kept=(await w.catalog()).drafts.some(d=>d.text.includes("输入仍在"));
            src().value=n.saved;
            src().dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));
            await channel.flush("checkpoint");
            window.testView.old=channel;
            return kept;
          });
          assert.ok(saved,"late buffer was not checkpointed");
        }
        await preview();
        await confirm();
        assert.deepEqual(a.read(path),changed);
        if(editor){
          await page.evaluate(()=>window.testView.old.flush("auto"));
          await wait(1200);
          assert.deepEqual(a.read(K),changed);
          assert.equal(await page.evaluate(()=>window.testView.w.active.saved),changed.toString());
        }else{
          await page.waitForFunction(()=>document.querySelector("#editor .vditor-preview img")?.naturalWidth===1);
          const check=await page.evaluate(async()=>{
            const {w,invoke,b}=window.testView;
            const ctx=document.createElement("canvas").getContext("2d");
            ctx.drawImage(document.querySelector("#editor .vditor-preview img"),0,0);
            const hits=await invoke("search_library",{epoch:w.book,query:"甲稿"});
            return {hits:hits.map(h=>w.paths[h.id]),pixel:[...ctx.getImageData(0,0,1,1).data],body:w.active.saved,index:!b.indexError};
          });
          assert.deepEqual(check,{hits:[N],pixel:[0,0,255,255],body:changed.toString(),index:true});
          assert.ok(!existsSync(a.path(P)));
        }
      },{prepare:dir=>register(dir,{a:root("A")}),replacedImage:/^http:\/\/tauri\.localhost\/_attachments\//});
    });
  }
}
