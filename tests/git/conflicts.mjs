// GT05. Only new, disposable A/B worktrees and a protected loopback R.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {join} from "node:path";
import {readFile,writeFile,unlink} from "node:fs/promises";
import {compile} from "../sync/harness.mjs";
import {F,N,K,P,T,J,variants as v,hash,put} from "../sync/fixtures.mjs";
import {runDesktop} from "../desktop.mjs";
import {register,select} from "../m2/stage24.mjs";
import {connect} from "./session.mjs";

const groups=["order","text","assets","delete","history","race","unsafe","draft","combined"];
const selected=process.env.OMV_GT05?.split(",")??groups;
assert.ok(selected.every(s=>groups.includes(s)));
const {worker}=compile();
const copy=(p,bytes)=>p.replace(/(\.[^.]+)$/," (冲突-远端-"+hash(bytes).slice(0,8)+")$1");
const save=(dir,path,bytes)=>writeFile(join(dir,path),bytes);
const del=(dir,path)=>unlink(join(dir,path));
async function apply(api,view,initial=false){
  const plan=view??await api.compare();
  assert.ok(plan.writable,JSON.stringify([plan.blocked,plan.review.pending]));
  const result=(await api.apply(plan.ticket,initial)).outcome;
  assert.ok(result.success);
  return result;
}
async function clean(api){
  const state=await api.compare();
  assert.equal(state.blocked,null);
  assert.deepEqual(state.plan.steps,[]);
  assert.equal(state.local,state.remote);
  await api.cancel();
}
for(const group of selected){try{await run(group);}catch(e){console.error("FAILED",group,e);process.exitCode=1;}}
async function run(group){
  console.log("start",group);
  const server=spawn("python",["-X","utf8","-B","-u","tests/git/binding.py","transfer"],{stdio:["pipe","pipe","inherit"],windowsHide:true});
  const done=once(server,"exit"),stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
  const control=async cmd=>{
    server.stdin.write(cmd+"\n");
    const row=await stream.next();
    if(row.done)throw Error("fixture exited");
    return JSON.parse(row.value);
  };
  const seed=Object.fromEntries(Object.entries(F).map(([p,b])=>[p,b.toString("base64")]));
  const {root,url,ca,secret}=await control(JSON.stringify({seed,format:"sha1"}));
  const a=join(root,"A"),b=join(root,"B"),prepare=dir=>register(dir,{a,b});
  const args=["--ignored","--exact","library::dav::tests::dav02_desktop_worker","--nocapture"];
  Object.assign(process.env,{OMV_TEST_DAV_CA:ca,OMV_GT04_HOME:root,OMV_GT04_URL:url,M0_TEST_EXE:worker});
  const want={...F};
  async function audit(){
    const result=await control("R");
    assert.deepEqual(result.files,Object.fromEntries(Object.entries(want).map(([p,b])=>[p,hash(b)])));
    for(const name of ["A","B"])assert.deepEqual(await control(name),result);
    console.log("verified",group,result.history[0],result.tree);
    return result;
  }
  const restart=group==="text";
  let finished=false;
  try{
    await runDesktop(async(p,ctx,pid)=>{
      const A=await connect(p,pid,a,secret);
      let passed=false;
      try{
        await apply(A,null,true);
        await runDesktop(async(q,context,id)=>{
          const B=await connect(q,id,b,secret);
          try{
            await apply(B);
            await exercise({a,b,A,B,p,control,want,audit,group});
            if(group!=="unsafe"){
              const status=await control("status");
              for(let i=0;i<2;i++){
                await Promise.all([A,B].map(async api=>{
                  const v=await api.compare();
                  assert.deepEqual(v.plan.steps,[]);
                  const r=await apply(api,v);
                  assert.equal(r.pushed,false);
                  assert.equal(r.head,status.head);
                  assert.deepEqual([r.downloads,r.removed],[{},[]]);
                }));
              }
              assert.deepEqual(await control("status"),status);
              await audit();
              console.log("verified stable x4",group);
            }
          }finally{await B.disconnect();}
        },{prepare,args});
        passed=true;
      }finally{if(!passed||!restart)await A.disconnect();}
    },{prepare,args,afterRestart:restart?async(p,ctx,pid)=>{
      const A=await connect(p,pid,a,secret);
      try{await clean(A);await audit();}finally{await A.disconnect();}
    }:undefined});
  }finally{
    try{
      const result=await control("finish").catch(e=>{
        // Do not mask the application error if the fixture also failed.
        console.error("fixture",group,e.message);process.exitCode=1;
        return null;
      });
      if(result){
        console.log(group,"accepted",result.pushes.length,"rejected",result.rejections);
        finished=true;
      }
    }finally{
      server.stdin.end();
      if((await done)[0]!==0)finished=false;
    }
  }
  assert.ok(finished,"fixture did not finish");
  console.log("PASS",group);
}

async function exercise({a,b,A,B,p,control,want,audit,group}){
  if(group==="order"){
    for(const [i,first,last] of [[1,A,B],[2,B,A]]){
      await save(a,N,want[N]=i===1?v.N甲:v.N乙);
      await save(b,K,want[K]=i===1?v.K甲:F[K]);
      const [left,right]=await Promise.all([first.compare(),last.compare()]);
      const pushed=await apply(first,left);
      const before=await control("status");
      await assert.rejects(last.apply(right.ticket),/stale|changed/);
      assert.deepEqual(await control("status"),before);
      const second=await apply(last);
      await apply(first);
      const r=await audit();
      assert.equal(r.history[0],second.head+" "+pushed.head);
    }
    return;
  }
  if(group==="text"){
    for(const mode of ["local","remote","merge","both_local"]){
      const U="周报-"+mode+".md",one=Buffer.from(v.N甲+" "+mode),two=Buffer.from(v.N乙+" "+mode);
      await save(a,N,one);await save(b,N,two);put(a,U,v.U);put(b,U,v.U乙);
      if(mode==="both_local")put(a,copy(N,two),want[copy(N,two)]=Buffer.from("occupied"));
      await apply(B);
      let view=await A.compare();
      assert.equal(view.writable,false);
      const decisions=mode==="merge"?{[N]:{merge:v.N合.toString().replaceAll("\r","")},[U]:{merge:"合并"}}:{[N]:mode,[U]:mode};
      view=await A.review(view.ticket,{decisions});
      want[N]=mode==="remote"?two:mode==="merge"?v.N合:one;
      want[U]=mode==="remote"?v.U乙:mode==="merge"?Buffer.from("合并\n"):v.U;
      if(mode==="both_local"){
        const alt=copy(N,two).replace(/\.md$/,"-2.md");
        assert.equal(view.review.copies[N][1],alt);
        want[alt]=two;want[copy(U,v.U乙)]=v.U乙;
        const keys=Object.keys(view.review.links);
        assert.equal(keys.length,1);
        assert.equal(view.writable,false);
        view=await A.review(view.ticket,{decisions,picks:{[keys[0]]:"local"}});
      }
      await apply(A,view);await apply(B);await audit();
      console.log("verified decision",mode);
    }
    return;
  }
  if(group==="assets"){
    const pdf="_attachments/报告.pdf";
    const files=[P,T,pdf],local=[v.blue,Buffer.from("甲\n"),Buffer.from("%PDF-1.4\nA\n%%EOF\n")],
      remote=[v.green,Buffer.from("乙\n"),Buffer.from("%PDF-1.4\nB\n%%EOF\n")];
    for(const [i,path] of files.entries()){
      await save(a,path,want[path]=local[i]);await save(b,path,remote[i]);want[copy(path,remote[i])]=remote[i];
    }
    const extra="\r\n[文档](../"+pdf+")\r\n![另一个](../"+P+"#frag)";
    want[N]=Buffer.from(v.N甲+extra);
    const other=Buffer.from(v.N乙+extra);
    await save(a,N,want[N]);await save(b,N,other);
    await apply(B);
    let view=await A.compare();
    await assert.rejects(A.review(view.ticket,{decisions:{[T]:{merge:"x"}}}),/decision/);
    view=await A.compare();
    const decisions=Object.fromEntries([...files,N].map(path=>[path,"both_local"]));
    view=await A.review(view.ticket,{decisions});
    assert.equal(view.writable,false);
    const picks={};
    for(const [key,link] of Object.entries(view.review.links))picks[key]=link.note===N?"local":"remote";
    assert.equal(Object.keys(picks).length,9);
    view=await A.review(view.ticket,{decisions,picks});
    let changed=String(other);
    for(const [i,path] of files.entries())changed=changed.replaceAll(path,copy(path,remote[i]).replaceAll(" ","%20").replaceAll("(","%28").replaceAll(")","%29"));
    want[copy(N,other)]=Buffer.from(changed);
    want[J]=Buffer.from(String(F[J]).replace("会议.md",copy(N,other).split("/")[1].replaceAll(" ","%20").replaceAll("(","%28").replaceAll(")","%29")));
    await apply(A,view);await apply(B);await audit();await clean(A);
    return;
  }
  if(group==="delete"){
    for(const path of ["保留.md","同时.md","另存.md","旧名.md","单删.md","_attachments/旧.txt"]){
      put(a,path,want[path]=Buffer.from(path));
    }
    await apply(A);await apply(B);
    for(const path of ["同时.md","保留.md","旧名.md",N])await del(a,path);
    for(const path of ["同时.md","另存.md","单删.md","_attachments/旧.txt"])await del(b,path);
    await save(b,N,want[N]=v.N乙);
    await save(b,"旧名.md",want["旧名.md"]=Buffer.from("新内容"));
    await save(a,"另存.md",want["另存.md"]=Buffer.from("本机改稿"));
    for(const path of ["新名.md","同摘要.md"])put(a,path,want[path]=Buffer.from("旧名.md"));
    put(b,"_attachments/新.txt",want["_attachments/新.txt"]=Buffer.from("新资源"));
    await save(b,K,want[K]=Buffer.from("[附件](../_attachments/新.txt)"));
    const approved=Object.fromEntries(["同时.md","另存.md","单删.md","_attachments/旧.txt"].map(path=>[path,"delete"]));
    const before=await control("status");
    const pending=await B.compare();
    await B.cancel();await assert.rejects(B.apply(pending.ticket),/stale/);
    assert.deepEqual(await control("status"),before);
    await apply(B,await B.review((await B.compare()).ticket,{decisions:approved}));
    const decisions={...approved,"保留.md":"preserve","旧名.md":"preserve",[N]:"preserve","另存.md":"preserve"};
    delete decisions["同时.md"];
    const denied=await A.compare();
    await assert.rejects(A.review(denied.ticket,{decisions:{...decisions,[N]:"delete"}}),/decision/);
    const partial=await A.review((await A.compare()).ticket,{decisions:{[N]:"preserve"}});
    assert.equal(partial.writable,false);
    await assert.rejects(A.apply(partial.ticket),/stale/);
    assert.deepEqual(await readFile(join(a,"单删.md")),want["单删.md"]);
    for(const path of ["同时.md","单删.md","_attachments/旧.txt"])delete want[path];
    const result=await apply(A,await A.review((await A.compare()).ticket,{decisions}));
    assert.deepEqual(result.removed.sort(),["单删.md","_attachments/旧.txt"].sort());
    await apply(B);await audit();await clean(A);
    return;
  }
  if(group==="history"){
    await save(a,N,want[N]=v.N甲);
    const initial=await A.compare();
    await control("protect");
    await assert.rejects(A.apply(initial.ticket),/rejected/);
    const [base,candidate,prior]=(await control("status")).rejections[0];
    assert.equal(base,prior);
    const third=await control("advance");
    const line=await A.compare();
    assert.equal(line.fork.head,candidate);assert.equal(line.fork.base,base);
    assert.equal(line.writable,false);
    await assert.rejects(A.apply(line.ticket),/stale/);
    const reviewed=await A.review((await A.compare()).ticket,{history:candidate});
    const merge=await apply(A,reviewed);
    await apply(B);
    const result=await audit();
    assert.equal(result.history[0],[merge.head,third.head,candidate].join(" "));
    assert.ok(result.history.includes(candidate+" "+base));
    assert.ok(result.history.includes(third.head+" "+base));
    await clean(A);
    return;
  }
  if(group==="race"){
    for(const [mode,path,raw] of [["note",N,v.N甲],["asset",T,Buffer.from("并发附件")]]){
      await save(a,path,raw);
      const plan=await A.compare(),state=await control(mode);
      await assert.rejects(A.apply(plan.ticket),/rejected/);
      await assert.rejects(A.apply(plan.ticket),/stale/);
      const status=await control("status");
      assert.equal(status.pushes.length,state.pushes.length);
      assert.equal(status.rejections.length,state.rejections.length+1);
      assert.deepEqual(await readFile(join(a,path)),raw);
      const view=await A.compare();
      assert.equal(view.remote,status.head);
      assert.equal(view.fork.head,status.rejections.at(-1)[1]);
      assert.ok(view.review.pending.includes("choose:"+path));
      assert.deepEqual(await control("status"),status);
      const result=await A.review(view.ticket,{history:view.fork.head,decisions:{[path]:"local"}});
      await apply(A,result);await apply(B);want[path]=raw;await audit();
    }
    return;
  }
  if(group==="combined"){
    // A move, a shared deletion and two independent edits in one new batch.
    // Exercise the no-local-write deletion guard and convergence after resolution.
    await del(a,J);await del(b,J);await del(a,K);
    delete want[J];delete want[K];
    put(a,"迁移.md",want["迁移.md"]=F[K]);
    await save(a,P,v.green);await save(b,P,v.blue);
    await save(a,N,v.N甲);await save(b,N,v.N乙);
    await apply(B,await B.review((await B.compare()).ticket,{decisions:{[J]:"delete"}}));
    const decisions={[K]:"delete",[P]:"both_remote",[N]:"both_remote"};
    const provisional=await A.review((await A.compare()).ticket,{decisions});
    assert.equal(provisional.writable,false);
    const mine=(p,bytes)=>copy(p,bytes).replace("冲突-远端","冲突-本机");
    const image=mine(P,v.green),note=mine(N,v.N甲);
    const picks={};
    for(const [key,link] of Object.entries(provisional.review.links))picks[key]=link.note===note?"local":"remote";
    assert.equal(Object.keys(picks).length,2);
    const ready=await A.review(provisional.ticket,{decisions,picks});
    want[P]=v.blue;want[image]=v.green;want[N]=v.N乙;
    want[note]=Buffer.from(String(v.N甲).replace(P,image.replaceAll(" ","%20").replaceAll("(","%28").replaceAll(")","%29")));
    await apply(A,ready);
    const incoming=await B.compare();
    assert.equal(incoming.writable,false);
    await apply(B,await B.review(incoming.ticket,{decisions:{[K]:"delete"}}));
    return;
  }
  if(group==="draft"){
    await save(a,K,want[K]=v.K甲);
    await save(b,K,v.U乙);
    await apply(B);
    await p.evaluate(()=>{
      const w=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace");
      w.options.mode="sv"; w.options.auto=false;
    });
    await select(p,N);
    const source=p.locator("#editor textarea.vditor-sv");
    await source.waitFor();
    await p.locator("#sync").click();
    const box=p.locator("#gitPreview");
    const button=text=>box.getByText(text,{exact:true});
    await button("只读预览").click();
    await button("查看差异").click({timeout:60000});
    await p.locator("#gitCompare").getByText("保留本机",{exact:true}).click();
    await p.locator("#gitCompare").getByText("应用到预览",{exact:true}).click();
    await button("同步这些变更").click({timeout:60000});
    const before=await control("pause");
    await button("确认同步").click();
    await box.getByText(/正在同步并核验/).waitFor();
    assert.ok((await control("arrived")).arrived,"no candidate received");
    await source.evaluate(el=>{
      el.value+="未保存输入\n";
      el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));
    });
    await control("resume");
    await p.waitForFunction(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").active.draft.text.includes("未保存输入"));
    await box.getByText(/服务端拒绝推送/).waitFor({timeout:60000});
    await button("重新比较").click();
    await box.getByText("请先保存所有改动。",{exact:true}).waitFor();
    await p.keyboard.press("Escape");
    const kept=await p.evaluate(async()=>{
      const w=document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace");
      await w.channel(w.active).flush("checkpoint");
      return (await w.catalog()).drafts.some(d=>d.text.includes("未保存输入"));
    });
    assert.ok(kept);
    assert.deepEqual(await readFile(join(a,N)),F[N]);
    const after=await control("status");
    assert.notEqual(after.head,before.head);
    assert.equal(after.rejections.length,1);
    assert.deepEqual(after.pushes,before.pushes);
    console.log("verified rejection, dirty buffer and private draft");
    await source.evaluate(el=>{
      el.value=el.value.replace("未保存输入\n","");
      el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"deleteContentBackward"}));
    });
    const fork=await A.compare();
    assert.equal(fork.fork.head,after.rejections[0][1]);
    want[T]=Buffer.from(F[T]+" C");
    const decisions={[K]:"both_remote"};
    const resolved=await A.review(fork.ticket,{history:fork.fork.head,decisions});
    const duplicate=copy(K,v.K甲).replace("冲突-远端","冲突-本机");
    assert.equal(resolved.review.copies[K][1],duplicate);
    want[K]=v.U乙;want[duplicate]=v.K甲;
    await apply(A,resolved);
    await apply(B);
    return;
  }
  if(group==="unsafe"){
    await control("advance");
    const observed=await A.compare();
    assert.ok(observed.ticket);
    await control("rewrite");
    assert.equal((await A.compare()).blocked,"rewritten");
    await control("local");
    assert.equal((await A.compare()).blocked,"unpushed");
    await control("unrelated");
    const prior=await control("status");
    assert.equal((await A.compare()).blocked,"unrelated");
    assert.deepEqual(await control("status"),prior);
  }
}
