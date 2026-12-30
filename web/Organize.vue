<script setup lang="ts">
import {computed,onMounted,ref} from "vue";
import {X,Hash} from "@lucide/vue";
import {useBooks} from "./books";
import {useWorkspace} from "./workspace";
import {invoke} from "./persistence";
const books=useBooks(),w=useWorkspace();
const sheet=books.sheet!;
const label=sheet.kind==="label"?sheet.label:undefined;
const name=ref(label?.name||""), color=ref(label?.color||"#8daaff"), deleting=ref(false);
const tags=ref(sheet.kind==="assign"?[...(books.prefs.notes[sheet.node]?.tags||[])]:[]);
const box=ref<HTMLDialogElement>();
const waiting=ref(false),error=ref("");
type Row={id:string;kind:string;status:string;detail:string;offset:number;line:string};
const rows=ref<Row[]>([]);
const summary=computed(()=>{
  const table=new Map<string,Record<string,number>>();
  for(const row of rows.value){
    if(!table.has(row.kind))table.set(row.kind,{});
    const counts=table.get(row.kind)!;
    counts[row.status]=(counts[row.status]||0)+1;
  }
  return [...table];
});
function close(){box.value?.close();books.sheet=undefined;}
async function submit(){
  if(waiting.value)return;
  if(sheet.kind==="report"){close();return;}
  waiting.value=true;
  const ok=sheet.kind==="assign"?await books.organize("assign",{node:sheet.node,tags:tags.value}):
    deleting.value?await books.organize("delete",{id:label!.id}):
    await books.organize("tag",{id:label?.id,name:name.value,color:color.value});
  waiting.value=false;
  if(ok)close();else error.value=w.notice;
}
function locate(r:Row){
  close();void books.open(r.id,undefined,{offset:r.offset,length:r.line.length,line:r.line});
}
onMounted(async()=>{
  box.value?.showModal();
  if(sheet.kind==="report"){
    waiting.value=true;
    try{rows.value=await invoke<Row[]>("link_report",{epoch:w.book});}
    catch(e){error.value=String(e);}
    finally{waiting.value=false;}
  }
});
</script>
<template>
  <dialog id="organize" ref="box" @cancel.prevent="close">
    <div class="caption">{{sheet.kind==='report'?'链接检查':sheet.kind==='assign'?'编辑标签':deleting?'删除标签':label?'管理标签':'新建标签'}}
      <span class="spacer"/><button title="关闭" @click="close"><X/></button>
    </div>
    <form class="fileBody" @submit.prevent="submit">
      <template v-if="sheet.kind==='report'">
        <p class="hint">按已扫描的磁盘版本检查，点击记录定位原文。{{waiting?'检查中…':'共 '+rows.length+' 处'}}</p>
        <table v-if="rows.length"><thead><tr><th>类型</th><th v-for="s in ['成功','缺失','歧义','越界','不支持']" :key="s">{{s}}</th></tr></thead>
          <tbody><tr v-for="[kind,counts] in summary" :key="kind"><td>{{kind}}</td><td v-for="s in ['成功','缺失','歧义','越界','不支持']" :key="s">{{counts[s]||0}}</td></tr></tbody>
        </table>
        <div class="linkReview scroller">
          <button v-for="(r,i) in rows" :key="i" type="button" class="reportItem" @click="locate(r)">
            <span class="truncate">{{books.byId.get(r.id)?.path}} · {{r.offset+1}}</span>
            <small :class="{problem:r.status!=='成功'}">{{r.kind}} · {{r.status}} {{r.detail}}</small>
          </button>
        </div>
      </template>
      <template v-else-if="sheet.kind==='assign'">
        <p class="hint">{{books.byId.get(sheet.node)?.path}}</p>
        <div class="scroller labelChoices">
          <label v-for="t in books.prefs.tags" :key="t.id"><input type="checkbox" :value="t.id" v-model="tags"><Hash :style="{color:t.color}"/>{{t.name}}</label>
          <p v-if="!books.prefs.tags.length">请先用左栏标签旁的“＋”新建标签。</p>
        </div>
      </template>
      <p v-else-if="deleting && label">删除“{{label.name}}”并解除与 {{books.counts.get(label.id)||0}} 篇笔记的关联？笔记和附件都会保留。</p>
      <template v-else>
        <label class="field">名称<input v-model="name" autofocus required maxlength="100" placeholder="标签名称"></label>
        <label class="field">颜色<input type="color" v-model="color"></label>
      </template>
      <p class="problem" v-if="error">{{error}}</p>
      <div class="rowActions">
        <button v-if="label && !deleting" type="button" class="problem" @click="deleting=true">删除标签</button>
        <span class="spacer"/>
        <button v-if="sheet.kind!=='report'" type="button" @click="close">取消</button>
        <button :disabled="waiting" :class="deleting?'deleteConfirm':'primary'">{{sheet.kind==='report'?'完成':deleting?'确认删除':'保存'}}</button>
      </div>
    </form>
  </dialog>
</template>
