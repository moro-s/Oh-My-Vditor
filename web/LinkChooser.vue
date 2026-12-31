<script setup lang="ts">
import {ref,computed,onMounted,onBeforeUnmount,watch,nextTick} from "vue";
import {Search,X,ChevronLeft,Check} from "@lucide/vue";
import {request,useCitations} from "./citations";
import {filterNotes} from "./referenceSearch.js";
import {useBooks} from "./books";
import {useWorkspace} from "./workspace";

type Candidate={id:string;path:string;title:string|null};
const refs=useCitations(),w=useWorkspace(),books=useBooks();
const context=refs.chooser!,epoch=w.book,source=w.active!.node!;
const query=ref(context.position?.query||""),label=ref(context.trigger?"":context.position?.parts.selected||"");
const result=ref<Candidate[]>([]),chosen=ref<Candidate>(),headings=ref<string[]>([]);
const limit=ref(60);
const err=ref(""),loading=ref(true),index=ref(0),heading=ref(""),sending=ref(false);
const box=ref<HTMLElement>(),field=ref<HTMLInputElement>(),alias=ref<HTMLInputElement>();
const live=()=>context===refs.chooser && epoch===w.book && source===w.active?.node && w.active.revision===context.revision && !w.busy;
const items=computed<Candidate[]>(()=>{
  const q=query.value.toLowerCase().trim();
  if(!chosen.value)return filterNotes(result.value,q);
  return ["",...headings.value].filter(h=>h.toLowerCase().includes(q)).map((h,i)=>({
    path:h?"# "+h:"仅链接笔记",title:h,id:String(i)
  }));
});
const suggested=computed(()=>heading.value||chosen.value?.path.split("/").at(-1)?.replace(/\.(markdown|md)$/i,"")||"");
let serial=0;
const composing=ref(false);
function focus(){nextTick(()=>field.value?.focus());}
function position(){
  const el=box.value!;
  const r=context.trigger?context.position!.rect:context.button?.getBoundingClientRect();
  const x=r?.left??innerWidth/2-el.offsetWidth/2,y=r?.bottom??80;
  el.style.left=Math.max(8,Math.min(innerWidth-el.offsetWidth-8,x))+"px";
  el.style.top=Math.max(8,Math.min(innerHeight-el.offsetHeight-8,
    y+el.offsetHeight+12>innerHeight && r && r.top>el.offsetHeight+12?r.top-el.offsetHeight-6:y+6))+"px";
}
async function load(item?:Candidate){
  const token=++serial;
  chosen.value=item;
  if(item || result.value.length)query.value="";
  index.value=0;heading.value="";err.value="";loading.value=true;
  if(item || !context.trigger)focus();
  try{
    if(item){
      const rows=await request<string[]>(epoch,{action:"headings",id:item.id});
      if(live() && token===serial)headings.value=rows;
    }else{
      const rows=await request<Candidate[]>(epoch,{action:"candidates"});
      if(live() && token===serial)result.value=rows.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    }
  }catch(e){if(live() && token===serial)err.value=String(e);}
  finally{if(live() && token===serial)loading.value=false;}
}
function choose(i:number){
  if(!live()||loading.value||!items.value[i])return;
  if(!chosen.value)return load(items.value[i]);
  heading.value=items.value[i].title||"";
  if(context.row)box.value?.querySelector<HTMLButtonElement>(".primary")?.focus();
  else {alias.value?.focus();alias.value?.select();}
}
async function confirm(){
  if(!live() || !chosen.value || loading.value || sending.value || composing.value)return;
  const target=chosen.value.id;
  const {position,row}=context;
  sending.value=true;
  try{
    if(row){
      const {ordinal,digest}=row;
      books.operation={kind:"repair",target:books.byId.get(source),selection:{target,ordinal,digest,heading:heading.value}};
    }else if(position){
      const data=await request<{markdown:string}>(epoch,{action:"format",source,target,heading:heading.value,
        label:label.value||suggested.value,...position.parts});
      if(!live())return;
      if(!position.insert(data.markdown))throw Error("原选区已变化，请重新选择");
      w.notice="已插入笔记链接";
    }
    refs.chooser=undefined;
  }catch(e){err.value=String(e);}
  finally{sending.value=false;}
}
function key(e:KeyboardEvent){
  if(e.isComposing || e.keyCode===229 || composing.value || w.session()?.editor.composing || !live())return;
  if(e.key==="Tab" && box.value?.contains(e.target as Node)){
    const fields=[...box.value.querySelectorAll<HTMLElement>("input,button:not(:disabled):not([role=option])")];
    const next=fields.indexOf(e.target as HTMLElement)+(e.shiftKey?-1:1);
    fields[(next+fields.length)%fields.length]?.focus();
  }
  else if(e.key==="Escape"){refs.cancel();}
  else if(e.target===alias.value && e.key==="Enter"){void confirm();}
  else if(e.target===field.value || !box.value?.contains(e.target as Node)){
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){
      index.value=Math.max(0,Math.min(items.value.length-1,index.value+(e.key==="ArrowDown"?1:-1)));
      limit.value=Math.max(limit.value,index.value+1);
      nextTick(()=>box.value?.querySelector('[aria-selected=true]')?.scrollIntoView({block:"nearest"}));
    }else if(e.key==="Enter" || e.key==="#"){
      if(e.key==="#" && chosen.value){focus();}
      else choose(index.value);
    }else if(e.key==="Tab" && e.target!==field.value){focus();}
    else return;
  }else return;
  e.preventDefault();e.stopImmediatePropagation();
}
function outside(e:Event){
  if(!box.value?.contains(e.target as Node))refs.chooser=undefined;
}
function blur(){refs.chooser=undefined;}
function selectionChanged(){
  if(live() && context.position && !box.value?.contains(document.activeElement) && !context.position.valid())blur();
}
watch(query,()=>{index.value=0;heading.value="";limit.value=60;});
function more(e:Event){
  const list=e.currentTarget as HTMLElement;
  if(list.scrollTop+list.clientHeight>=list.scrollHeight-48)limit.value+=60;
}
onMounted(()=>{
  position();void load();
  window.addEventListener("keydown",key,true);
  window.addEventListener("pointerdown",outside,true);
  window.addEventListener("blur",blur);
  document.addEventListener("selectionchange",selectionChanged);
  window.addEventListener("resize",position);
});
onBeforeUnmount(()=>{
  window.removeEventListener("keydown",key,true);
  window.removeEventListener("pointerdown",outside,true);
  window.removeEventListener("blur",blur);
  document.removeEventListener("selectionchange",selectionChanged);
  window.removeEventListener("resize",position);
});
</script>
<template>
  <div ref="box" id="linkChooser" role="dialog" :aria-label="context.row?'重选引用目标':'插入笔记链接'"
    @compositionstart="composing=true" @compositionend="composing=false">
    <div class="find">
      <button v-if="chosen" title="重选笔记" @click="load()"><ChevronLeft/></button><Search v-else/>
      <input ref="field" v-model="query" :placeholder="chosen?'搜索标题':'搜索标题、文件名或路径'" aria-label="搜索笔记或标题">
      <button title="取消" @click="refs.cancel"><X/></button>
    </div>
    <div v-if="chosen" class="chosen" :title="chosen.path">{{chosen.path}}</div>
    <div class="scroller" role="listbox" @scroll="more">
      <p v-if="loading">正在读取…</p>
      <p v-else-if="!items.length">无匹配项，请更换关键词</p>
      <button v-else v-for="(item,i) in items.slice(0,limit)" tabindex="-1" :key="item.id" role="option" :aria-selected="i===index"
        :title="item.path" @mousedown.prevent @click="index=i;choose(i)">
        <b v-if="!chosen && item.title">{{item.title}}</b>
        <span>{{item.path}}</span>
        <Check v-if="i===index" class="tick" aria-hidden="true"/>
      </button>
    </div>
    <p v-if="err" role="alert">{{err}}</p>
    <div v-if="chosen" class="find">
      <input v-if="!context.row" ref="alias" v-model="label" aria-label="显示文字" :placeholder="suggested">
      <span v-else>保留原显示文字</span>
      <button class="primary" :disabled="sending || loading || (!heading && !!query)" @click="confirm"><Check/>{{context.row?"预览":"插入"}}</button>
    </div>
    <small v-else>↑ ↓ 选择　Enter 或 # 选标题　Esc 取消</small>
  </div>
</template>
<style scoped>
#linkChooser{position:fixed;z-index:40;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:10px;
box-shadow:0 10px 30px #0003;width:min(370px,95vw);height:min(336px,92vh);padding:10px;display:flex;flex-direction:column;font-size:13px;gap:6px;overflow:auto}
.find{display:flex;align-items:center;gap:8px;flex:none}
input,.find span{flex:1;padding:6px 8px;background:var(--soft);border-radius:5px}
input:focus{outline:1px solid var(--accent)}
button{min-width:28px;min-height:28px}
.scroller{min-height:44px;flex:1;overflow:auto}
[role=option]{position:relative;display:block;text-align:left;border-radius:3px;padding:6px 31px 6px 9px;line-height:1.5;width:100%;white-space:normal;overflow-wrap:anywhere}
[role=option][aria-selected=true]{background:var(--selection);color:var(--fg);font-weight:500}
.tick{position:absolute;right:9px;top:50%;transform:translateY(-50%);width:15px;height:15px;color:var(--accent);stroke-width:2.2}
b{display:block;font-weight:500;color:var(--fg)}
small,.chosen{color:var(--muted);font-size:12px}
.chosen,p{overflow-wrap:anywhere;max-height:55px;overflow:auto;margin:0}
.primary{padding:5px 10px}
</style>
