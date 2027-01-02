<script setup lang="ts">
import {Server,GitBranch,Cloud,HardDrive,ChevronDown} from "@lucide/vue";
const icons={"":HardDrive,WebDAV:Server,Git:GitBranch,S3:Cloud};
const method=defineModel<keyof typeof icons>({required:true});
defineProps<{bound:boolean;busy:boolean}>();
</script>
<template>
  <label class="syncPicker">
    同步方式
    <span>
      <component :is="icons[method]" aria-hidden="true"/>
      <select id="syncMethod" aria-label="同步方式" v-model="method" :disabled="bound||busy"
        :title="bound?'更换同步方式前，请先断开当前绑定。':undefined">
        <option value="">仅本地</option>
        <option value="WebDAV">WebDAV</option>
        <option value="Git">Git</option>
        <option value="S3">S3 兼容存储</option>
      </select>
      <ChevronDown v-if="!bound" aria-hidden="true"/>
    </span>
  </label>
  <p v-if="bound" class="note">更换同步方式前，请先断开当前绑定。</p>
  <p v-else-if="!method" class="note">笔记仅保存在本机。每个工作区可以选择一种同步方式，确认绑定后生效。</p>
</template>
<style scoped>
.syncPicker{display:grid;grid-template-columns:6em minmax(0,1fr)}
.syncPicker span{position:relative;display:flex;align-items:center}
.syncPicker svg{pointer-events:none;position:absolute;width:16px;height:16px;left:10px;color:var(--accent)}
.syncPicker svg:last-child{left:auto;right:10px;color:var(--muted)}
#content .savePrefs #syncMethod{width:100%;padding:7px 34px;appearance:none;min-width:0;background:var(--soft);border:1px solid var(--line);color:var(--fg);cursor:pointer}
#content .savePrefs #syncMethod:disabled{cursor:default;opacity:1}
#syncPrefs .note{font-size:12px;margin:6px 0 0}
</style>
