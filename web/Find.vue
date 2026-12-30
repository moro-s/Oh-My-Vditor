<script setup lang="ts">
import { ref, nextTick, computed } from "vue";
import { useWorkspace } from "./workspace";
const w=useWorkspace();
const field=ref<HTMLInputElement>();
const dialog=ref<HTMLDialogElement>();
const replace=ref(false), exact=ref(false);
const query=ref(""), replacement=ref("");
const cursor=ref(0);
const text=computed(()=>w.active?.draft.source||"");
const hits=computed(()=>{
  if (!query.value) return [];
  const pattern=new RegExp(query.value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),exact.value?"gu":"giu");
  return [...text.value.matchAll(pattern)].map(m=>m.index);
});
async function show(withReplace:boolean) {
  if(!w.session()?.editor.ready) return;
  w.mode("sv");
  replace.value=withReplace;
  cursor.value=0;
  await nextTick();
  dialog.value?.showModal();
  field.value?.select();
}
function source() {return document.querySelector<HTMLTextAreaElement>("#editor textarea.vditor-sv")!;}
function select(step:number) {
  if (!hits.value.length) return;
  cursor.value=(cursor.value+step+hits.value.length)%hits.value.length;
  const start=hits.value[cursor.value];
  source().setSelectionRange(start,start+query.value.length);
}
const preview=computed(()=>{
  const start=hits.value[cursor.value];
  if(start===undefined) return;
  const end=start+query.value.length;
  return [text.value.slice(Math.max(0,start-36),start),text.value.slice(start,end),text.value.slice(end,end+36)];
});
function apply(all:boolean) {
  if(!hits.value.length) return;
  const el=source();
  const start=hits.value[cursor.value];
  if (all) {
    const pieces:string[]=[];
    let last=0;
    for(const index of hits.value) {
      pieces.push(el.value.slice(last,index),replacement.value);
      last=index+query.value.length;
    }
    el.value=pieces.join("")+el.value.slice(last);
  } else el.setRangeText(replacement.value,start,start+query.value.length,"end");
  el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertReplacementText"}));
  w.session()?.editor.refresh();
  cursor.value=Math.max(0,hits.value.findIndex(i=>i>=start+replacement.value.length));
  select(0);
}
// Native dialogs restore the previously focused control synchronously.
// The close event runs later and must not steal focus from a new target.
function restoreIfUnfocused() {
  if (!dialog.value?.open && document.activeElement===document.body) w.session()?.editor.restore();
}
defineExpose({show});
</script>
<template>
  <dialog ref="dialog" id="find" @close="restoreIfUnfocused">
    <div class="caption">{{ replace?'查找和替换':'查找' }} · Markdown 源码</div>
    <div class="fileBody">
      <label class="field">查找内容<input ref="field" v-model="query" @input="cursor=0" @keydown.enter.prevent="select($event.shiftKey?-1:1)"></label>
      <label v-if="replace" class="field">替换为<input v-model="replacement"></label>
      <label><input type="checkbox" v-model="exact" @change="cursor=0"> 区分大小写</label>
      <p aria-live="polite">{{ hits.length?cursor+1:0 }} / {{ hits.length }}</p>
      <p v-if="preview" class="snippet">{{ preview[0] }}<mark>{{ preview[1] }}</mark>{{ preview[2] }}</p>
      <div class="actions">
        <button @click="dialog?.close()">关闭</button>
        <button @click="select(-1)" :disabled="!hits.length">上一个</button>
        <button @click="select(1)" :disabled="!hits.length">下一个</button>
        <button v-if="replace" @click="apply(false)" :disabled="!hits.length">替换</button>
        <button v-if="replace" @click="apply(true)" :disabled="!hits.length" class="primary">全部替换</button>
        <button v-else class="primary" @click="select(0);dialog?.close()" :disabled="!hits.length">定位</button>
      </div>
    </div>
  </dialog>
</template>
