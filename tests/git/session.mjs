import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {pick,invoke} from "../m2/stage24.mjs";

export const getEpoch=p=>p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").book);
export async function connect(p,pid,path,secret){
  await pick(p,path);
  const epoch=await getEpoch(p);
  const git=(action,opt={})=>invoke(p)("git_settings",{epoch,command:{action,...opt}});
  const {repo,revision:prior}=await git("inspect");
  let revision=prior;
  if(!revision){
    if(!secret)throw Error("missing test binding");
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
  const compare=(approved=[])=>{request=randomUUID();return call("compare",{approved});};
  return {compare,verifyClean:()=>{request=randomUUID();return call("compare",{approved:[],confirm_clean:true});},revision,epoch,status:()=>git("status"),recheck:()=>git("recheck",{request:randomUUID(),revision}),
    recover:(batch,recompare=false)=>{request=randomUUID();return call("recover",{batch,recompare});},
    review:(ticket,choices)=>call("review",{ticket,choices}),apply:(ticket,create=false,message)=>call("apply",{ticket,create,message}),verify:ticket=>call("verify",{ticket}),cancel:()=>call("cancel"),disconnect:()=>git("disconnect",{revision})};
}

export const resume=(p,path)=>connect(p,undefined,path,undefined);
