<script setup lang="ts">
import {ref} from "vue";
import {invoke} from "./persistence";

type Runtime={version:string|null;minimum:string;supported:boolean};
const props=defineProps<{epoch:string}>();
const result=ref<Runtime>(),busy=ref(false),failed=ref(false);
async function check(){
  if(busy.value)return;
  busy.value=true;
  failed.value=false;
  result.value=undefined;
  try{result.value=await invoke<Runtime>("git_runtime",{epoch:props.epoch});}
  catch{failed.value=true;}
  finally{busy.value=false;}
}
</script>
<template>
  <section id="gitRuntime" aria-label="Git 运行环境">
    <button :disabled="busy" @click="check">{{busy?"检查中…":"检查本机 Git"}}</button>
    <p v-if="failed||result" role="status">
      <template v-if="failed">请重新打开工作区后重试。本地保存不受影响。</template>
      <template v-else-if="result">
        {{result.version?"已检测到 Git "+result.version+"。":"未检测到系统级 Git。"}}
        <template v-if="!result.supported">请为所有用户安装或升级 Git for Windows 至 {{result.minimum}} 或更高版本，然后重新检查。本地保存不受影响。</template>
        <template v-else>版本符合要求。</template>
      </template>

    </p>
  </section>
</template>
<style scoped>
#gitRuntime{border-top:1px solid var(--line);margin-top:12px;padding-top:10px}
#syncPrefs #gitRuntime button{background:transparent;color:var(--muted);padding:0;font-size:12px;min-height:24px}
p{margin:5px 0;color:var(--muted);overflow-wrap:anywhere}
</style>
