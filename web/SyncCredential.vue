<script setup lang="ts">
import {onBeforeUnmount,ref} from "vue";
const {label,s3=false}=defineProps<{label:string;s3?:boolean;locked:boolean}>();
const id=ref<HTMLInputElement>(),password=ref<HTMLInputElement>();
function clear(){
  if(id.value)id.value.value="";
  if(password.value)password.value.value="";
}
// Keep the inputs local to this edit session, outside persisted drafts.
function read(){
  const secret=password.value!.value;
  const access_key_id=id.value?.value.trim();
  if(s3&&!access_key_id){id.value?.focus();throw "account";}
  if(!secret.trim()){password.value?.focus();throw "secret";}
  return s3?{access_key_id,secret}:{secret};
}
defineExpose({read});
onBeforeUnmount(clear);
</script>
<template>
  <label v-if="s3">Access Key ID<input ref="id" :readonly="locked" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="访问密钥 ID"></label>
  <label>{{label}}<input ref="password" :readonly="locked" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"
    :placeholder="s3?'私密访问密钥':'请输入'+label"></label>
  <small>测试不会保存凭据。确认保存后才写入 Windows 凭据库。</small>
</template>
