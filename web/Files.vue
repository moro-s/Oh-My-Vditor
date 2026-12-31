<script setup lang="ts">
import { ref, watch, nextTick, computed } from "vue";
import { X, History, FileText } from "@lucide/vue";
import { useWorkspace, dirty, type FileData, type Note } from "./workspace";
import { scoped, invoke, replaceBuffer, type Version } from "./persistence";
import Find from "./Find.vue";
import { unpack, encode, mixed } from "./markdown.js";

const w=useWorkspace();
const confirm=window.confirm.bind(window);
const dialog=ref<HTMLDialogElement>();
const closeDialog=ref<HTMLDialogElement>();
const kind=ref("");
const error=ref("");
const processing=ref(false);
const versions=ref<Version[]>([]);
const selected=ref<Version>();
const disk=ref<string>();
const merged=ref("");
const find=ref<InstanceType<typeof Find>>();
const current=computed(()=>w.active);
const fmt=(time:number)=>new Date(time).toLocaleString();

watch(()=>w.closing, list=>{
  if(list.length) closeDialog.value?.showModal();
  else closeDialog.value?.close();
});
async function resolve(n:Note, action:"save"|"saveAs"|"discard"|"checkpoint") {
  if(processing.value) return;
  if(action==="discard" && !confirm("放弃“"+n.name+"”的未保存修改并清除对应草稿？")) return;
  processing.value=true;
  try {
    const success=await w.channel(n).flush(action);
    if(action==="saveAs" && n.node && success){
      w.closeError="已另存副本。原笔记仍有待处理的修改，请选择保存、保留草稿或放弃。";
      return;
    }
    if(!success) {
      w.closeError=n.failure || (n.draft.review?"请先核对格式或另存为新文件":"保存已取消");
      return;
    }
    if(action==="checkpoint" && n.checkpoint!==n.draft.text) {
      w.closeError="未能保留最新草稿，请另存为";
      return;
    }
    if(action==="checkpoint" && !w.quitting) n.retained=true;
    w.closeError="";
    if(w.closing.length===1) await w.finishClose();
    else {
      if(!w.quitting && !w.switching) w.detach(n);
      w.closing=w.closing.filter(item=>item!==n);
    }
  } finally {processing.value=false;}
}
async function perform(task:()=>Promise<void>) {
  if(processing.value) return;
  error.value="";
  processing.value=true;
  try {await task();}
  catch(e){error.value=String(e);}
  finally {processing.value=false;}
}
async function show(title:string) {
  if(title==="查找"||title==="替换") {find.value?.show(title==="替换");return;}
  kind.value=title;
  disk.value=undefined;
  selected.value=undefined;
  versions.value=[];
  dialog.value?.showModal();
  await perform(async()=>{
    const n=w.active;
    if(n) await w.channel(n).settled();
    const lib=await w.catalog();
    if(title==="恢复草稿") {
      versions.value=lib.drafts;
      error.value=lib.warnings.join("，");
    } else if(title==="历史版本" && n) {
      versions.value=await scoped<Version[]>(w.book,"history",{key:n.key});
    } else if(title==="比较磁盘版本" && n) {
      merged.value=unpack(n.draft.text).source;
      if(!n.handle) throw Error(n.failure||"尚无文件路径");
      disk.value=await scoped<string>(w.book,"disk_version",{node:n.node,handle:n.handle});
    }
    selected.value=versions.value[0];
  });
}
function dismiss() {
  dialog.value?.close();
  nextTick(()=>w.session()?.editor.restore());
}
function closeCancelled() {
  if(processing.value) return;
  w.cancelClose();
  nextTick(()=>w.session()?.editor.restore());
}
function restore(v:Version) {
  return perform(async()=>{
    const draft=kind.value==="恢复草稿";
    const key=v.document||v.key;
    let n=draft ? w.notes.find(item=>item.key===key) : w.active;
    let file:FileData|undefined;
    if(!n && w.library?.recent.some(r=>r.key===key)) {
      try {file=await w.recent(key);}
      catch { /* Recover unbound if the original is missing or no longer authorized. */ }
    }
    if(w.book && !n && !file) throw Error("原笔记已不在库中，请先恢复文件或复制草稿到本次会话");
    if(n) {
      w.channel(n).cancel();
      await w.channel(n).settled();
      if(dirty(n) && n.draft.text!==v.text) {
        w.channel(n).changed();
        throw Error("请先保存当前修改，再恢复其他版本");
      }
    }
    // Finish all awaits before adding a tab. Otherwise an empty editor can
    // finish mounting while a second instance is being seeded from the draft.
    const base=n?.saved ?? file?.text ?? "";
    const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(base));
    if(!n) n=w.add(file ?? {key,name:v.name,text:"",images:{}});
    n.deleted=false;
    if(!w.folders.includes(n.folder)) w.folders.push(n.folder);
    w.select(n);
    n.recovered=true;
    if(draft) {
      n.draftKey=v.key;
      n.checkpoint=v.text;
      n.stamp=v.time;
      n.conflict=!!n.handle && n.saved!==v.text && btoa(String.fromCharCode(...new Uint8Array(hash)))!==v.base;
      if(n.conflict) n.failure="磁盘内容在恢复前已改变，请比较后合并或另存";
    }
    replaceBuffer(n,v.text,v.review);
    if(!draft) await w.channel(n).flush("checkpoint");
    w.notice=n.handle ? "已恢复到编辑区，请确认后保存" : "草稿未绑定原件，请另存为新文件";
    dismiss();
  });
}
function remove(v:Version) {
  if(!confirm("永久丢弃这份恢复草稿？磁盘原件不受影响。")) return;
  return perform(async()=>{
    const live=w.notes.find(n=>n.draftKey===v.key);
    if(live && dirty(live)) throw Error("该草稿仍在编辑，请通过关闭标签处理");
    await scoped(w.book,"discard_draft",{key:v.key});
    if(live) {
      live.checkpoint=undefined;
      live.stamp=0;
      live.recovered=false;
    }
    versions.value=(await w.catalog()).drafts;
    selected.value=versions.value[0];
  });
}
async function reconcile(action:"reload"|"merge"|"saveAs") {
  await perform(async()=>{
    const n=w.active!;
    if(action==="saveAs") {
      if(await w.channel(n).flush("saveAs")) dismiss();
      else error.value=n.failure;
      return;
    }
    if(action==="reload" && !confirm("重新加载将放弃当前缓冲和对应草稿，确定继续？")) return;
    if(action==="merge" && n.draft.review) throw Error("格式有重排风险，请先另存为新文件");
    w.channel(n).cancel();
    await w.channel(n).settled();
    const doc=unpack(disk.value!);
    if(action==="merge" && mixed(doc) && doc.source.split("\n").length!==merged.value.split("\n").length)
      throw Error("混合换行无法安全映射，请另存本地稿");
    const file=await scoped<FileData>(w.book,"reload_document",{node:n.node,handle:n.handle,expected:disk.value});
    if(w.book)w.savedRevision++;
    const local=action==="merge"?encode(doc,merged.value):file.text;
    Object.assign(n,file,{saved:file.text,failure:"",recovered:action==="merge",conflict:false});
    replaceBuffer(n,local);
    if(action==="merge") {
      if(!await w.channel(n).flush("save")) {error.value=n.failure;return;}
    } else await w.channel(n).flush("discard");
    dismiss();
  });
}
defineExpose({show});
</script>

<template>
  <Find ref="find"/>
  <dialog ref="closeDialog" id="pending" aria-label="未保存的修改" @cancel.prevent="closeCancelled">
    <div class="caption">{{ w.switching?'切换工作区前处理未保存的修改':w.quitting?'退出前处理未保存的修改':'关闭前处理未保存的修改' }}</div>
    <div class="fileBody">
      <div v-for="n in w.closing" :key="n.id" class="pendingRow">
        <strong>{{ n.name }}</strong>
        <p>{{ n.failure || (n.draft.review?'部分格式可能重排，请核对源码。':'保留草稿后，可以从“文件 → 恢复草稿”找回修改。') }}</p>
        <div class="actions">
          <button :disabled="processing" @click="resolve(n,'discard')">放弃修改</button>
          <button :disabled="processing" @click="resolve(n,'checkpoint')">保留草稿</button>
          <button v-if="n.handle" :disabled="processing" @click="resolve(n,'saveAs')">{{ n.node?'另存副本':'另存为' }}</button>
          <button class="primary" :disabled="processing" @click="resolve(n,'save')">保存</button>
        </div>
      </div>
      <p class="problem" v-if="w.closeError">{{ w.closeError }}</p>
      <div class="actions"><button :disabled="processing" @click="closeCancelled">取消</button></div>
    </div>
  </dialog>
  <dialog ref="dialog" id="files" :aria-label="kind" @cancel.prevent="!processing && dismiss()">
    <div class="caption"><History/>{{ kind }}<span class="spacer"></span>
      <button :disabled="processing" title="关闭" @click="dismiss"><X/></button></div>
    <div class="fileBody">
      <p v-if="error" class="problem" role="alert">{{ error }}</p>
      <fieldset :disabled="processing">
        <template v-if="kind==='最近打开'">
          <div v-for="r in w.library?.recent" :key="r.key" class="recentRow">
            <button @click="perform(async()=>{ if(await w.reopen(r.key)) dismiss(); else error=w.notice; })">
              <FileText/>{{ r.name }}<small>{{ r.folder }}</small>
            </button>
            <button v-if="!w.book" @click="perform(async()=>{await invoke('forget_recent',{key:r.key});await w.catalog()})">移除</button>
          </div>
          <p v-if="!w.library?.recent.length">暂无最近打开的文件</p>
        </template>
        <template v-else-if="kind==='比较磁盘版本'">
          <p>检查两份内容。可以编辑右侧文本，确认合并后将重新核对磁盘并保存。</p>
          <div class="compareFiles">
            <label>磁盘版本<textarea readonly :value="disk ?? '无法读取'"/></label>
            <label>本地修改<textarea v-model="merged" :readonly="disk===undefined"/></label>
          </div>
          <div class="actions">
            <button @click="reconcile('saveAs')">另存本地稿</button>
            <button :disabled="disk===undefined" @click="reconcile('reload')">重新加载</button>
            <button class="primary" :disabled="disk===undefined" @click="reconcile('merge')">确认合并并保存</button>
          </div>
        </template>
        <template v-else>
          <div v-if="selected" class="versions">
            <div class="scroller">
              <button v-for="v in versions" :key="v.key+v.time" :class="{chosen:selected===v}" @click="selected=v">
                {{ v.name }}<small>{{ fmt(v.time) }}</small>
              </button>
            </div>
            <textarea readonly aria-label="快照预览" :value="selected.text"/>
          </div>
          <p v-else>暂无可用的{{ kind }}</p>
          <p class="hint">恢复后先在编辑区核对，再手动保存。恢复目录占用 {{ Math.ceil((w.library?.bytes || 0)/1024) }} KB。</p>
          <div v-if="selected" class="actions">
            <button v-if="kind==='恢复草稿'" @click="remove(selected)">丢弃草稿</button>
            <button v-else @click="perform(async()=>{if(confirm('清除当前文件全部历史版本？')){await scoped(w.book,'clear_history',{key:current?.key});dismiss()}})">清除历史</button>
            <button @click="dismiss">稍后处理</button>
            <button class="primary" @click="restore(selected)">恢复到编辑区</button>
          </div>
        </template>
      </fieldset>
    </div>
  </dialog>
</template>
