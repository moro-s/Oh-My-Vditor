<script setup lang="ts">
import {onBeforeUnmount,ref} from "vue";
const {label,s3=false}=defineProps<{label:string;s3?:boolean}>();
const id=ref<HTMLInputElement>(),password=ref<HTMLInputElement>();
function clear(){
  if(id.value)id.value.value="";
  if(password.value)password.value.value="";
}
// Read once, outside the reactive configuration and workspace stores.
function take(){
  const secret=password.value!.value;
  const access_key_id=id.value?.value.trim();
  clear();
  if(s3&&!access_key_id){id.value?.focus();throw "account";}
  if(!secret.trim()){password.value?.focus();throw "secret";}
  return s3?{access_key_id,secret}:{secret};
}
defineExpose({take});
onBeforeUnmount(clear);
</script>
<template>
  <label v-if="s3">Access Key ID<input ref="id" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="访问密钥 ID"></label>
  <label>{{label}}<input ref="password" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"
    :placeholder="s3?'私密访问密钥':'请输入'+label"></label>
  <small>测试时清空输入框，确认保存后才写入 Windows 凭据库。</small>
</template>
