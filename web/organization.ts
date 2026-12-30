import {computed, ref, shallowRef, watch} from "vue";
import {invoke} from "./persistence";
import {useWorkspace} from "./workspace";
import type {Node} from "./books";

export type Label={id:string; name:string; color:string};
type Flags={star:boolean;tags:string[]};
type Prefs={tags:Label[];notes:Record<string,Flags>;sort:"default"|"name"|"created"|"modified"};
export type Sheet={kind:"assign";node:string}|{kind:"label";label?:Label}|{kind:"report"};
const empty=():Prefs=>({tags:[],notes:{},sort:"default"});
export function organization(){
  const w=useWorkspace();
  const prefs=shallowRef(empty());
  const selected=ref<string[]>([]);
  const starred=ref(false);
  const sheet=ref<Sheet>();
  const filtering=computed(()=>!!selected.value.length || starred.value);
  const indexing=ref(false), progress=ref(0), indexStatus=ref(""),indexError=ref(false);
  let sequence=0,change=0,request="";
  function resetFilters(){
    selected.value=[];starred.value=false;w.query="";
  }
  function resetPrefs(){
    change++; sequence++;
    selected.value=[];starred.value=false;sheet.value=undefined;prefs.value=empty();
    indexing.value=false;indexStatus.value="";indexError.value=false;
  }
  async function organize(action:string,args:Record<string,unknown>={},epoch=w.book){
    if(!epoch)return false;
    const revision=++change;
    try{
      const data=await invoke<Prefs>("organize",{epoch,request:{action,...args}});
      if(revision!==change || epoch!==w.book)return false;
      prefs.value=data;
      selected.value=selected.value.filter(id=>data.tags.some(t=>t.id===id));
      return true;
    }catch(e){
      if(w.book===epoch)w.notice=String(e);
      return false;
    }
  }
  function toggleTag(id:string){
    selected.value=selected.value.includes(id)?selected.value.filter(key=>key!==id):[...selected.value,id];
  }
  function matches(id:string){
    const f=prefs.value.notes[id];
    return (!starred.value || f?.star) && selected.value.every(tag=>f?.tags.includes(tag));
  }
  const counts=computed(()=>{
    const result=new Map<string,number>();
    for(const note of Object.values(prefs.value.notes))
      for(const tag of note.tags)result.set(tag,(result.get(tag)??0)+1);
    return result;
  });
  function compare(a:Node,b:Node){
    const order=prefs.value.sort;
    if(order==="default")return 0;
    if(order==="name"){
      const lower=(n:Node)=>n.path.split("/").at(-1)!.toLowerCase();
      const x=lower(a),y=lower(b);
      if(x!==y)return x<y?-1:1;
    }else if(a[order]!==b[order])return b[order]-a[order];
    return a.path===b.path?0:a.path<b.path?-1:1;
  }
  async function syncIndex(force=false){
    const epoch=w.book,run=++sequence;
    if(!epoch)return;
    const current=()=>run===sequence && w.book===epoch;
    indexing.value=false;
    let task:string;
    try{task=await invoke<string>("begin_index",{epoch});}
    catch(e){if(current()){indexError.value=true;indexStatus.value=String(e);}return;}
    if(!current())return;
    request=task;
    indexing.value=true;progress.value=0;indexError.value=false;
    if(force)w.notice="正在重建检索缓存";
    const timer=setInterval(async()=>{
      try{
        const value=await invoke<number>("index_progress",{epoch,request:task,cancel:false});
        if(current())progress.value=value;
      }catch{/* The previous job may already have finished. */}
    },100);
    try{
      const res=await invoke<{total:number;reused:number;reason:string;times:Record<string,[number,number]>}>("sync_index",{epoch,request:task,force});
      if(!current())return;
      indexStatus.value=(res.reason?res.reason+"，已重建 · ":"")+"已索引 "+res.total+" 篇 · 复用 "+res.reused+" 篇";
      if(force)w.notice=indexStatus.value;
      return res.times;
    }catch(e){
      if(current()){indexError.value=true;indexStatus.value=String(e)+" · 缓存可能过期，当前使用已扫描的磁盘内容";}
    }finally{clearInterval(timer);if(current())indexing.value=false;}
  }
  function cancelIndex(){
    if(indexing.value)void invoke("index_progress",{epoch:w.book,request,cancel:true}).catch(()=>{});
  }
  watch(()=>w.book,()=>{sequence++;indexing.value=false;indexStatus.value="";sheet.value=undefined;},{flush:"sync"});
  return {prefs,starred,selected,filtering,sheet,counts,resetPrefs,resetFilters,organize,toggleTag,matches,compare,
    indexing,indexStatus,indexError,progress,syncIndex,cancelIndex};
}
