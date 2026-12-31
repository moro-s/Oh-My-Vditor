<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { FileText, Folder, RotateCcw, X } from "@lucide/vue";
import { useBooks, type Target } from "./books";
import { dirty, useWorkspace } from "./workspace";
import { invoke } from "./persistence";

const books=useBooks(), w=useWorkspace();
const modal=ref<HTMLDialogElement>(), field=ref<HTMLInputElement>();
const labels={note:"新建笔记",folder:"新建文件夹",move:"移动到文件夹",rename:"更名",delete:"删除",trash:"最近删除",restore:"恢复",repair:"修复引用"};
const kind=ref(books.operation!.kind);
const target=ref(books.operation!.target);
async function importTrash(){
  working.value=true;error.value="";
  try{
    await invoke("import_trash",{epoch:w.book});
    trash.value=await invoke("list_trash",{epoch:w.book});
  }catch(e){error.value=String(e);}
  finally{working.value=false;}
}
const trash=ref<(Target & {count:number})[]>([]);
const error=ref(""), name=ref(""), parent=ref(""), working=ref(false);
const folders=computed(()=>books.nodes.filter(n=>n.directory));
const creating=computed(()=>kind.value==="note" || kind.value==="folder");
const changes=computed(()=>w.notes.filter(n=>dirty(n)||n.failure||n.recovered||n.writing));
type Preview={token:string;from:string;to:string;files:number;folders:number};
const preview=ref<Preview & {uses:number;changes:[string,string,string][];issues:string[]}>();
const only=ref(false);
const affected=computed(()=>w.opened.filter(n=>n.relative && target.value &&
  (n.relative===target.value.path || n.relative.startsWith(target.value.path+"/"))));
function initialize(item?:Target){
  const path=item?.path||"";
  const parts=path.split("/");
  const leaf=parts.pop()!;
  const folder=creating.value?path:parts.join("/");
  parent.value=folder?(folders.value.find(n=>n.path===folder)?.id||"?"):"";
  name.value=creating.value?"":leaf;
  nextTick(()=>{field.value?.focus();field.value?.select();});
}
function restore(item:Target){
  kind.value="restore";
  target.value=item;
  error.value="";
  initialize(item);
}
function close(){
  if(working.value)return;
  modal.value?.close();
  books.operation=undefined;
}
async function submit(save=false){
  if(working.value || !w.book)return;
  working.value=true;
  error.value="";
  try{
    for(const n of w.notes) w.session(n)?.editor.refresh();
    await Promise.all(w.notes.map(n=>w.channel(n).settled()));
    if(save){
      for(const n of changes.value){
        if(n.recovered || n.conflict || n.draft.review || !await w.channel(n).flush("save"))
          throw Error(n.name+" · "+(n.failure || "请先核对内容并保存"));
      }
    }
    if(changes.value.length){preview.value=undefined;return;}
    const epoch=w.book;
    if(!preview.value){
      const change={kind:kind.value,source:creating.value?"":target.value!.id,parent:parent.value,name:name.value,selection:books.operation?.selection};
      only.value=false;
      preview.value=await invoke<NonNullable<typeof preview.value>>("plan_change",{epoch,change});
      if(!creating.value)return;
    }
    if(epoch!==w.book)throw Error("工作区已切换");
    w.busy=true;
    await books.apply(preview.value.token,kind.value,only.value);
    working.value=false;
    close();
  }catch(e){error.value=String(e);preview.value=undefined;}
  finally{w.busy=false;working.value=false;}
}
onMounted(async()=>{
  modal.value?.showModal();
  if(kind.value==="trash"){
    try{trash.value=await invoke("list_trash",{epoch:w.book});}
    catch(e){error.value=String(e);}
  }else{
    initialize(target.value);
    if(kind.value==="move" && books.operation?.destination){
      parent.value=books.operation.destination;
      await submit();
    }else if(kind.value==="delete" || kind.value==="repair")await submit();
  }
});
</script>

<template>
  <dialog id="change" ref="modal" @cancel.prevent="close">
    <div class="caption">{{labels[kind]}}<span class="spacer"/><button title="关闭" :disabled="working" @click="close"><X/></button></div>
    <form class="fileBody" @submit.prevent="submit()">
      <template v-if="kind==='trash'">
        <p class="hint" v-if="!trash.length && !error">暂无最近删除的项目</p>
        <button v-if="!trash.length && books.warnings.some(t=>t.startsWith('.omv ·'))" type="button" :disabled="working" @click="importTrash">核验本机迁入的回收记录</button>
        <button type="button" class="binRow" v-for="item in trash" :key="item.id" @click="restore(item)">
          <Folder v-if="item.directory"/><FileText v-else/><span>{{item.path}}</span><RotateCcw/>恢复
        </button>
      </template>
      <template v-else>
        <p class="context" v-if="target && !creating">{{target.path}}</p>
        <template v-if="preview && !creating">
          <p v-if="kind==='delete'">确认移入最近删除？将保留整个项目，包含 {{preview.folders}} 个文件夹和 {{preview.files}} 个文件。</p>
          <p v-else-if="kind!=='repair'">目标位置　{{preview.to}}</p>
          <p class="hint">影响 {{affected.length}} 个打开的标签页 · {{preview.changes.length}} 处引用变更</p>
          <p v-if="preview.uses">影响 {{preview.uses}} 个使用点<span v-if="preview.uses>preview.changes.length">，共享定义将一并修改</span></p>
          <div class="linkReview scroller">
            <p v-for="([path,old,next],i) in preview.changes" :key="i">{{path}}<br><code>{{old}}</code> → <code>{{next}}</code></p>
            <p v-for="(warning,i) in preview.issues" :key="'w'+i" class="problem">{{warning}}</p>
          </div>
          <label v-if="preview.issues.length"><input type="checkbox" v-model="only"> 已核对以上风险，仅{{labels[kind]}}，所有引用保持原文</label>
          <p v-for="n in affected" :key="n.id">{{n.relative}}</p>
        </template>
        <template v-else-if="kind!=='delete' && kind!=='repair'">
          <label v-if="kind!=='rename'" class="field">目标目录
            <select v-model="parent" :disabled="working">
              <option disabled value="?">原目录已缺失，请选择其他位置</option>
              <option value="">根目录</option>
              <option v-for="node in folders" :key="node.id" :value="node.id">{{node.path}}</option>
            </select>
          </label>
          <label class="field">名称<input v-model="name" ref="field" :disabled="working" :placeholder="kind==='note'?'自动补全 .md 扩展名':'输入名称'"/></label>
        </template>
        <p v-if="changes.length" class="problem">请先保存待处理笔记，或取消后逐项核对。{{changes.map(n=>n.name).join("、")}}</p>
      </template>
      <p v-if="error" class="problem" role="alert">{{error}}</p>
      <div class="actions">
        <button type="button" :disabled="working" @click="close">{{kind==='trash'?'关闭':'取消'}}</button>
        <button type="button" v-if="preview && kind!=='delete' && kind!=='repair' && !creating" @click="preview=undefined" :disabled="working">返回修改</button>
        <button type="button" v-if="changes.length && kind!=='trash'" class="primary" @click="submit(true)" :disabled="working">保存后继续</button>
        <button v-else-if="kind!=='trash'" class="primary" :class="{remove:kind==='delete' && preview}"
          :disabled="working || (!!preview?.issues.length && !only) || (parent==='?' && kind!=='delete')">{{working?'处理中…':creating?'创建':preview?'确认'+labels[kind]:'预览'}}</button>
      </div>
    </form>
  </dialog>
</template>
