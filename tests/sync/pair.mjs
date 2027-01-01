import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {linkSync,mkdirSync,renameSync,symlinkSync,writeFileSync,readFileSync,appendFileSync,unlinkSync,truncateSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {compile,openCase,settle} from "./harness.mjs";
import {expected,frozen,content,inventory,put,F,P,T,K,hash} from "./fixtures.mjs";
import colors from "../m2/colors.json" with {type:"json"};
import {pdf} from "../m2/fixtures.mjs";
import {normal} from "./windows.mjs";

assert.equal(process.platform,"win32");
const {performance:perfDigest,...base}=frozen();
assert.match(perfDigest,/^[a-f0-9]{64}$/);
assert.deepEqual(expected(),base);
const build=compile();
const run=(id,test)=>openCase(build,id,test);
const actions=direction=>Object.fromEntries(Object.keys(F).map(p=>[p,direction]));
const checkF=s=>{for(const side of ["A","B","R"])assert.deepEqual(content(s[side]),frozen().files);};
const untouched=res=>{for(const k of ["creates","attempts","reads","replacements","removals"])assert.equal(res.counts[k],0);};

await normal(build.regular);
await run("SY01.1",async ctx=>{
  const {lab,start,connect,dir}=ctx;
  await start({root:dir("R")},"unauthorized");
  const ticket=await lab.grant();
  await start({...ticket,path:dir("R2")},"unauthorized");
  await start({...ticket,ticket:randomUUID()},"grant");
  await start({...ticket,endpoint:"R2",remote:(await lab.grant("A","R2")).remote},"grant");
  const a=await start(ticket);
  await start(ticket,"replay");
  const forged=await a.preview({root:dir("R2")},"request");
  assert.equal(forged.counts.lists,0);
  const view=await a.preview();
  assert.deepEqual(view.ok.items,actions("upload"));
  const other=await connect("A","R2");
  assert.deepEqual((await other.preview()).ok.items,actions("upload"));
  await other.close();
  await a.close();
  checkF(await settle(ctx));
});

await run("SY01.2",async ctx=>{
  let a=await ctx.connect();
  const start=await ctx.snapshot("before");
  const first=await a.preview();
  assert.deepEqual(content(first.ok.local.files),frozen().files);
  assert.deepEqual(first.ok.items,actions("upload"));
  assert.equal(Object.values(first.ok.local.files).filter(f=>f.kind==="note").length,3);
  assert.equal(Object.values(first.ok.local.files).filter(f=>f.kind==="attachment").length,2);
  const again=await a.preview({reverse:true});
  assert.deepEqual(again.ok.items,first.ok.items);
  assert.deepEqual(again.ok.local,first.ok.local);
  untouched(await a.call({action:"cancel"}));
  assert.deepEqual(await ctx.snapshot("cancelled"),start);
  await a.fill(first,"stale");
  await a.close();
  a=await ctx.connect();
  const view=await a.preview();
  assert.deepEqual(view.ok.items,first.ok.items);
  const interrupted=await a.fill(view,"before-commit","before_commit");
  assert.equal(interrupted.counts.attempts,1);
  assert.equal(interrupted.counts.creates,0);
  assert.deepEqual(await inventory(ctx.dir("R")),{});
  const uploaded=await a.fill(await a.preview());
  assert.deepEqual(content(await inventory(ctx.dir("R"))),frozen().files);
  assert.equal(uploaded.counts.creates,5);
  const b=await ctx.connect("B");
  const download=await b.preview();
  assert.deepEqual(download.ok.items,actions("download"));
  const reverse=await b.preview({reverse:true});
  assert.deepEqual(reverse.ok.remote,download.ok.remote);
  assert.deepEqual(reverse.ok.items,download.ok.items);
  assert.equal(reverse.counts.pages,6);
  for(const [fault,err] of [["disconnect","offline"],["denied","denied"],["truncate","incomplete"],["duplicate","duplicate"]]){
    untouched(await b.preview({fault},err));
  }
  assert.deepEqual(await inventory(ctx.dir("B")),{});
  checkF(await settle(ctx,a,b));
});

await run("SY01.3",async ctx=>{
  const {dir,connect,snapshot}=ctx;
  const ignored=[".git/config",".omv/trash/1/item.md",".omv-test.tmp","cache/x.md","drafts/d.md",
    "history/k.md","index-v1/entry.md","sync-state/db.md","target/result.md","build/log.md",".ssh/id_rsa",
    "_resources/credentials.txt","_attachments/secret.txt","_resources/key.pem","_resources/笔记.md",
    "node_modules/example/a.md","孤立.png","配置.json"];
  for(const path of ignored)put(dir("A"),path,"fiction");
  const extra="_attachments/独立.pdf", img="项目 甲/旁图.png", link="项目 甲/相册.md";
  put(dir("A"),extra,pdf());
  put(dir("A"),img,F[P]);
  put(dir("A"),link,"![旁图](旁图.png)\n![](../.git/image.png)\n`![假](../孤立.png)`");
  const a=await connect();
  const first=await a.preview();
  for(const path of ignored)assert.ok(first.ok.local.skipped[path]||first.ok.local.skipped[path.split("/")[0]],path);
  assert.deepEqual(first.ok.local.unreferenced,[extra]);
  assert.equal(first.ok.local.skipped[img],"confirmation");
  assert.deepEqual(first.ok.items,{...actions("upload"),[extra]:"upload",[link]:"upload"});
  const confirmed=await a.preview({approve:[img,"孤立.png"]});
  assert.deepEqual(confirmed.ok.items,{...first.ok.items,[img]:"upload"});
  const b=await connect("B");
  const both=await settle(ctx,a,b,{approve:[img]});
  for(const side of ["B","R"]){
    assert.deepEqual(Object.keys(both[side]).sort(),Object.keys(confirmed.ok.items).sort());
    assert.deepEqual(content(both[side]),content(confirmed.ok.local.files));
  }

  // Prior consent must survive a clean restart even after all links disappear.
  writeFileSync(dir("A/"+link),"无图");
  const session=await connect();
  const changed=await session.preview();
  assert.ok(changed.ok.local.files[img]);
  assert.deepEqual(changed.ok.items,{[link]:"upload"});
  await session.fill(changed,"confirm-update");
  renameSync(dir("A/"+T),dir("held-T"));
  const missing=await session.preview();
  assert.equal(missing.ok.items[T],"delete_remote");
  await session.fill(missing,"referenced",undefined,{updates:true,confirm_deletes:[T]});
  renameSync(dir("held-T"),dir("A/"+T));
  writeFileSync(dir("A/"+T),Buffer.alloc(1025,65));
  appendFileSync(dir("A/"+T),Buffer.from([0,1,2]));
  const before=await snapshot("invalid-tracked");
  await session.preview({},"attachment");
  assert.deepEqual(await snapshot("blocked"),before);
  writeFileSync(dir("A/"+T),F[T]);
  writeFileSync(dir("A/"+link),readFileSync(dir("R/"+link)));
  await settle(ctx,session,undefined,{approve:[img]});
});

await run("SY01.4",async ctx=>{
  const a=await ctx.connect();
  for(const path of ["/x.md","C:/x.md",String.raw`\\server\share\x.md`,"../x","a//x.md","COM1.md",
      "a:ads","a./b","x /y","%2e%2e/x","x%2Fy","%252e%252e/x","a\\x.md",".git/config"]){
    const reasons=["encoding","path"];
    untouched(await a.call({action:"check_names",paths:[path]},reasons));
    untouched(await a.preview({approve:[path]},reasons));
  }
  for(const paths of [["a/X.md","A/x.md"],["é.md","e\u0301.md"],["a.md","a.md/x.md"]]){
    untouched(await a.call({action:"check_names",paths},"collision"));
  }
  for(const [i,path] of ["索引.MARKDOWN","项目 甲/会议.md/同名.md"].entries()){
    put(ctx.dir("R"),path,"冲突");
    const before=await ctx.snapshot("collision");
    untouched(await a.preview({},"collision"));
    assert.deepEqual(await ctx.snapshot("blocked"),before);
    const item=path.split("/")[0];
    renameSync(ctx.dir("R/"+item),ctx.dir("held"+i));
  }
  checkF(await settle(ctx,a));
});


for(const phase of ["before","after"]){
  for(const kind of ["root","parent","junction","symlink","hardlink","depth"]){
    await run("SY01.5-"+phase+"-"+kind,async ctx=>{
      const {dir,connect,snapshot}=ctx;
      const a=await connect();
      const view=phase==="after"?await a.preview():null;
      const swapped=kind==="root"?"A":kind==="parent"?"A/项目 甲":"A/x.md";
      const target=dir(swapped),sentinel=dir("outside/哨兵.md");
      const moved=["root","parent"].includes(kind);
      if(moved){
        renameSync(target,dir("safe"));
        mkdirSync(target);
        put(target,"无关.md","不可采用");
      }else if(kind==="junction")symlinkSync(dir("outside"),target,"junction");
      else if(kind==="symlink")symlinkSync(sentinel,target,"file");
      else if(kind==="hardlink")linkSync(sentinel,target);
      else mkdirSync(join(target,...Array(64).fill("x")),{recursive:true});
      const code={root:"root",parent:"parent",junction:"reparse",symlink:"reparse",hardlink:"unreadable",depth:"depth"}[kind];
      const before=await snapshot("fault");
      untouched(view?await a.fill(view,code):await a.preview({},code));
      assert.deepEqual(await snapshot("rejected"),before);
      renameSync(target,dir("quarantine"));
      if(moved)renameSync(dir("safe"),target);
      // A hard link is still a second link if merely renamed.
      if(kind==="hardlink")unlinkSync(dir("quarantine"));
      if(view)await a.fill(view,["stale","revoked"]);
      await a.preview({},"revoked");
      await a.close();
      checkF(await settle(ctx));
    });
  }
}

await run("SY01.6",async ctx=>{
  const {dir,connect,snapshot}=ctx;
  const a=await connect();
  const set={...frozen().files};
  for(const [ext,b64] of Object.entries(colors)){
    const path="_resources/图片."+ext;
    const bytes=Buffer.from(b64,"base64");
    put(dir("A"),path,bytes);
    set[path]={bytes:bytes.length,sha256:hash(bytes)};
  }
  const limit=128*1024*1024, large="_attachments/边界.txt",path=dir("A/"+large);
  const bytes=Buffer.alloc(limit,65);
  put(dir("A"),large,bytes);
  set[large]={bytes:bytes.length,sha256:hash(bytes)};
  appendFileSync(path,"x");
  untouched(await a.preview({},"oversize"));
  truncateSync(path,limit);
  for(const [name,value,code] of [["_resources/伪装.png","plain text","image"],["_resources/签名.png",F[P].subarray(0,8),"image"],["坏.md",Buffer.from([255,192]),"utf8"]]){
    put(dir("A"),name,value);
    untouched(await a.preview({},code));
    renameSync(dir("A/"+name),dir("bad-"+randomUUID()));
  }
  const aclFile=dir("A/"+K);
  const sid=execFileSync("powershell.exe",["-NoProfile","-Command","[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"],{encoding:"utf8",windowsHide:true}).trim();
  assert.match(sid,/^S-[0-9-]+$/);
  const acl=(...args)=>execFileSync("icacls.exe",[aclFile,...args],{windowsHide:true});
  const before=await snapshot("before-denial");
  acl("/deny","*"+sid+":(RD)");
  try{untouched(await a.preview({},"unreadable"));}
  finally{acl("/remove:d","*"+sid);}
  assert.deepEqual(await snapshot("after-denial"),before);
  await a.close();
  const result=await settle(ctx);
  for(const side of ["A","B","R"])assert.deepEqual(content(result[side]),set);
});
console.log("SY01.1–SY01.6 OK",frozen().digest);
