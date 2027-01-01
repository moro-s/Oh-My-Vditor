import { computed, reactive, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { useBooks } from "./books";
import { useWorkspace } from "./workspace";
import { invoke } from "./persistence";
import { syncSession } from "./sync";

type Content = {bytes:number;sha256:string;kind:string};
export type Step = {path:string;action:"upload"|"download"|"delete_local"|"delete_remote"|"conflict"|"align";
  expected:{local?:Content;remote?:Content}};
type Side = {skipped:Record<string,string>};
type View = {token:string;writable:boolean;items:Record<string,string>;local:Side;remote:Side;
  plan:{steps:Step[];transfer_bytes:number};progress:{last_success:number|null;error:string|null;quarantine:string|null;done:string[]}};
export type Decision = "keep_local"|"keep_remote"|"preserve"|{merge:string};
type Choices = {decisions:Record<string,Decision>;picks:Record<string,string>};
type Review = {pending:string[];conflicts:Record<string,{local?:string;remote?:string}>;
  copies:Record<string,{path:string}>;edits:Record<string,{note:string;old:string;new:string}>;broken:string[];order:string[]};
type Selection = {updates?:boolean;selected?:number[];edits?:string[];confirm_deletes?:string[]};
type Progress = (count:number)=>boolean;
type Port = {
  endpoints:string[];
  bind(endpoint:string):Promise<void>;
  preview(progress:Progress):Promise<View>;
  cancel():Promise<void>;
  review(choices:Choices):Promise<Review>;
  confirm(token:string,selection:Selection,progress:Progress):Promise<{
    error?:string;verified:number;refresh:boolean;downloads:Record<string,string>;remaining?:number;last_success?:number}>;
};
const messages = {
  cancelled:"已停止，重新比较后可继续",offline:"连接中断，请恢复连接后重试",timeout:"连接超时，请重试",
  stale:"文件或预览已变化，请重新比较",dependency:"所选文件依赖其他变更，请一起确认",
  authentication:"授权已失效，请重新授权",denied:"访问被拒绝，请检查权限",unsaved:"有未保存的笔记，请先保存",
  save:"保存失败，请先处理未保存的笔记",composing:"请先完成输入",recovery:"请先处理恢复草稿",
  unresolved:"请先处理本地冲突或恢复稿",rescan:"文件已变动，请重新扫描笔记库",
  quarantined:"同步记录异常，已隔离。请核对备份后重新关联",unsupported:"当前连接只允许查看",
  "private-write":"无法保存恢复记录，请检查本机权限", "read-only":"目标只读，请检查权限",
  referenced:"仍有引用，请检查关联笔记",locked:"文件被占用或只读，请检查后重试",
  "unknown-result":"提交结果未知，请重新比较",partial:"部分完成，请重新比较剩余变更",
  failed:"未能完成同步，请检查连接和文件后重试"
};
function code(reason:unknown){
  const raw=reason instanceof Error?reason.message:String(reason);
  return Object.hasOwn(messages,raw)?raw as keyof typeof messages:"failed";
}
type Stage="checking"|"preview"|"running"|"failed"|"complete"|"partial";
function empty(endpoint=""){
  return {endpoint,last:null as number|null,pending:null as number|null,error:"",
    log:[] as {stage:Stage;count:number;code:string}[]};
}
export const useSyncPanel=defineStore("syncPanel",()=>{
  const w=useWorkspace(),b=useBooks();
  // The desktop account panel has no transfer port. Only read local binding status.
  const davBound=ref(false);
  watch(()=>w.book,async(epoch,_,cleanup)=>{
    davBound.value=false;
    if(!epoch)return;
    let current=true;
    cleanup(()=>{current=false;});
    try{
      const data=await invoke<{revision:string|null}>("webdav_settings",{epoch,command:{action:"status"}});
      if(current)davBound.value=!!data.revision;
    }catch{ /* The settings pane shows any local configuration error. */ }
  });
  // A provider owns its grant and maps the opaque workspace key to its transport.
  const ports=reactive(new Map<string,Port>());
  const states=reactive(new Map<string,ReturnType<typeof empty>>());
  const info=computed(()=>states.get(b.key)??empty());
  const endpoints=computed(()=>ports.get(b.key)?.endpoints??[]);
  const origin=shallowRef<HTMLElement>();
  const stage=ref<Stage>("checking"),visible=ref(false),working=ref(false),stopping=ref(false);
  const editable=ref<number>();
  const count=ref(0),total=ref(0),error=ref(""),view=shallowRef<View>(),review=shallowRef<Review>();
  const choices=ref<Choices>({decisions:{},picks:{}});
  const status=computed(()=>!info.value.endpoint?(davBound.value&&!endpoints.value.length?"已绑定 · 仅本地":"仅本地"):visible.value&&working.value?"同步中":
    info.value.error?"待处理":info.value.pending===null?"未检查":info.value.pending?info.value.pending+" 项待处理":"已核对");
  let session:ReturnType<typeof syncSession>|undefined;
  let generation=0;
  function register(key:string,port:Port){
    if(!key||ports.has(key)||working.value)throw Error("workspace");
    ports.set(key,port);
  }
  function reset(){
    generation++;visible.value=false;session=undefined;
    clear();error.value="";
  }
  watch(()=>b.key,reset,{flush:"sync"});
  function clear(){
    view.value=review.value=undefined;
    choices.value={decisions:{},picks:{}};
    editable.value=undefined;
    count.value=total.value=0;
  }
  async function bind(endpoint:string){
    const key=b.key,port=ports.get(key);
    if(!port||working.value||visible.value||w.busy||endpoint===info.value.endpoint||
      (endpoint&&!port.endpoints.includes(endpoint)))return false;
    reset();
    const id=generation;
    working.value=w.busy=true;
    try{
      await port.bind(endpoint);
      if(id!==generation)return false;
      states.set(key,empty(endpoint));
      return true;
    }catch{return false;}
    finally{working.value=w.busy=false;}
  }
  function record(next:Stage,reason?:unknown){
    stage.value=next;
    const tag=reason?code(reason):"";
    error.value=tag;
    const state=info.value;
    if(tag)state.error=messages[tag];
    if(next==="complete")state.error="";
    state.log.push({stage:next,count:count.value,code:tag});
    if(state.log.length>60)state.log.shift();
  }
  async function guarded(run:()=>Promise<void>){
    if(working.value)return;
    const id=++generation;
    working.value=true;stopping.value=false;
    try{await run();}
    catch(e){if(id===generation)record("failed",e);}
    finally{working.value=false;stopping.value=false;}
  }
  function progress(){
    const id=generation;
    return (n:number)=>{
      if(id!==generation||!working.value)return false;
      count.value=n;
      return !stopping.value;
    };
  }
  async function compare(save=false){
    const port=ports.get(b.key);
    if(!port||!info.value.endpoint||working.value||w.busy)return;
    if(!visible.value)origin.value=document.activeElement as HTMLElement;
    visible.value=true;
    await guarded(async()=>{
      clear();record("checking");
      const id=generation, tick=progress();
      session??=syncSession(w,b,{
        open:(epoch,node)=>invoke("open_node",{epoch,id:node}),
        preview:()=>port.preview(progress()),cancel:()=>port.cancel(),
        confirm:async(token,selection)=>{
          const commit=generation;
          // The save queue and preview revisions have already been checked.
          // Only a pure upload can leave the active, unrelated editor live.
          const note=w.active, steps=view.value?.plan.steps;
          const canEdit=note?.relative && steps?.length && steps.every(step=>
            step.action==="upload" && step.path!==note.relative);
          if(canEdit)editable.value=note.id;
          const revision=note?.revision;
          const result=await port.confirm(token,selection,progress());
          if(canEdit && note.revision!==revision && !result.error && !result.remaining){
            result.error="stale";
          }
          if(commit===generation){
            count.value=result.verified;
            info.value.pending=result.remaining??(result.error?null:0);
            if(result.last_success)info.value.last=result.last_success;
          }
          return result;
        },
      });
      const next=await session.preview(save) as View;
      if(!tick(0))throw Error("cancelled");
      view.value=next;
      info.value.pending=next.plan.steps.length;
      info.value.last=next.progress.last_success;
      if(next.progress.error)info.value.error=messages[code(next.progress.error)];
      if(!next.writable)throw Error(next.progress.quarantine?"quarantined":"unsupported");
      if(next.plan.steps.some(s=>s.action==="conflict")){
        const projection=await port.review(choices.value);
        if(!tick(0))throw Error("cancelled");
        review.value=projection;
      }
      if(id===generation)record("preview");
    });
  }
  async function revise(next:Choices){
    const port=ports.get(b.key);
    if(!port||!visible.value||stage.value!=="preview"||working.value)return;
    await guarded(async()=>{
      const id=generation;
      const result=await port.review(next);
      if(id!==generation)return;
      if(stopping.value)throw Error("cancelled");
      choices.value=next;
      review.value=result;
    });
  }
  async function confirm(selected:number[],deletes:string[]){
    if(!session||working.value||!view.value||stage.value!=="preview")return;
    const plan=view.value.plan.steps;
    const partial=selected.length!==plan.length;
    const projection=partial?undefined:review.value;
    if(projection?.pending.length||(!selected.length&&plan.length))return;
    await guarded(async()=>{
      const idForCommit=generation;
      record("running");
      total.value=projection?new Set([...plan.map(s=>s.path),...projection.order]).size:selected.length;
      await session!.confirm({updates:true,confirm_deletes:deletes,selected:partial?selected:undefined,
        edits:projection?Object.keys(projection.edits):undefined});
      if(idForCommit!==generation)return;
      if(info.value.pending)record("partial","partial");
      else record("complete");
    });
  }
  async function dismiss(){
    if(working.value){stopping.value=true;return;}
    await guarded(async()=>{
      await session?.cancel();
      reset();
    });
  }
  async function retryScan(){
    await guarded(async()=>{await session?.retryScan();error.value="";});
    if(!error.value)await compare();
  }
  return {davBound,register,bind,editable,origin,visible,info,status,endpoints,working,stage,count,total,stopping,view,review,choices,
    compare,confirm,dismiss,revise,retryScan,error,reason:computed(()=>error.value?messages[code(error.value)]:"")};
});
