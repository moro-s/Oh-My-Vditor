import {desktop,invoke} from "./persistence";
import type {Port,Review,View} from "./syncPanel";

type Signal={count?:number;check?:string};
type Status={last:number|null;pending:boolean;writable:boolean};
type Projection=Omit<Review,"copies"|"edits"|"broken">&{
  token:string;copies:Record<string,[string,string]>;changes:Review["edits"];
};
export function davPort(epoch:()=>string,revision:string){
  let active="",ticket="",original="";
  const signal=(request:string,ok:boolean,check?:string)=>
    invoke("webdav_signal",{request,check:check??null,ok}).catch(()=>{});
  async function call<T>(operation:object,progress?:(count:number)=>boolean,guard?:()=>Promise<boolean>){
    if(active)throw Error("busy");
    const request=active=crypto.randomUUID();
    const channel=new desktop!.core.Channel<Signal>();
    channel.onmessage=async({count,check})=>{
      if(active!==request)return;
      if(count!=null)progress?.(count);
      if(check)await signal(request,!!guard&&await guard(),check);
    };
    try{
      return await invoke<T>("webdav_sync",{epoch:epoch(),revision,request,operation,channel});
    }finally{active="";}
  }
  const port:Port={
    revision,endpoints:[],bind:async()=>{throw Error("unsupported");},
    status:()=>call<Status>({action:"status"}),
    stop:()=>active?signal(active,false):Promise.resolve(),
    cancel:async()=>{ticket=original="";await call({action:"cancel"});},
    async preview(_,images){
      const view=await call<View & {last_success:number|null}>({action:"preview",images});
      ticket=original=view.token;
      view.progress={last_success:view.last_success,error:null,quarantine:null,done:[]};
      return view;
    },
    async review(choices){
      const decisions=Object.fromEntries(Object.entries(choices.decisions).map(([path,d])=>
        [path,d==="keep_local"?"both_local":d==="keep_remote"?"both_remote":d]));
      const result=await call<Projection>({action:"review",token:ticket,choices:{decisions,picks:choices.picks}});
      ticket=result.token;
      return {...result,broken:[],edits:result.changes,
        copies:Object.fromEntries(Object.entries(result.copies).map(([p,[,path]])=>[p,{path}]))};
    },
    async confirm(token,{selected,updates,confirm_deletes},progress,guard){
      if(!ticket||token!==original)throw Error("stale");
      const operation={action:"confirm",token:ticket,approval:{selected,updates,confirm_deletes}};
      ticket=original="";
      return call<Awaited<ReturnType<Port["confirm"]>>>(operation,progress,guard);
    },
    repair:action=>call({action}),
    exportNote:note=>call({action:"export",note})
  };
  return port;
}
