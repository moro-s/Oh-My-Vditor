<script setup lang="ts">
import {ref,watch} from "vue";
import WebDavSettings from "./WebDavSettings.vue";
import {useWorkspace} from "./workspace";
import {useBooks} from "./books";
import {useSyncPanel} from "./syncPanel";
import {invoke} from "./persistence";
import GitRuntime from "./GitRuntime.vue";
import SyncMethod from "./SyncMethod.vue";
import GitSettings from "./GitSettings.vue";
import S3Settings from "./S3Settings.vue";
import {Folder} from "@lucide/vue";
defineEmits<{workspace:[]}>();
const b=useBooks(),sync=useSyncPanel(),w=useWorkspace();
const method=ref<""|"WebDAV"|"Git"|"S3">("");
const editing=ref(false),busy=ref(false),cleanup=ref(false);
async function retained(action:"status"|"cleanup"){
  const epoch=w.book;
  if(!epoch||sync.endpoints.length||sync.info.endpoint)return;
  try{
    const state=await invoke<{cleanup:boolean;revision:string|null;git:boolean;s3:boolean}>("webdav_settings",{epoch,command:{action}});
    if(epoch!==w.book)return;
    cleanup.value=state.cleanup;
    if((state.git||state.revision)&&!sync.info.endpoint)await sync.connect(epoch,state.revision,state.git,state.s3);
  }catch{message.value="未能读取同步设置，请重新打开设置。";}
}
const target=ref(sync.info.endpoint),message=ref("");
watch([()=>w.book,()=>sync.info.endpoint],([,value])=>{
  method.value=value==="WebDAV"||value==="Git"||value==="S3"?value:"";
  editing.value=false;
  busy.value=false;
  cleanup.value=false;
  if(!value)void retained("status");
},{immediate:true});
function cancel(){
  if(!sync.info.endpoint)method.value="";
  editing.value=false;
}
watch(method,()=>{editing.value=false;message.value=""});
async function change(){
  const success=await sync.bind(target.value);
  message.value=success?(target.value?"已切换，请重新比较":"已断开，原文件保持不变"):"请先结束当前任务再重试";
}
async function save(){
  const text="# 同步诊断\n\n```json\n"+JSON.stringify(sync.info.log,null,2)+"\n```\n";
  try{message.value=await invoke("save_copy",{text,bind:false})?"已导出诊断":"已取消导出";}
  catch{message.value="导出失败，请选择新的文件名";}
}
</script>
<template>
  <section class="savePrefs" id="syncPrefs">
    <div class="workspaceSummary">
      <Folder aria-hidden="true"/>
      <strong :title="b.current?.name">{{ b.current?.name || "单文件会话" }}</strong>
      <span>{{sync.info.endpoint?sync.status:"当前工作区"}}</span>
    </div>
    <template v-if="!b.key">
      <p>同步尚未启用。请先打开笔记库，单独打开的文件不会参与同步。</p>
      <button @click="$emit('workspace')">打开工作区设置</button>
    </template>
    <template v-else-if="!sync.endpoints.length">
      <SyncMethod v-model="method" :bound="!!sync.info.endpoint" :busy="busy||sync.working"/>
      <button v-if="!method&&cleanup" @click="retained('cleanup')">清理已停用的同步凭据</button>
      <p v-if="!method&&message" role="status">{{message}}</p>
      <section v-if="w.book&&method" class="methods" :class="{editing:editing||!sync.info.endpoint}" aria-label="连接配置">
        <component :is="{WebDAV:WebDavSettings,Git:GitSettings,S3:S3Settings}[method]" :key="w.book+method" :epoch="w.book"
          @editing="editing=$event" @busy="busy=$event" @cancel="cancel"/>
        <GitRuntime v-if="method==='Git'" :epoch="w.book"/>
      </section>
    </template>
    <template v-else>
      <label>选择后端<select v-model="target" :disabled="sync.working" @change="message=''">
        <option value="">仅本地</option><option v-for="name in sync.endpoints" :key="name">{{ name }}</option>
      </select></label>
      <template v-if="target!==sync.info.endpoint">
        <p>旧记录和未完成任务将隔离保留。切回原端点也需重新比较，不会沿用之前的删除计划。</p>
        <button :disabled="sync.working" @click="change">{{target?"确认切换":"断开绑定"}}</button>
      </template>
    </template>
    <section v-if="!editing&&(sync.endpoints.length||sync.info.endpoint)" class="syncStatus">
    <div>最近成功<span>{{sync.info.last?new Date(sync.info.last).toLocaleString():"暂无"}}</span></div>
    <div>待处理<span>{{sync.info.pending===null?"未检查":sync.info.pending+" 项"}}</span></div>
    <div>上次错误<span>{{sync.info.error||"无"}}</span></div>
    <template v-if="sync.info.log.length">
      <button @click="save">导出脱敏诊断</button>
      <small>仅含阶段、数量与错误代码，不包含文件名和正文。</small>
    </template>
    <p v-if="message" role="status">{{message}}</p>
    </section>
  </section>
</template>
<style>
.preferences #content:has(#syncPrefs){height:min(628px,76vh)}
.denseUI .preferences #content:has(#syncPrefs){height:min(564px,76vh)}
#syncPrefs{padding:0;overflow:visible;min-width:0;overflow-wrap:anywhere}
#syncPrefs .workspaceSummary{display:flex;align-items:center;gap:9px;background:var(--soft);padding:10px 12px;border-radius:var(--radius)}
#syncPrefs .workspaceSummary strong{min-width:0;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
#syncPrefs .workspaceSummary svg{width:16px;height:16px;color:var(--muted)}
#syncPrefs .workspaceSummary span{display:flex;align-items:center;gap:5px;margin-left:auto;color:var(--muted);white-space:nowrap;font-size:12px}
#syncPrefs .workspaceSummary{margin-bottom:10px}
#syncPrefs .methods{margin-top:10px}
#syncPrefs .methods.editing label{min-height:32px}
#syncPrefs .methods.editing p{font-size:12px;margin:5px 0}
#syncPrefs .methods.editing .buttons{padding-bottom:3px}
#syncPrefs .methods.editing .buttons button.primary{color:var(--ink);background:var(--button)}
#syncPrefs fieldset{padding:0;border:0;margin:0;min-width:0}
#syncPrefs .line,#syncPrefs .syncStatus>div{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:6px 0}
#syncPrefs .line span,#syncPrefs .syncStatus>div span{max-width:70%;text-align:right;overflow-wrap:anywhere;color:var(--muted)}
#syncPrefs .syncStatus{border-top:1px solid var(--line);margin-top:16px;padding-top:10px}
#syncPrefs .methods label:not(:has(input[type=checkbox])){display:grid;grid-template-columns:6em minmax(0,1fr);align-items:center;margin-bottom:6px}
@media(min-width:701px){
  #syncPrefs:has(#s3) .syncPicker,#syncPrefs .methods #s3 label{grid-template-columns:10em minmax(0,1fr)}
}
#syncPrefs .methods label:has(input[type=checkbox]){justify-content:flex-start}
#syncPrefs .methods input[type=checkbox]{width:16px;height:16px;flex-shrink:0}
#content #syncPrefs .methods :is(input:not([type=checkbox]),select){width:100%;box-sizing:border-box;min-width:0;background:var(--soft);color:inherit;border:1px solid var(--line);padding:6px 9px;border-radius:5px}
#syncPrefs .buttons,#gitSettings>fieldset>div:not(.line){display:flex;flex-wrap:wrap;gap:7px;margin-top:10px;align-items:center}
#syncPrefs button:where(:not(#gitPreview *)){background:var(--soft);color:var(--accent);padding:6px 10px;font-size:13px;min-height:30px}
#syncPrefs button.primary{background:var(--button);color:var(--ink);font-weight:600}
#syncPrefs button:disabled{opacity:.55}
#syncPrefs button:enabled:hover{filter:brightness(1.09)}
#syncPrefs p[role=status]:not(:empty){font-size:12px;color:var(--accent)}
#syncPrefs .methods fieldset>button+button{margin-left:6px}
.denseUI #syncPrefs .methods label{min-height:28px;margin-bottom:4px}
.denseUI #content #syncPrefs .methods :is(input:not([type=checkbox]),select){padding-block:4px}
.denseUI #syncPrefs .workspaceSummary{padding-block:6px}
.denseUI #syncPrefs .methods,.denseUI #syncPrefs .methods .buttons{margin-top:6px}
.denseUI #syncPrefs .line,.denseUI #syncPrefs .syncStatus>div{padding:4px 0}
@media(max-width:700px){
  #syncPrefs .methods label:not(:has(input[type=checkbox])){grid-template-columns:minmax(0,1fr);gap:4px}
}
</style>
