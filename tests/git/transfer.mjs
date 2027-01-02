// GT04: real receive-pack on a new, protected loopback bare repository only.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {join} from "node:path";
import {mkdir,writeFile,readFile,rename} from "node:fs/promises";
import {compile} from "../sync/harness.mjs";
import {F,N,T,J,variants,hash,put} from "../sync/fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {invoke,register,select,pick} from "../m2/stage24.mjs";
import {connect,getEpoch} from "./session.mjs";

const {worker}=compile();
const selected=process.env.OMV_GT04?.split(",")??["race","journey","unrelated"];
assert.ok(selected.every(s=>["race","journey","unrelated"].includes(s)));
for(const group of selected)await run(group);
async function run(group){
  const server=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py","transfer"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
  const done=once(server,"exit"),stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
  const control=async cmd=>{
    server.stdin.write(cmd+"\n");
    const row=await stream.next();
    if(row.done)throw Error("Git fixture exited at "+cmd.slice(0,10));
    return JSON.parse(row.value);
  };
  const encoded=Object.fromEntries(Object.entries(F).map(([p,v])=>[p,v.toString("base64")]));
  const {root,url,ca,secret}=await control(JSON.stringify({seed:encoded,format:group==="unrelated"?"sha256":"sha1"}));
  const a=join(root,"A"),b=join(root,"B"),prepare=dir=>register(dir,{a,b});
  const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
  Object.assign(process.env,{OMV_TEST_DAV_CA:ca,OMV_GT04_HOME:root,OMV_GT04_URL:url,M0_TEST_EXE:worker});
  const want={...F};
  const audit=async(side,head,count)=>{
    const result=await control(side);
    assert.equal(result.head,head);
    assert.equal(result.history.length,count);
    assert.equal(result.message,"Fixture <fixture@example.invalid>|Fixture <fixture@example.invalid>|Sync notes with Oh-My-Vditor");
    assert.deepEqual(result.files,Object.fromEntries(Object.entries(want).map(([p,v])=>[p,hash(v)])));
    return result;
  };
  try{
    await runDesktop(async(p,ctx,pid)=>{
      const revisions=new Map();
      async function open(dir){
        const api=await connect(p,pid,dir,secret);
        revisions.set(dir,api.revision);
        return api;
      }
      const apply=async(api,n,initial=false)=>{
        const v=await api.compare();
        assert.ok(v.writable,JSON.stringify([v.blocked,v.plan?.steps.map(s=>s.action)]));
        assert.equal(v.plan.steps.length,n);
        const result=await api.apply(v.ticket,initial);
        assert.ok(result.outcome?.success);
        return result.outcome;
      };
      try{
        let api=await open(a);
        if(group==="unrelated"){
          put(a,"unrelated.bin",Buffer.from("before"));
          const v=await api.compare();
          await writeFile(join(a,"unrelated.bin"),"after");
          const {outcome}=await api.apply(v.ticket,true);
          assert.equal(outcome.head.length,64);
          const remote=await audit("R",outcome.head,1);
          assert.deepEqual(await audit("A",outcome.head,1),remote);
          assert.equal(await readFile(join(a,"unrelated.bin"),"utf8"),"after");
          console.log("PASS GT04.5 unrelated change, SHA-256",outcome.head);
          return;
        }
        if(group==="race"){
          const first=await api.compare();
          const third=await control("race");
          await assert.rejects(api.apply(first.ticket,true),/stale|changed/);
          assert.deepEqual(await control("status"),third);
          assert.equal(third.pushes.length,0);
          console.log("PASS GT04.1 creation race",third.head);
          return;
        }
        const initial=await api.compare();
        await assert.rejects(api.apply(initial.ticket),/initial/);
        const first=await apply(api,5,true);
        assert.equal(first.pushed,true);
        const h0=first.head;
        const r0=await audit("R",h0,1);
        assert.equal(r0.history[0],h0);
        assert.deepEqual(await audit("A",h0,1),r0);
        console.log("PASS root",h0,r0.tree);
        api=await open(b);
        const incoming=await apply(api,5);
        assert.equal(incoming.pushed,false);
        assert.deepEqual(await audit("B",h0,1),r0);
        console.log("PASS GT04.1 B received F");
        api=await open(a);
        want[N]=variants.N甲;
        want[T]=Buffer.from("普通附件二\r\n");
        for(const name of [N,T])await writeFile(join(a,name),want[name]);
        put(a,"unrelated.bin",Buffer.from("outside scope"));
        put(a,"photo.png",variants.blue);
        put(a,"credentials.md",Buffer.from("excluded"));
        const update=await apply(api,2);
        const r1=await audit("R",update.head,2);
        assert.deepEqual(await audit("A",update.head,2),r1);
        assert.equal(r1.history[0],update.head+" "+h0);
        assert.deepEqual(Object.keys(r1.files).filter(k=>r0.files[k]!==r1.files[k]).sort(),[N,T].sort());
        console.log("PASS GT04.2 exact two paths",update.head);
        const extra={"新增/空.md":Buffer.alloc(0),"新增/深层/中文.md":Buffer.from("\ufeff标题\r\n下一行\n无尾换行"),
          "_attachments/测试.pdf":Buffer.from("%PDF-1.4\n% fixture\n%%EOF\n"),"_resources/蓝.png":variants.blue};
        for(const [name,data] of Object.entries(extra)){put(a,name,data);want[name]=data;}
        const second=await apply(api,4);
        const h2=second.head,r2=await audit("R",h2,3);
        assert.equal(r2.history[0],h2+" "+update.head);
        assert.deepEqual(await audit("A",h2,3),r2);
        console.log("PASS GT04.4 upload",h2);
        api=await open(b);
        await receive(p,b,api,h2);
        assert.deepEqual(await audit("B",h2,3),r2);
        console.log("PASS GT04.3 fast-forward and GT04.4 bytes");
        for(const dir of [a,b]){
          api=await open(dir);
          for(let i=0;i<2;i++){
            const empty=await apply(api,0);
            assert.equal(empty.pushed,false);
            assert.equal(empty.head,h2);
          }
          assert.deepEqual(await audit(dir===a?"A":"B",h2,3),r2);
        }
        assert.deepEqual(await audit("R",h2,3),r2);
        assert.equal((await control("status")).pushes.length,3);
        console.log("PASS GT04.6 empty x4 and unrelated refs");
        api=await open(a);
        await stale(api,a,control);
        assert.deepEqual(await audit("R",h2,3),r2);
        console.log("PASS GT04.5 mutations");
      }finally{
        for(const [dir,revision] of revisions){
          await p.keyboard.press("Escape").catch(()=>{});
          await pick(p,dir);
          const epoch=await getEpoch(p);
          const git=command=>invoke(p)("git_settings",{epoch,command});
          const status=await git({action:"status"});
          if(status.pending)await git({action:"recheck",request:randomUUID(),revision});
          await git({action:"disconnect",revision});
        }
      }
    },{prepare,args});
  }finally{
    const result=await control("finish");
    server.stdin.end();
    assert.equal((await done)[0],0);
    console.log("GT04",group,result.pushes.length,"accepted");
  }
}
async function stale(api,a,control){
  await control("save");
  for(const kind of ["replace","stage","switch","occupy"]){
    const old=await api.compare();
    if(kind==="replace"){
      await rename(join(a,J),join(a,"temp.bin"));put(a,J,F[J]);
    }else if(kind==="occupy")put(a,"occupied.md",Buffer.from("third"));
    else await control(kind);
    const index=await readFile(join(a,".git/index"));
    await assert.rejects(api.apply(old.ticket),/stale|changed/);
    assert.deepEqual(index,await readFile(join(a,".git/index")));
    if(kind==="switch"||kind==="stage")await control("restore");
  }
  const next=await api.compare();
  assert.deepEqual(next.plan.steps.map(s=>s.path),["occupied.md"]);
  assert.equal(await readFile(join(a,"occupied.md"),"utf8"),"third");
}
async function receive(p,b,api,head){
  await select(p,N);
  const before=await api.compare();
  assert.equal(before.remote,head);
  assert.equal(before.plan.steps.length,6);
  assert.ok(before.plan.steps.every(s=>s.action==="download"));
  await mkdir(join(b,"新增"),{recursive:true});
  await writeFile(join(b,"新增/空.md"),"third");
  await assert.rejects(api.apply(before.ticket),/stale/);
  assert.equal(await readFile(join(b,"新增/空.md"),"utf8"),"third");
  await rename(join(b,"新增/空.md"),join(b,"third.bin"));
  await p.evaluate(()=>{
    const store=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("books");
    const orig=store.run;
    store.run=async function(action,...args){
      if(action==="refresh"){store.run=orig;return false;}
      return orig(action,...args);
    };
  });
  await p.locator("#sync").click();
  const box=p.locator("#gitPreview");
  await box.getByText("只读预览",{exact:true}).click();
  await box.getByText("同步这些变更",{exact:true}).click({timeout:30000});
  await box.getByText("确认同步",{exact:true}).click();
  await box.getByText("仅重试扫描",{exact:true}).click({timeout:60000});
  await p.waitForFunction(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").active?.saved.includes("甲稿"),null,{timeout:30000});
  await p.keyboard.press("Escape");
}
