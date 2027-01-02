import { computed, reactive, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { useBooks } from "./books";
import { useWorkspace } from "./workspace";
import { invoke } from "./persistence";
import {davPort} from "./davPort";
import { syncSession } from "./sync";

type Content = {bytes:number;sha256:string;kind:string};
export type Step = {reason?:string;path:string;action:"upload"|"download"|"delete_local"|"delete_remote"|"conflict"|"align";
  expected:{local?:Content;remote?:Content}};
type Side = {skipped:Record<string,string>};
export type View = {compatible?:boolean;resume?:{targets:{path:string}[]}|null;token:string;writable:boolean;items:Record<string,string>;local:Side;remote:Side;
  plan:{steps:Step[];transfer_bytes:number};progress:{last_success:number|null;error:string|null;quarantine:string|null;done:string[]}};
export type Decision = "keep_local"|"keep_remote"|"preserve"|{merge:string};
type Choices = {decisions:Record<string,Decision>;picks:Record<string,string>};
export type Review = {pending:string[];conflicts:Record<string,{local?:string;remote?:string}>;
  copies:Record<string,{path:string}>;edits:Record<string,{note:string;old:string;new:string}>;broken:string[];order:string[]};
type Selection = {updates?:boolean;selected?:number[];edits?:string[];confirm_deletes?:string[]};
type Progress = (count:number)=>boolean;
export type Port = {
  revision?:string;
  stop?:()=>Promise<unknown>;
  status?:()=>Promise<{last:number|null;pending:boolean;writable:boolean}>;
  repair?:(action:"recover"|"rebuild")=>Promise<{refresh?:boolean}>;
  exportNote?:(note:string)=>Promise<{text:string}>;
  endpoints:string[];
  bind(endpoint:string):Promise<void>;
  preview(progress:Progress,images?:boolean):Promise<View>;
  cancel():Promise<void>;
  review(choices:Choices):Promise<Review>;
  confirm(token:string,selection:Selection,progress:Progress,guard:()=>Promise<boolean>):Promise<{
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
  auth:"授权失效，请重新验证账号和应用密码",credentials:"请重新验证 Windows 凭据",
  space:"远端空间不足，请清理配额后重新比较",later:"服务暂不可用，请稍后重试",busy:"工作区忙，请稍后重试",
  weak:"远端版本不可靠，请检查服务部署",unsafe:"写入校验失败，请先检查服务和备份",
  pending:"上次提交结果不明，请先复核两端",state:"本机同步记录损坏，请先导出本机稿，再隔离重建",
  backup:"无法核验备份，请先导出本机稿并检查备份",loss:"文件大量减少，请核实远端目录",
  changed:"远端版本发生变化，请重新比较",selection:"选择无效，请重新比较",
  joplin:"检测到 Joplin 同步数据，请换用专用前缀",region:"存储区域不匹配，请检查端点",
  incomplete:"对象清单不完整，请检查分页或服务兼容性",omitted:"清单与对象不一致，请重新比较",
  collision:"路径存在重名或大小写冲突",scope:"远端返回了范围外路径",redirect:"已阻止重定向，请检查端点",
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
  const davWritable=ref(false);
  let loading=0;
  const gitBindings=new Map<string,string>();
  async function connect(epoch:string,revision:string|null,git=false,s3=false){
    const key=b.key;
    if(!key||epoch!==w.book||ports.get(key)?.endpoints.length)return;
    const run=++loading;
    const prior=ports.get(key);
    if(!revision){
      ports.delete(key);davWritable.value=false;
      if(!git){states.delete(key);return;}
      if(info.value.endpoint!=="Git")states.set(key,empty("Git"));
      try{
        const data=await invoke<{revision:string;last:number|null;pending:boolean;compare_again:boolean;recovery?:{count:number;phase:string}}>("git_settings",{epoch,command:{action:"status"}});
        if(run!==loading||epoch!==w.book||key!==b.key)return;
        if(gitBindings.get(key)!==data.revision){
          states.set(key,empty("Git"));
          gitBindings.set(key,data.revision);
        }
        info.value.last=data.last?data.last*1000:null;
        info.value.pending=data.recovery?.count??null;
        info.value.error=data.pending?(data.recovery?.phase==="local"?"本机待核验":data.recovery?.phase==="remote"?"本机待恢复":"远端待核验"):data.compare_again?"待重新比较":"";
      }catch{if(run===loading&&epoch===w.book&&key===b.key)info.value.error="待检查";}

      return;
    }
    const reuse=prior?.revision===revision;
    const port=reuse?prior:davPort(()=>w.book!,revision);
    if(!reuse){
      ports.set(key,port);
      states.set(key,empty(s3?"S3":"WebDAV"));
      davWritable.value=false;
    }
    try{
      const data=await port.status!();
      if(run!==loading||epoch!==w.book||key!==b.key)return;
      davWritable.value=data.writable;
      info.value.last=data.last;
      if(data.pending)info.value.error=messages.pending;
      else if(info.value.error===messages.busy||info.value.error===messages.pending)info.value.error="";
    }catch(e){
      if(run===loading&&epoch===w.book&&key===b.key)info.value.error=messages[code(e)];
    }
  }
  watch(()=>w.book,async epoch=>{
    const run=++loading;
    davWritable.value=false;
    if(!epoch)return;
    try{
      const data=await invoke<{revision:string|null;git:boolean;s3:boolean}>("webdav_settings",{epoch,command:{action:"status"}});
      if(run===loading)await connect(epoch,data.revision,data.git,data.s3);
    }catch{ /* Settings displays configuration errors. */ }
  },{immediate:true});
  const status=computed(()=>!info.value.endpoint?"仅本地":info.value.endpoint==="Git"?(info.value.error|| (info.value.pending!==null?info.value.pending+" 项待处理":info.value.last?"Git 已核验":"Git 已绑定")):visible.value&&working.value?"同步中":
    info.value.error?"待处理":!endpoints.value.length&&!davWritable.value?"只读比较":
    info.value.pending===null?"未检查":info.value.pending?info.value.pending+" 项待处理":"已核对");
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
    if(tag&&["denied","weak","auth","unsafe"].includes(tag))davWritable.value=false;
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
  let includeImages=false;
  async function compare(save=false,images=false){
    const port=ports.get(b.key);
    if(!port||!info.value.endpoint||working.value||w.busy)return;
    if(!visible.value)origin.value=document.activeElement as HTMLElement;
    visible.value=true;
    await guarded(async()=>{
      includeImages=images;clear();record("checking");
      const id=generation, tick=progress();
      session??=syncSession(w,b,{
        open:(epoch,node)=>invoke("open_node",{epoch,id:node}),
        preview:()=>port.preview(progress(),includeImages),cancel:()=>port.cancel(),
        confirm:async(token,selection,stillCurrent)=>{
          const commit=generation;
          // The save queue and preview revisions have already been checked.
          // Only a pure upload can leave the active, unrelated editor live.
          const note=w.active, steps=view.value?.plan.steps;
          const canEdit=!view.value?.resume && note?.relative && steps?.length && steps.every(step=>
            step.action==="upload" && step.path!==note.relative);
          if(canEdit)editable.value=note.id;
          const revision=note?.revision;
          const result=await port.confirm(token,selection,progress(),async()=>{
            if(commit!==generation||stopping.value)return false;
            return canEdit ? w.active===note && w.book===note.scope && !note.failure : stillCurrent();
          });
          if(canEdit && note.revision!==revision && !result.error && !result.remaining){
            result.error="stale";
          }
          if(commit===generation){
            if(["denied","auth","weak","unsafe"].includes(result.error??""))davWritable.value=false;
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
      if(!next.writable&&!port.revision)throw Error(next.progress.quarantine?"quarantined":"unsupported");
      if(port.revision)davWritable.value=next.writable;
      if(next.writable&&!next.resume&&next.plan.steps.some(s=>s.action==="conflict")){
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
      total.value=view.value?.resume?.targets.length??(projection&&["WebDAV","S3"].includes(info.value.endpoint)?projection.order.length:projection?new Set([...plan.map(s=>s.path),...projection.order]).size:selected.length);
      await session!.confirm({updates:true,confirm_deletes:deletes,selected:partial?selected:undefined,
        edits:projection?Object.keys(projection.edits):undefined});
      if(idForCommit!==generation)return;
      if(info.value.pending)record("partial","partial");
      else record("complete");
    });
  }
  async function dismiss(){
    if(working.value){stopping.value=true;await ports.get(b.key)?.stop?.();return;}
    await guarded(async()=>{
      await session?.cancel();
      reset();
    });
  }
  async function retryScan(){
    await guarded(async()=>{await session?.retryScan();error.value="";});
    if(!error.value)await compare();
  }
  async function repair(action:"recover"|"rebuild"){
    const port=ports.get(b.key);
    if(!port?.repair||working.value||w.busy)return;
    if(action==="rebuild"&&!window.confirm("隔离异常记录并重建空基线？两端原件和已有备份会保留，下次按首次同步比较。"))return;
    await guarded(async()=>{
      if(!session)throw Error("stale");
      await session.repair(()=>port.repair!(action));
      error.value="";
      info.value.error="";
    });
    if(!error.value)await compare();
  }
  async function exportLocal(){
    const port=ports.get(b.key),note=w.active?.relative;
    if(!port?.exportNote||!note||working.value)return;
    await guarded(async()=>{
      const {text}=await port.exportNote!(note);
      w.notice=await invoke("save_copy",{text,bind:false})?"已导出本机已保存版本":"已取消导出";
    });
  }
  return {connect,davWritable,repair,exportLocal,canExport:computed(()=>!!w.active?.relative),register,bind,editable,origin,visible,info,status,endpoints,working,stage,count,total,stopping,view,review,choices,
    compare,confirm,dismiss,revise,retryScan,error,reason:computed(()=>error.value?messages[code(error.value)]:"")};
});
