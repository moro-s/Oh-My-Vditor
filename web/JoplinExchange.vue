<script setup lang="ts">
import {onMounted,ref} from "vue";
import {FolderOpen,LockKeyhole,LockKeyholeOpen,X} from "@lucide/vue";
import {invoke} from "./persistence";
type Preview={token:string;notes:{path:string;tags:string[]}[];count:number;folders:number;resources:number;tags:number;warnings:string[];keys:string[];active:string};
const emit=defineEmits<{close:[]}>();
const dialog=ref<HTMLDialogElement>(), exporting=ref(false),busy=ref(false);
const preview=ref<Preview>(),error=ref(""),done=ref("");
const call=<T,>(action:string,data:object={})=>invoke<T>("exchange",{request:{action,...data}});
onMounted(()=>dialog.value!.showModal());
async function close(){
  if(busy.value)return;
  if(preview.value)await call("cancel").catch(()=>{});
  dialog.value?.close();
}
async function proceed(){
  if(busy.value)return;
  busy.value=true;
  error.value="";
  try{
    if(preview.value){
      const {token,active}=preview.value;
      preview.value=undefined;
      const result=await call<{path:string}|null>("commit",{token,active});
      if(result)done.value=result.path;
    }else{
      preview.value=await call<Preview|null>("preview",{export:exporting.value})??undefined;
    }
  }catch(e){error.value=String(e);}
  finally{busy.value=false;}
}
</script>

<template>
  <dialog ref="dialog" class="exchange" aria-label="Joplin 加密交换" @cancel.prevent="close" @close="emit('close')">
    <div class="caption">Joplin 加密交换<span class="spacer"/><button title="关闭" :disabled="busy" @click="close"><X/></button></div>
    <section>
      <template v-if="done">
        <strong>{{exporting?"加密副本已生成":"笔记已导入"}}</strong>
        <p>{{done}}</p>
        <p>{{exporting?"请用全新 Joplin 配置读取这个目录。":"可通过「文件 → 打开笔记库」打开这个目录。请保留其中的 .omv-joplin 映射资料。"}}</p>
      </template>
      <template v-else-if="preview">
        <strong>{{exporting?"加密导出":"解密导入"}}预览</strong>
        <p>{{preview.folders}} 个笔记本 · {{preview.count}} 篇笔记 · {{preview.resources}} 个附件 · {{preview.tags}} 个标签</p>
        <ul><li v-for="note in preview.notes" :key="note.path">{{note.path}}<small v-if="note.tags.length">{{note.tags.join(" · ")}}</small></li></ul>
        <small v-if="preview.count>preview.notes.length">仅列出前 100 篇</small>
        <details v-if="preview.warnings.length"><summary>保留失效引用（最多列出 50 处）</summary>
          <p v-for="(text,i) in preview.warnings" :key="i">{{text}}</p>
        </details>
        <label v-if="exporting">活动主密钥
          <select v-model="preview.active"><option v-for="key in preview.keys" :key="key" :value="key">{{key.slice(0,10)}}…</option></select>
        </label>
        <p>{{exporting?"将使用所选密钥重新加密整份副本。原目录保持不变。":"新目录会保存明文笔记和附件。打开笔记库后，草稿、历史、索引和备份也可能保留明文。"}}</p>
        <small>请在两分钟内确认。取消或关闭会清除本次授权。</small>
      </template>
      <template v-else>
        <div class="modes">
          <button v-for="mode in [false,true]" :key="String(mode)" :aria-pressed="mode===exporting" :disabled="busy" @click="exporting=mode;error=''">
            <component :is="mode?LockKeyhole:LockKeyholeOpen"/>{{mode?"加密导出":"解密导入"}}
          </button>
        </div>
        <p>{{exporting?"选择此前导入的「Joplin 笔记」目录。支持正文修改，请保留原有文件、目录、笔记头部及附件。":"选择含 info.json 的离线加密副本。请勿选择日常数据库或正在同步的目录。普通 Markdown 可直接作为笔记库打开。"}}</p>
        <small>适用 Joplin 原生加密 v1。只在 Windows 窗口输入主密码，本次操作结束后不保存。</small>
      </template>
      <p v-if="error" role="alert">{{error}}</p>
      <p v-if="busy" role="status">请按系统窗口提示操作，处理大附件需要一些时间…</p>
    </section>
    <div class="actions">
      <button :disabled="busy" @click="close">{{done?"完成":"取消"}}</button>
      <button v-if="!done" class="primary" :disabled="busy" @click="proceed"><FolderOpen/>{{preview?"选择空目录并确认":"选择副本并预览"}}</button>
    </div>
  </dialog>
</template>

<style scoped>
.exchange{width:min(510px,94vw);max-height:92vh;overflow-wrap:anywhere}
section{padding:20px 22px 6px}
section p{line-height:1.65;margin:12px 0}
small{display:block;color:var(--muted);line-height:1.65}
.modes{display:flex;padding:3px;background:var(--soft);border-radius:var(--radius)}
.modes button,.actions button{display:flex;gap:7px;align-items:center;justify-content:center;padding:8px 12px}
.modes button{flex:1;color:var(--muted)}
.modes [aria-pressed=true]{background:var(--panel);color:var(--accent)}
svg{width:16px;height:16px}
ul{padding:0;list-style:none;max-height:24vh;overflow:auto}
li{padding:6px 0;border-bottom:1px solid var(--line)}
label{display:flex;align-items:center;justify-content:space-between;margin-top:14px}
select{padding:6px 10px;background:var(--soft);border:1px solid var(--line);color:inherit}
summary{cursor:pointer;color:var(--accent)}
[role=alert]{color:var(--fg);background:var(--soft);padding:9px}
.actions{display:flex;justify-content:flex-end;gap:8px;padding:14px 22px 18px}
</style>
