<script setup lang="ts">
import {computed,ref,shallowRef,watch} from "vue";
import {Pencil,RefreshCw} from "@lucide/vue";
import {useWorkspace,dirty} from "./workspace";
import {useBooks} from "./books";
import {request,useCitations,type Panel,type Row} from "./citations";

const w=useWorkspace(),books=useBooks(),refs=useCitations();
const panel=shallowRef<Panel>(),error=ref(""),retry=ref(0),limit=ref(40);
const node=computed(()=>w.active?.node);
watch(()=>[w.book,node.value,w.savedRevision,retry.value,limit.value],(values,previous,cleanup)=>{
  let live=true;
  cleanup(()=>{live=false;});
  if(!previous || values.slice(0,-1).some((v,i)=>v!==previous[i])){
    panel.value=undefined;
    if(limit.value!==40){limit.value=40;return;}
  }
  error.value="";
  if(!node.value)return;
  request<Panel>(w.book,{action:"panel",id:node.value,limit:limit.value})
    .then(p=>{if(live)panel.value=p;}).catch(e=>{if(live)error.value=String(e);});
},{immediate:true,flush:"sync"});
// Both the request and the DOM update can finish after the editor returns.
// Restore a paginated row only while the user hasn't moved focus elsewhere.
watch(()=>[refs.returnFocus,panel.value,error.value],()=>{
  const target=refs.returnFocus;
  if(!target)return;
  if(!error.value && document.activeElement===target.from){
    if(!panel.value)return;
    if(target.count>limit.value){limit.value=target.count;return;}
    const button=document.querySelector<HTMLElement>('#references [data-place="'+CSS.escape(target.place)+'"]');
    button?.focus({preventScroll:true});
    button?.scrollIntoView({block:"nearest"});
  }
  refs.returnFocus=undefined;
},{flush:"post"});
const groups=computed(()=>{
  const raw=panel.value!;
  const pending=raw.outgoing.filter(r=>r.issue);
  const out=raw.outgoing.filter(r=>!r.issue);
  const count=raw.sources;
  return [
    {key:"out",label:"当前笔记引用",total:out.length+" 处",items:out},
    {key:"in",label:"反向链接",total:count+" 篇 · "+raw.total+" 处",items:raw.incoming},
    {key:"issues",label:"待处理",total:pending.length+" 处",items:pending},
  ];
});
function caption(row:Row,back:boolean){
  const id=back?row.source:row.target;
  return id?((id===node.value?"本篇 · ":"")+books.byId.get(id)?.path):row.issue;
}
</script>
<template>
  <div id="references" class="scroller">
    <p v-if="!node">请在笔记库中打开一篇笔记</p>
    <template v-else>
      <div class="refStatus">
        <span>{{books.indexing?'索引更新中 · ':''}}{{w.notes.some(dirty)?'有修改未保存 · ':''}}已保存快照</span>
        <button title="刷新引用" @click="retry++"><RefreshCw/></button>
      </div>
      <p v-if="books.indexError || books.warnings.length">结果可能不完整，请核对笔记库提示。</p>
      <p v-if="error" role="alert">{{error}}<button @click="books.run('refresh')">重新扫描</button></p>
      <p v-else-if="!panel">正在读取引用…</p>
      <template v-else>
        <section v-for="g in groups" :key="g.key" :data-group="g.key">
          <h4>{{g.label}} <small>{{g.total}}</small></h4>
          <p v-if="!g.items.length">暂无{{g.label}}</p>
          <div v-for="(row,i) of g.items.slice(0,limit)" :key="row.source+':'+row.ordinal" class="refRow">
            <div v-if="g.key!=='in'||g.items[i-1]?.source!==row.source" class="refPath">{{caption(row,g.key==='in')}}</div>
            <div class="refLine">
              <button :data-place="g.key+'-'+row.source+'-'+row.ordinal" @click="refs.jump(row,g.key!=='out')" :title="g.key==='issues'?'定位原文':'跳转'">
                <small v-if="row.section">{{row.section}}</small>
                <span>{{row.left}}<mark>{{row.text}}</mark>{{row.right}}</span>
              </button>
              <button v-if="g.key!=='in' && row.repairable && !books.byId.get(row.source)?.readonly" title="重选引用目标" @click="refs.choose(false,row,$event.currentTarget as HTMLElement)"><Pencil/></button>
            </div>
          </div>
          <button v-if="(g.key==='in'?panel.total:g.items.length)>limit" @click="limit+=80">加载更多</button>
        </section>
      </template>
    </template>
  </div>
</template>
<style scoped>
#references{overflow:auto;padding:0 10px 18px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
button{min-width:26px;min-height:26px;color:var(--accent)}
svg{width:14px;height:14px}
.refStatus,.refLine,h4{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap}
.refLine{flex-wrap:nowrap;align-items:start}
section{border-top:1px solid var(--line);margin-top:10px}
h4{margin:12px 3px;color:var(--fg);font-size:13px}
small{font-size:12px;color:var(--muted);font-weight:400}
.refPath{margin:9px 4px 2px;color:var(--text)}
.refLine button:first-child{display:block;flex:1;white-space:normal;text-align:left;line-height:1.6;padding:4px;color:var(--muted);min-width:0}
small{display:block}
mark{background:var(--on);color:var(--accent)}
</style>
