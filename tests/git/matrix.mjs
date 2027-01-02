// Extra variants from the SY matrix. Every case runs on disposable repositories.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {readFileSync,readdirSync,renameSync,chmodSync,truncateSync,utimesSync,unlinkSync,writeFileSync,linkSync,symlinkSync,mkdirSync} from "node:fs";
import {F,N,K,P,T,J,put,variants as V} from "../sync/fixtures.mjs";
import colors from "../m2/colors.json" with {type:"json"};
import {pdf} from "../m2/fixtures.mjs";
import {select} from "../m2/stage24.mjs";
import {resume} from "./session.mjs";

const write=(a,k,bytes)=>writeFileSync(join(a,k),bytes);
const read=(a,k)=>readFileSync(join(a,k));
const drop=(a,k)=>unlinkSync(join(a,k));
const program=(file,args,input)=>execFileSync(file,args,{windowsHide:true,encoding:"utf8",input,timeout:20000});
async function scope({A,B,a,b,apply,want,control,record}){
  const invalid=["/x","C:/a","//server/share","../x","b//x","aux.txt","file.","x:ads","%2E%2E/x"];
  for(const path of invalid)await assert.rejects(A.compare([path]),/path|encoding/);
  const skip=[".omv/trash/1/item.md",".omv-test.tmp","cache/x.md","drafts/d.md","history/k.md","index-v1/entry.md",
    "sync-state/db.md","target/result.md","build/log.md",".ssh/id_rsa","_resources/credentials.txt","_attachments/secret.txt",
    "_resources/key.pem","_resources/笔记.md","node_modules/example/a.md","孤立.png","配置.json"];
  for(const k of skip)put(a,k,"fiction");
  const img="项目 甲/旁图.png",page="项目 甲/相册.md",extra="_attachments/独立.pdf";
  put(a,extra,want[extra]=Buffer.from(pdf()));
  put(a,img,want[img]=F[P]);
  put(a,page,want[page]=Buffer.from("![旁图](旁图.png)\n![](../.git/image.png)\n\`![假](../孤立.png)\`"));
  const plain=await A.compare();
  assert.deepEqual(plain.plan.steps.map(s=>s.path).sort(),[extra,page].sort());
  assert.equal(plain.local_skipped[img],"confirmation");
  assert.ok(plain.unreferenced.includes(extra));
  assert.ok(plain.local_skipped[".git"]);
  await apply(A,await A.compare([img]));
  await apply(B,await B.compare([img]));
  write(a,page,want[page]=Buffer.from("无图"));
  await apply(A);await apply(B);
  assert.deepEqual(read(b,img),F[P]);
  const before=await control("status");
  write(a,T,Buffer.from([0]));
  try{await assert.rejects(A.compare(),/attachment|unsafe|invalid|blocked/);}
  finally{write(a,T,F[T]);}
  assert.deepEqual(await control("status"),before);
  record("scope",{invalid:invalid.length,skipped:skip.length,unreferenced:extra});
}

async function formats({A,B,a,b,apply,want,control,record}){
  const before=await control("status");
  for(const [path,data] of [["_resources/假.png","abc"],["无效.md",Buffer.from([255])]]){
    put(a,path,data);
    try{await assert.rejects(A.compare(),/attachment|encoding|utf8|invalid|format|text|image/);}
    finally{drop(a,path);}
  }
  const sid=program("powershell.exe",["-NoProfile","-Command","[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"]).trim();
  assert.match(sid,/^S-[0-9-]+$/);
  const acl=(...args)=>program("icacls.exe",[join(a,K),...args]);
  acl("/deny","*"+sid+":(RD)");
  try{await assert.rejects(A.compare(),/unreadable|permission/);}finally{acl("/remove:d","*"+sid);}
  const big="_attachments/边界.txt",limit=128*1024*1024;
  put(a,big,Buffer.alloc(limit+1,65));
  await assert.rejects(A.compare(),/oversize|limit/);
  truncateSync(join(a,big),limit);
  want[big]=Buffer.alloc(limit,65);
  assert.deepEqual(await control("status"),before);
  for(const [ext,encoded] of Object.entries(colors)){
    const path="_resources/图片."+ext;
    put(a,path,want[path]=Buffer.from(encoded,"base64"));
  }
  await apply(A);await apply(B);
  assert.ok(read(b,big).equals(want[big]));
  record("formats",{limit,images:Object.keys(colors)});
}

async function boundaries({A,a,root,record,control}){
  const before=await control("status"),outside=join(root,"outside.md");
  for(const phase of ["before","after"]){
    for(const kind of ["root","parent","junction","symlink","hardlink","depth"]){
      const moved=kind==="root"||kind==="parent";
      const path=kind==="root"?a:join(a,kind==="parent"?"项目 甲":"x.md");
      const spare=join(root,phase+"-"+kind);
      const view=phase==="after"?await A.compare():null;
      if(moved){renameSync(path,spare);mkdirSync(path);put(path,"无关.md","不可采用");}
      else if(kind==="junction")symlinkSync(join(root,"B"),path,"junction");
      else if(kind==="symlink")symlinkSync(outside,path,"file");
      else if(kind==="hardlink")linkSync(outside,path);
      else mkdirSync(join(path,...Array(66).fill("x")),{recursive:true});
      try{
        await assert.rejects(view?A.apply(view.ticket):A.compare());
        if(view)await assert.rejects(A.apply(view.ticket),/stale|root|grant|repository/);
        assert.deepEqual(await control("status"),before);
        record(phase+"-"+kind);
      }finally{
        if(kind==="hardlink")unlinkSync(path);
        else renameSync(path,spare+"-rejected");
        if(moved)renameSync(spare,path);
      }
    }
  }
}

async function identity({A,B,a,b,root,want,apply,control,record}){
  const path="新增.md";
  write(b,N,want[N]=V.N甲);put(b,path,want[path]=V.U);
  await apply(B);
  const v=await A.compare();
  renameSync(join(a,N),join(root,"original"));
  put(a,N,F[N]);
  await assert.rejects(A.apply(v.ticket),/stale|changed/);
  assert.deepEqual(read(a,N),F[N]);
  const next=await A.compare();
  put(a,path,V.U乙);
  await assert.rejects(A.apply(next.ticket),/stale|changed/);
  assert.deepEqual(read(a,path),V.U乙);drop(a,path);
  const stale=await A.compare();
  write(b,N,F[N]);await apply(B);
  write(b,N,V.N甲);await apply(B);
  await assert.rejects(A.apply(stale.ticket),/stale|changed/);
  await apply(A);
  const old=await A.compare();
  await control("save");await control("switch");
  try{await assert.rejects(A.apply(old.ticket));}finally{await control("restore");}
  record("identity-occupied-reverted");
}

async function corrupt({A,B,a,b,apply,want,profile,control,record}){
  const files=readdirSync(profile).filter(k=>/^dav-v1-.*\.json$/.test(k));
  assert.equal(files.length,1);
  const key=files[0],original=read(profile,key),cfg=JSON.parse(original);
  const before=await control("status");
  for(const content of [original.subarray(0,10),JSON.stringify({...cfg,git:{...cfg.git,schema:999}})]){
    write(profile,key,content);
    try{await assert.rejects(A.compare());}finally{write(profile,key,original);}
    assert.deepEqual(await control("status"),before);
  }
  const seen=readdirSync(profile).find(k=>/^git-seen-.*\.json$/.test(k));
  assert.ok(seen);
  chmodSync(join(profile,seen),0o444);
  try{await assert.rejects(A.compare(),/local/);}
  finally{chmodSync(join(profile,seen),0o644);}
  assert.deepEqual(await control("status"),before);
  drop(b,K);
  const deletion=await B.review((await B.compare()).ticket,{decisions:{[K]:"delete"}});
  await control("lost");
  await assert.rejects(B.apply(deletion.ticket),/pending/);
  const accepted=await control("status");
  await B.recover((await B.status()).recovery.batch);
  assert.deepEqual(await control("status"),accepted);
  record("lost-delete");
  assert.ok(cfg.git.checkpoint);
  // Preserve the new identity of the born branch, independently of its baseline.
  cfg.git.published=cfg.git.checkpoint.fingerprint;
  cfg.git.checkpoint=null;
  write(profile,key,JSON.stringify(cfg));
  const view=await A.compare();
  assert.equal(view.plan.steps.find(s=>s.path===K)?.action,"upload");
  assert.ok(!view.plan.steps.some(s=>s.action.startsWith("delete")));
  await apply(A,view);await apply(B);
  assert.deepEqual(read(a,K),want[K]);
  record("missing-checkpoint-upload");
}

async function rebind({A,p,pid,a,secret,control,record,apply}){
  const ui=p.locator("#gitSettings");
  const click=name=>ui.getByRole("button",{name,exact:true}).click();
  for(const mode of ["empty","original"]){
    const prior=A.revision;
    await p.locator("#sync").click();
    await ui.getByText("更改绑定",{exact:true}).waitFor();
    await control(mode);
    await click("更改绑定");
    await ui.locator("input").nth(1).fill("demo");
    await click("测试连接");
    program("pwsh.exe",["-NoProfile","-NonInteractive","-File","tests/webdav/prompt.ps1","-ProcessId",String(pid),"-Git"],secret+"\n");
    const save=ui.getByRole("button",{name:"确认保存绑定",exact:true});
    await save.waitFor();
    if(await save.isDisabled())await ui.locator("input[type=checkbox]").check();
    await save.click();
    await ui.getByText("更改绑定",{exact:true}).waitFor();
    await p.keyboard.press("Escape");
    Object.assign(A,await resume(p,a));
    const state=await A.status();
    assert.notEqual(state.revision,prior);
    assert.ok(!state.pending&&!state.last);
    const view=await A.compare();
    if(mode==="empty"){
      // Local history predates this binding. Never publish it to the new endpoint.
      assert.ok(!view.writable&&!view.ticket&&!view.plan);
      assert.equal(view.blocked,"unpushed");
      assert.ok(view.unpushed.length);
      await A.cancel();
    }else{
      assert.equal(view.plan.steps.length,5);
      assert.ok(view.plan.steps.every(s=>s.action==="align"));
      await apply(A,view);
    }
    record(mode+"-binding");
  }
}

async function dependencies({A,B,a,b,root,apply,want,control,record}){
  const photo="_attachments/新.png",note="项目 甲/新名.md";
  const old=(await A.status()).last;
  put(b,photo,want[photo]=V.blue);
  put(b,note,want[note]=Buffer.from(F[N].toString().replace("图.png","新.png")));
  write(b,J,want[J]=Buffer.from(F[J].toString().replace("会议.md","新名.md")));
  drop(b,N);drop(b,P);delete want[N];delete want[P];
  const plan=async api=>api.review((await api.compare()).ticket,{decisions:{[N]:"delete",[P]:"delete"}});
  await apply(B,await plan(B));
  const head=await control("status");
  await control("partial");
  await assert.rejects(A.compare());
  for(const site of ["asset","note","delete","truncate","flush"]){
    const view=await plan(A);
    put(root,"fault","fail-"+site);
    try{await assert.rejects(A.apply(view.ticket),site==="truncate"?/stage/:/fixture/);}
    finally{drop(root,"fault");}
    assert.equal((await A.status()).last,old);
    for(const k of [N,P,J])assert.deepEqual(read(a,k),F[k]);
    for(const k of [photo,note])assert.throws(()=>read(a,k),{code:"ENOENT"});
    assert.deepEqual(await control("status"),head);
    record("atomic-"+site);
  }
  await apply(A,await plan(A));
  assert.deepEqual(read(a,note),want[note]);
  assert.deepEqual(read(a,J),want[J]);
  assert.deepEqual(read(a,photo),V.blue);
}
async function clocks({A,B,a,b,apply,want,record}){
  for(const [i,src,dst,one,two] of [[1,a,b,A,B],[2,b,a,B,A]]){
    const path="双方新增"+i+".md";
    put(src,path,want[path]=V.U);put(dst,path,V.U乙);
    utimesSync(join(src,path),1,1);utimesSync(join(dst,path),1,2000000000);
    await apply(one);
    const view=await two.compare();
    assert.deepEqual(view.plan.steps.map(s=>[s.path,s.action]),[[path,"conflict"]]);
    assert.deepEqual(read(dst,path),V.U乙);
    await apply(two,await two.review(view.ticket,{decisions:{[path]:"remote"}}));
    record("clocks-"+i);
  }
}
async function ui({A,B,p,a,b,apply,want,control,record,secret}){
  await p.evaluate(()=>{
    const core=window.__TAURI__.core;
    window.__TAURI__.core={...core,invoke:(cmd,args,...rest)=>{
      if(cmd==="save_copy"){window.diagnostic=args.text;return Promise.resolve(null);}
      return core.invoke(cmd,args,...rest);
    }};
  });
  write(b,N,V.N乙);await apply(B);
  write(a,N,V.N甲);
  const before=await control("status");
  const box=p.locator("#gitPreview"),button=name=>box.getByRole("button",{name,exact:true});
  for(const menu of [false,true]){
    if(menu){
      await p.locator("#menus button").first().click();
      await p.locator("#popup").getByText("同步",{exact:true}).click();
    }else await p.locator("#sync").click();
    await button("只读预览").click();
    await button("查看差异").click();
    const compare=p.locator("#gitCompare");
    await compare.getByText("手动合并",{exact:true}).click();
    const field=compare.getByLabel("合并稿",{exact:true});
    await field.fill("未保存的临时合并稿");
    await p.locator("#syncPrefs").getByText("导出脱敏诊断",{exact:true}).evaluate(n=>n.click());
    const log=await p.evaluate(()=>window.diagnostic);
    assert.ok(log?.includes("同步诊断")&&![secret,a,N,"会议","未保存","127.0.0.1","demo","原稿"].some(t=>log.includes(t)));
    await field.focus();
    await field.dispatchEvent("compositionstart");
    await p.keyboard.press("Escape");
    assert.ok(await field.isVisible());
    await field.dispatchEvent("compositionend");
    await p.waitForTimeout(200);
    await p.keyboard.press("Escape");
    await compare.getByText("继续编辑",{exact:true}).click();
    assert.equal(await field.inputValue(),"未保存的临时合并稿");
    assert.ok(await field.evaluate(el=>el===document.activeElement));
    await p.keyboard.press("Escape");
    await compare.getByText("放弃合并稿",{exact:true}).click();
    await compare.waitFor({state:"hidden"});
    await p.keyboard.press("Escape");
    await box.waitFor({state:"hidden"});
    assert.deepEqual(await control("status"),before);
    record(menu?"menu":"sidebar");
  }
  const plan=await A.compare();
  const merged=await A.review(plan.ticket,{decisions:{[N]:{merge:V.N合.toString().replaceAll("\r","")}}});
  want[N]=V.N合;
  await apply(A,merged);await apply(B);
}
async function rescan({A,B,a,b,p,profile,apply,control,record,want}){
  const extra="新增/周报.md";
  await p.evaluate(()=>{
    const stores=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s;
    window.fixture={w:stores.get("workspace"),books:stores.get("books")};
    fixture.w.options.mode="sv";
  });
  await select(p,N);
  await p.waitForFunction(()=>fixture.books.indexStatus.includes("已索引")&&fixture.w.active.ready);
  const init=await p.evaluate(()=>fixture.w.active.handle);
  write(b,N,want[N]=V.N甲);write(b,P,want[P]=V.blue);
  put(b,extra,want[extra]=Buffer.from("[会议引用](../项目%20甲/会议.md#会议)\n"));
  await apply(B);
  await p.locator("#sync").click();
  const box=p.locator("#gitPreview"),button=name=>box.getByRole("button",{name,exact:true});
  await button("只读预览").click();
  await button("同步这些变更").click({timeout:60000});
  const cache=join(profile,"workspace-a/index-v1/snapshot");
  chmodSync(cache,0o444);
  try{
    await button("确认同步").click();
    await p.waitForFunction(()=>fixture.books.indexError,null,{timeout:60000});
  }finally{chmodSync(cache,0o644);}
  if(!await box.isVisible())await p.locator("#sync").click();
  await button("仅重试扫描").waitFor();
  const before=await control("status");
  await control("metrics");
  await button("仅重试扫描").click();
  await p.waitForFunction(()=>!fixture.books.indexError&&fixture.books.indexStatus.includes("已索引")&&!fixture.w.busy);
  if(await box.isVisible())await p.keyboard.press("Escape");
  await p.waitForFunction(()=>document.querySelector("#editor .vditor-preview img")?.naturalWidth===1);
  const result=await p.evaluate(async()=>{
    const {w}=fixture,epoch=w.book,n=w.active;
    const invoke=window.__TAURI__.core.invoke;
    const panel=await invoke("reference",{epoch,requestData:{action:"panel",id:n.node}});
    const hits=await invoke("search_library",{epoch,query:"甲稿"});
    const ctx=document.createElement("canvas").getContext("2d");
    ctx.drawImage(document.querySelector("#editor .vditor-preview img"),0,0);
    return {handle:n.handle,saved:n.saved,hits:hits.map(h=>w.paths[h.id]),links:panel.incoming.map(row=>w.paths[row.source]).sort(),
      color:[...ctx.getImageData(0,0,1,1).data]};
  });
  assert.deepEqual(result.hits,[N]);assert.deepEqual(result.links,[J,extra].sort());
  assert.deepEqual(result.color,[0,0,255,255]);assert.equal(result.saved,V.N甲.toString());
  assert.notEqual(result.handle,init);
  assert.deepEqual(await control("status"),before);
  assert.deepEqual(await control("metrics"),[]);
  Object.assign(A,await resume(p,a));
  record("rescan-only");
}
export const checks={rescan,scope,formats,boundaries,identity,corrupt,rebind,ui,dependencies,clocks};
