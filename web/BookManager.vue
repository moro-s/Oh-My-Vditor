<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { FolderOpen, FolderPlus, Pencil, Trash2 } from "@lucide/vue";
import { useBooks, type Operation, type Workspace } from "./books";
import { useWorkspace } from "./workspace";

const props=defineProps<{create:boolean}>();
const emit=defineEmits<{dismiss:[]}>();
const w=useWorkspace(),books=useBooks();
const editing=ref<Operation>();
const target=ref<Workspace>();
const name=ref("");
const field=ref<HTMLInputElement>();
const valid=computed(()=>!!name.value.trim() && name.value.trim().length<=100);
function begin(action:Operation,entry?:Workspace) {
  editing.value=action;
  target.value=entry;
  name.value=entry?.name || "";
  nextTick(()=>field.value?.select());
}
if(props.create) begin("create");
async function execute(action:Operation,entry?:Workspace){
  if(w.busy) return;
  const value=name.value.trim();
  editing.value=undefined;
  emit("dismiss");
  await nextTick();
  await books.run(action,entry?.key,value);
}
</script>

<template>
  <div class="bookManager">
    <template v-if="editing">
      <strong>{{editing==="create"?"新建工作区":editing==="remove"?"移除工作区":"修改显示名称"}}</strong>
      <p v-if="target">{{target.name}} · {{target.path}}</p>
      <p v-if="editing==='remove'">仅移除本机记录并撤销授权，保留磁盘文件、历史和草稿。</p>
      <template v-else>
        <label class="field">工作区名称<input ref="field" v-model="name" maxlength="100" @keydown.enter.prevent="valid && execute(editing,target)"/></label>
        <p class="hint">{{editing==='create'?'下一步选择已有文件夹，或在系统窗口中新建文件夹。':'显示名称不会改变磁盘目录。'}}</p>
      </template>
      <div class="bookButtons"><button @click="editing=undefined">取消</button>
        <button class="primary" :disabled="editing!=='remove' && !valid" @click="execute(editing,target)">
          {{editing==="create"?"选择目录":editing==="remove"?"确认移除":"保存名称"}}</button>
      </div>
    </template>
    <template v-else>
      <div class="bookButtons">
        <button class="primary" @click="execute('choose')"><FolderOpen/>打开笔记库</button>
        <button @click="begin('create')"><FolderPlus/>新建工作区</button>
      </div>
      <label class="restoreBook"><input type="checkbox" v-model="w.options.restoreWorkspace">启动时恢复上次工作区</label>
      <p class="hint">库内编辑会写回原文件。关闭后返回本次会话。标签页恢复可在“保存与恢复”设置。</p>
      <div class="bookButtons" v-if="w.book">
        <button @click="execute('refresh')">重新扫描</button>
        <button @click="execute('close')">关闭笔记库</button>
      </div>
      <p class="problem" v-if="books.problem">{{books.problem}}</p>
      <strong v-if="books.list.length">最近工作区</strong>
      <div v-for="entry in books.list" :key="entry.key" class="workspaceRow">
        <button class="workspaceName" :title="entry.path" :class="{active:entry.key===books.key}" @click="execute('switch',entry)">
          <span>{{entry.name}}</span><small class="workspacePath"><bdi dir="ltr">{{entry.path}}</bdi></small>
        </button>
        <button class="tool" title="修改显示名称" @click="begin('rename',entry)"><Pencil/></button>
        <button class="tool" title="移除工作区" @click="begin('remove',entry)"><Trash2/></button>
      </div>
    </template>
  </div>
</template>
