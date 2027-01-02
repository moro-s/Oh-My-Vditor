<script setup lang="ts">
import SyncCredential from "./SyncCredential.vue";
import {watch,nextTick,onBeforeUnmount,onMounted,ref} from "vue";
import {invoke} from "./persistence";
import {useSyncPanel} from "./syncPanel";

const credential=ref<InstanceType<typeof SyncCredential>>();

const {epoch}=defineProps<{epoch:string}>();
const emit=defineEmits<{editing:[boolean];busy:[boolean];cancel:[]}>();
const sync=useSyncPanel();
const empty=()=>({endpoint:"",region:"us-east-1",bucket:"",prefix:"",virtual_host:true});
type State={target:ReturnType<typeof empty>|null;revision:string|null;identity:string|null;
  admitted:boolean;cleanup:boolean;ticket:string|null};
const state=ref<State>(),draft=ref(empty()),edit=ref(false),confirming=ref(false),busy=ref(false);
const feedback=ref<HTMLElement>();
const message=ref(""),ticket=ref("");
const messages:Record<string,string>={
  invalid:"请核对 HTTPS 服务地址、区域、桶和专用前缀。地址不含桶名、路径或认证信息。",
  path:"请填写相对前缀，去掉首尾斜杠。",credentials:"无法读取或保存 Windows 凭据。",
  secret:"请输入有效的 Secret Access Key，不能含空格或换行。",oss:"请核对 OSS 公网端点、区域和虚拟主机式寻址。",
  offline:"无法连接服务，请检查地址和网络。",timeout:"连接超时，请稍后重试。",auth:"身份验证失败，请核对访问密钥和区域。",
  temporary:"暂不支持临时会话凭据。",account:"访问密钥 ID 格式不正确。",
  denied:"无法访问该前缀，请检查凭据和列举权限。",missing:"找不到存储桶，请检查端点和桶名。",
  region:"服务返回的区域与配置不一致。",redirect:"已阻止跳转，请检查区域和 HTTPS 地址。",
  tls:"无法验证证书，请检查服务地址和证书。",incomplete:"对象清单不完整，请核对服务兼容性。",
  joplin:"发现 Joplin 同步数据，请使用独立前缀。",collision:"对象路径存在重名或大小写冲突。",
  stale:"验证已失效，请重新测试。",pending:"请先在同步窗口复核上次提交结果。",
  disconnect:"更换目标或身份前请先断开原绑定。",backend:"请先断开其他同步方式。",
  cancelled:"已取消，原配置未变。",unsafe:"条件请求未通过，保持只读。"
};
let request="",alive=true;
const call=(action:string,data:object={})=>invoke<State>("s3_settings",{epoch,command:{action,...data}});
function ossRegion(){
  if(draft.value.endpoint.includes("-internal."))return;
  return /^https:\/\/(?:s3\.)?oss-([a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*)\.aliyuncs\.com\/?$/.exec(draft.value.endpoint)?.[1];
}
function endpointChanged(){
  const region=ossRegion();
  if(region){
    draft.value.region="oss-"+region;
    draft.value.virtual_host=true;
  }
  message.value="";
}
function discard(){
  if(request)void call("discard",{request}).catch(()=>{});
  request=ticket.value="";
}
function reset(editing=false){
  discard();
  draft.value={...state.value?.target??empty()};
  message.value="";
  confirming.value=false;
  edit.value=editing;
  emit("editing",editing);
}
async function run(action:string){
  if(busy.value)return;
  busy.value=true;
  message.value="";
  try{
    if(action==="cleanup"){
      await invoke("webdav_settings",{epoch,command:{action:"cleanup"}});
      action="status";
    }
    if(action==="test"){
      const region=ossRegion();
      if(region&&(region!==draft.value.region.replace(/^oss-/,"")||!draft.value.virtual_host)){
        message.value="该 OSS 端点需要区域 oss-"+region+" 和虚拟主机式寻址。";
        return;
      }
      request=crypto.randomUUID();
    }
    const result=await call(action,action==="test"?{...credential.value!.read(),target:draft.value,request}:
      action==="save"?{ticket:ticket.value}:action==="status"?{}:{revision:state.value?.revision});
    if(!alive)return;
    if(action==="test"){
      if(!result.ticket){
        request="";
        message.value="清单可读。本次只读验证已结束，未保存绑定。";
        return;
      }
      ticket.value=result.ticket;
      message.value="清单可读，请在两分钟内确认保存。";
      return;
    }
    if(action==="save")request="";
    state.value=result;
    reset(action==="status"&&!result.revision);
    if((result.revision&&action!=="status")||action==="disconnect")await sync.connect(epoch,result.revision,false,!!result.revision);
    if(action==="save")message.value="已保存。点击「同步」比较已保存的文件。";
    if(action==="disconnect")message.value="已断开，笔记和远端对象保持不变。";
    if(action==="enable_compatible")message.value="已启用本次兼容同步。请先比较变更。";
    if(action==="read_only")message.value="已恢复只读比较。";
    if(action==="probe")message.value="条件写入检查通过，请重新比较。";
  }catch(e){
    if(action==="save")request="";
    discard();
    message.value=messages[String(e)]??"操作未完成，请检查连接和权限。";
    if(alive&&action!=="status"){
      try{
        const latest=await call("status");
        state.value=latest;
        if(latest.revision)await sync.connect(epoch,latest.revision,false,true);
      }catch{state.value=undefined;}
    }
  }finally{
    busy.value=false;
    if(alive&&message.value)void nextTick(()=>feedback.value?.scrollIntoView({block:"nearest"}));
  }
}
watch(busy,value=>emit("busy",value));
onMounted(()=>run("status"));
onBeforeUnmount(()=>{alive=false;discard();});
</script>
<template>
  <section id="s3" :aria-busy="busy">

    <template v-if="state">
      <fieldset :disabled="busy||sync.working">
        <template v-if="edit">
          <fieldset :disabled="!!ticket||!!state.target">
            <label>服务端点<input v-model.trim="draft.endpoint" @change="endpointChanged" placeholder="https://s3.us-east-1.amazonaws.com" spellcheck="false"></label>
            <label>区域<input v-model.trim="draft.region" spellcheck="false"></label>
            <label>存储桶<input v-model.trim="draft.bucket" placeholder="my-notes" spellcheck="false"></label>
            <label>专用前缀<input v-model.trim="draft.prefix" placeholder="notes/workspace" spellcheck="false"></label>
            <label>寻址方式<select v-model="draft.virtual_host">
              <option :value="true">虚拟主机式</option><option :value="false">路径式</option>
            </select></label>
          </fieldset>
          <SyncCredential :locked="!!ticket" ref="credential" s3 label="Secret Access Key"/>
          <p>请使用独立前缀，避开 Joplin 目录。仅支持长期密钥。</p>
          <div class="buttons"><button class="primary" v-if="ticket" @click="run('save')">确认保存绑定</button>
          <button v-else class="primary" :disabled="!draft.endpoint||!draft.bucket||!draft.prefix||!draft.region" @click="run('test')">测试连接</button>
          <button @click="reset();emit('cancel')">取消</button></div>
        </template>
        <template v-else-if="state.target">
          <div class="line">服务端点<span>{{state.target.endpoint}}</span></div>
          <div class="line">区域<span>{{state.target.region}} · {{state.target.virtual_host?"虚拟主机式":"路径式"}}</span></div>
          <div class="line">存储桶<span>{{state.target.bucket}}</span></div>
          <div class="line">专用前缀<span>{{state.target.prefix}}/</span></div>
          <div class="line">身份指纹<span>{{state.identity}}</span></div>
          <template v-if="confirming">
            <p>断开后移除本机凭据，保留两端文件和历史记录。再次绑定需要重新比较。</p>
            <button @click="run('disconnect')">确认断开</button><button @click="confirming=false">取消</button>
          </template>
          <template v-else>
            <p v-if="!state.admitted">{{sync.davWritable?"本次兼容同步已启用。":"当前只读，可为本次会话启用兼容同步。"}}写入前会复核并备份原内容。多端同时写入仍可能覆盖或删除新修改，请错开操作并独立备份。</p>
            <div class="buttons">
              <button class="primary" @click="sync.compare()">{{sync.davWritable?"比较变更":"只读比较"}}</button>
              <button v-if="sync.davWritable" @click="run('read_only')">恢复只读</button>
              <button v-else-if="!state.admitted" @click="run('enable_compatible')">启用兼容同步</button>
              <button v-else @click="run('probe')">检查写入能力</button>
              <button @click="reset(true)">更新凭据</button><button @click="confirming=true">断开绑定</button>
            </div>
          </template>
          <button v-if="state.cleanup" @click="run('cleanup')">清理已停用的同步凭据</button>
        </template>
      </fieldset>
    </template>
    <button v-if="!busy&&!state" @click="run('status')">重新读取</button>
    <p ref="feedback" role="status" v-if="busy||message">{{busy?"正在检查…":message}}</p>
  </section>
</template>
