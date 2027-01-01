<script setup lang="ts">
import {nextTick,onBeforeUnmount,onMounted,reactive,ref} from "vue";
import {invoke} from "./persistence";
import {useSyncPanel} from "./syncPanel";

type Draft={service:string;directory:string;account:string};
type State={read_only:boolean;draft:Draft|null;revision:string|null;cleanup:boolean;ticket:string|null};
const messages:Record<string,string>={
  invalid:"请使用 HTTPS，填写独立的相对目录和账号。地址不能包含认证信息、查询或片段。",
  tls:"证书未受信、已过期或与主机名不符。请核对服务地址和证书。",
  redirect:"服务要求跳转，已停止。请核实最终的 HTTPS 地址后重新输入。",
  auth:"账号或应用密码未通过认证。",denied:"服务器拒绝访问该目录，请检查权限。",
  missing:"找不到远端目录，请先在服务器创建。",file:"目标是文件，请改用目录。",
  credentials:"无法使用 Windows 凭据。请检查系统凭据服务或重新输入应用密码。",
  empty:"未收到应用密码，请在 Windows 密码框输入后再确定。",
  account:"账号发生变化，请先在设置中修改账号。",local:"无法读写本机绑定记录，请检查权限和备份。",
  stale:"工作区或测试结果已变化，请重新打开设置并测试。",busy:"正在处理其他请求，请稍后重试。",
  timeout:"连接超时，请稍后重试。",offline:"无法连接服务，请检查地址和网络。",
  cancelled:"已取消，原配置未变。",unsupported:"该地址不支持 WebDAV 目录检查。",
  response:"无法确认目录，请核对 WebDAV 服务地址和权限。"
};
const {epoch}=defineProps<{epoch:string}>();
const sync=useSyncPanel();
const empty=()=>({service:"",directory:"",account:""});
const draft=reactive<Draft>(empty()),state=ref<State>();
const busy=ref(false),message=ref(""),failed=ref(false),edit=ref(false);
const remove=ref(true),confirming=ref(false),ticket=ref("");
const feedback=ref<HTMLElement>();
let request="",alive=true;
const call=(action:string,args:object={})=>invoke<State>("webdav_settings",{epoch,command:{action,...args}});
function apply(data:State){
  state.value=data;
  sync.davBound=!!data.revision;
  Object.assign(draft,data.draft??empty());
}
function discard(){
  if(request)void call("discard",{request}).catch(()=>{});
  request=ticket.value="";
}
function reset(){
  discard();
  Object.assign(draft,state.value?.draft??empty());
  confirming.value=edit.value=failed.value=false;
  message.value="";
}
async function run(action:string){
  if(busy.value)return;
  busy.value=true;
  failed.value=false;
  message.value="";
  try{
    const revision=state.value?.revision;
    if(action==="test"||action==="recheck")request=crypto.randomUUID();
    const data=await call(action,action==="test"?{draft,request}:action==="recheck"?{revision,request}:
      action==="save"?{ticket:ticket.value}:action==="disconnect"?{revision,remove:remove.value}:{});
    if(!alive)return;
    const readable=data.read_only?"服务器报告该账号为只读。":"目录可读，写入权限未验证。";
    if(action==="test"){
      ticket.value=data.ticket!;
      message.value=readable+"请在两分钟内确认保存。";
    }else{
      apply(data);
      reset();
      if(action==="save")message.value="已绑定。笔记仍只保存在本机。";
      if(action==="recheck")message.value=readable;
      if(action==="disconnect")message.value="已断开，本地与远端文件保持不变。";
      if(action==="cleanup")message.value=data.cleanup?"仍有凭据无法移除，请重试。":"已移除旧凭据。";
      if(data.cleanup&&(action==="save"||action==="disconnect"&&remove.value))
        message.value+=" 原凭据未能移除，请重试。";
    }
  }catch(error){
    failed.value=error!=="cancelled";
    message.value=messages[String(error)]??"操作未完成，请稍后重试。";
    discard();
    if(["disconnect","save","cleanup"].includes(action)){
      try{const latest=await call("status");if(alive)apply(latest);}catch{state.value=undefined;}
    }
  }finally{
    busy.value=false;
    if(alive&&message.value)void nextTick(()=>feedback.value?.scrollIntoView({block:"nearest"}));
  }
}
onMounted(()=>run("status"));
onBeforeUnmount(()=>{alive=false;discard();});
</script>

<template>
  <section id="dav" :aria-busy="busy">
    <div class="line">同步方式<strong>{{edit?"WebDAV":state ? state.draft ? "WebDAV · 已绑定" : "仅本地" : "未读取"}}</strong></div>
    <template v-if="state">
      <p>请指定已有的独立目录。目前只检查连接，不上传笔记。</p>
      <fieldset :disabled="busy">
        <template v-if="edit">
          <label>服务地址<input v-model="draft.service" :disabled="!!ticket" placeholder="https://dav.example.com" autocomplete="off" spellcheck="false"/></label>
          <label>专用目录<input v-model="draft.directory" :disabled="!!ticket" placeholder="例如 笔记/工作" autocomplete="off"/></label>
          <label>账号<input v-model="draft.account" :disabled="!!ticket" autocomplete="off" spellcheck="false"/></label>
          <small>点击“测试连接”后，在 Windows 窗口输入应用密码。</small>
          <small>启用同步后，服务器可读取正文与附件。</small>
          <small v-if="state.draft">更换服务、目录或账号将隔离旧记录，后续需重新比较。</small>
          <div class="buttons">
            <button v-if="ticket" class="primary" @click="run('save')">确认保存绑定</button>
            <button v-else class="primary" @click="run('test')">测试连接</button>
            <button @click="reset">取消</button>
          </div>
        </template>
        <template v-else-if="confirming">
          <p>断开后保留两端文件，隔离当前同步记录。</p>
          <label>同时移除本机凭据<input type="checkbox" v-model="remove"/></label>
          <div class="buttons"><button @click="run('disconnect')">确认断开</button><button @click="reset">取消</button></div>
        </template>
        <template v-else>
          <template v-if="state.draft">
            <div class="line">服务地址<span>{{state.draft.service}}</span></div>
            <div class="line">专用目录<span>{{state.draft.directory}}</span></div>
            <div class="line">账号<span>{{state.draft.account}}</span></div>
          </template>
          <div class="buttons">
            <button v-if="state.draft" @click="run('recheck')">检查已存连接</button>
            <button @click="reset();edit=true">{{state.draft?"修改配置或密码":"配置 WebDAV"}}</button>
            <button v-if="state.draft" @click="reset();remove=true;confirming=true">断开绑定</button>
          </div>
          <div v-if="state.cleanup" class="buttons">本机保留了旧凭据<button @click="run('cleanup')">移除旧凭据</button></div>
        </template>
      </fieldset>
    </template>
    <p v-if="busy||message" ref="feedback" role="status" :class="{warning:failed}">{{busy?"正在检查…":message}}</p>
    <button v-if="!busy&&!state" @click="run('status')">重新读取</button>
  </section>
</template>

<style scoped>
fieldset{border:0;margin:0;padding:0;min-width:0}
.line{display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid var(--line)}
.line span{overflow-wrap:anywhere;text-align:right}
#dav label input:not([type=checkbox]){width:72%;min-width:0;padding:5px 8px;border:1px solid var(--line);background:var(--soft);color:var(--fg);border-radius:4px}
.buttons{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:10px}
.buttons button{padding:6px 12px;background:var(--soft);color:var(--accent)}
.buttons button.primary{background:var(--accent);color:var(--top);font-weight:600}
.buttons button:enabled:hover{filter:brightness(1.1)}
.denseUI #dav .line{padding:4px 0}
.denseUI #dav label{min-height:33px}
.denseUI #dav label input:not([type=checkbox]){padding:3px 8px}
.denseUI #dav .buttons{margin-top:7px}
#dav p.warning{color:var(--warn,var(--fg))}
</style>
