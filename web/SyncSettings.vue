<script setup lang="ts">
import {ref} from "vue";
import WebDavSettings from "./WebDavSettings.vue";
import {useWorkspace} from "./workspace";
import {useBooks} from "./books";
import {useSyncPanel} from "./syncPanel";
import {invoke} from "./persistence";
import GitSettings from "./GitSettings.vue";
import GitRuntime from "./GitRuntime.vue";
defineEmits<{workspace:[]}>();
const b=useBooks(),sync=useSyncPanel(),w=useWorkspace();
const gitEditing=ref(false),davEditing=ref(false);
const target=ref(sync.info.endpoint),message=ref("");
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
    <div>当前工作区<strong>{{ b.current?.name || "单文件会话" }}</strong></div>
    <div v-if="!b.key||sync.endpoints.length">同步方式<strong>{{ sync.info.endpoint || "仅本地" }}</strong></div>
    <template v-if="!b.key">
      <p>同步尚未启用。请先打开笔记库，单独打开的文件不会参与同步。</p>
      <button @click="$emit('workspace')">打开工作区设置</button>
    </template>
    <template v-else-if="!sync.endpoints.length">
      <WebDavSettings @editing="davEditing=$event" v-show="!gitEditing" v-if="sync.info.endpoint!=='Git'" :key="w.book" :epoch="w.book!"/>
      <GitSettings v-show="!davEditing" @editing="gitEditing=$event" v-if="w.book&&sync.info.endpoint!=='WebDAV'" :key="'bind-'+w.book" :epoch="w.book"/>
      <GitRuntime v-if="w.book" :key="'git-'+w.book" :epoch="w.book"/>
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
    <template v-if="sync.endpoints.length||sync.info.endpoint==='WebDAV'||sync.info.endpoint==='Git'">
    <div v-if="sync.info.endpoint!=='Git'">最近成功<span>{{sync.info.last?new Date(sync.info.last).toLocaleString():"暂无"}}</span></div>
    <div>待处理<span>{{sync.info.pending===null?"未检查":sync.info.pending+" 项"}}</span></div>
    <div>上次错误<span>{{sync.info.error||"无"}}</span></div>
    <template v-if="sync.info.log.length">
      <button @click="save">导出脱敏诊断</button>
      <small>仅含阶段、数量与错误代码，不包含文件名和正文。</small>
    </template>
    <p role="status">{{message}}</p>
    </template>
  </section>
</template>
<style scoped>
#syncPrefs>div{display:flex;gap:14px;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--line)}
#syncPrefs span,#syncPrefs strong{max-width:65%;overflow-wrap:anywhere;text-align:right}
#syncPrefs button{color:var(--accent);padding:5px 9px;background:var(--soft);margin:6px 0}
</style>
