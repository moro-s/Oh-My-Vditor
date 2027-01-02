<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,reactive,ref} from "vue";
import {invoke} from "./persistence";
import GitPreview from "./GitPreview.vue";
import {useSyncPanel} from "./syncPanel";

type Repo={remotes:Record<string,string>;branch:string;format:string;fingerprint:string;unborn:boolean;author:string|null};
type State={revision:string|null;remote:string|null;url:string|null;identity:string|null;reference:string|null;
  author:string|null;email:string|null;pending:boolean;last:number|null;compare_again:boolean;
  recovery:{batch:string;phase:"sending"|"remote"|"local";count:number}|null;repo:Repo|null;ticket:string|null;initial:boolean;cleanup:boolean};
const errors:Record<string,string>={
  repository:"请直接打开普通 Git 克隆的根目录，检查管理目录、索引和访问权限。",
  nested:"检测到父级或嵌套仓库，请使用独立的专用克隆。",
  unsupported:"请使用完整的独立克隆，不支持浅克隆、稀疏检出、共享对象或额外工作树。",
  config:"仓库配置超出支持范围，请使用普通专用克隆。",no_remote:"请先在仓库配置 HTTPS 远端。",
  detached:"当前 HEAD 已分离，请先在 Git 中切回本地分支。",branch:"请检查分支名称及引用。",
  ambiguous:"远端重复或拉取与推送地址不同，请先在 Git 中核对。",
  address:"请使用无账号、令牌、查询和片段的 HTTPS 仓库地址，路径仅支持常规 ASCII 字符。",
  invalid:"请核对分支名、账号、提交署名和邮箱。",initial:"请明确确认初建分支后重新测试。",
  backend:"请先断开 WebDAV。",pending:"上次推送尚未核验，请先检查原连接。",
  stale:"工作区、仓库或授权已变化，请重新配置并测试。",root:"工作区身份已变化，请重新打开。",
  auth:"认证失败或授权过期，请核对账号和应用令牌。",denied:"访问被拒绝，请核对权限。",
  redirect:"已阻止地址跳转，请核对仓库最终地址。",tls:"无法验证服务器证书，请检查证书和主机名。",
  timeout:"连接超时。",offline:"无法连接远端。",missing:"找不到该仓库，请核对地址和访问权限。",
  credentials:"无法使用 Windows 凭据，请重新授权。",empty:"请在 Windows 窗口输入应用令牌。",
  cancelled:"已取消授权，原绑定未变。",runtime:"请检查本机 Git 安装和版本。",
  format:"对象格式不匹配。",response:"未收到完整的 Git 分支列表，请检查服务。",
  limit:"仓库或响应过大，请使用较小的专用仓库。",busy:"正在处理其他操作，请稍后重试。",
  local:"无法读写绑定记录，请检查本机权限。"
};
const {epoch}=defineProps<{epoch:string}>();
const previewPanel=ref<InstanceType<typeof GitPreview>>();
function leavePreview(action:()=>void){
  if(previewPanel.value)previewPanel.value.guardLeave(action);
  else action();
}
const emit=defineEmits<{editing:[boolean]}>();
const sync=useSyncPanel(),state=ref<State>(),repo=ref<Repo>(),busy=ref(false),confirming=ref(false);
const ticket=ref(""),initial=ref(false),accept=ref(false),message=ref(""),feedback=ref<HTMLElement>();
const draft=reactive({fingerprint:"",remote:"",branch:"",account:"",author:"",email:""});
const url=computed(()=>repo.value?.remotes[draft.remote]);
let request="",alive=true;
const call=(action:string,args:object={})=>invoke<State>("git_settings",{epoch,command:{action,...args}});
function discard(){
  if(request)void call("discard",{request}).catch(()=>{});
  request=ticket.value="";
}
function reset(){
  discard();
  repo.value=undefined;
  initial.value=accept.value=confirming.value=false;
  draft.account=message.value="";
  emit("editing",false);
}
onBeforeUnmount(()=>{alive=false;discard();});
onMounted(()=>run("status"));
async function run(action:string){
  if(busy.value)return;
  message.value="";
  busy.value=true;
  try{
    const revision=state.value?.revision??null;
    if(action==="test"||action==="recheck")request=crypto.randomUUID();
    if(action==="cleanup")await invoke("webdav_settings",{epoch,command:{action:"cleanup"}});
    const data=await call(action==="cleanup"?"status":action,action==="test"?{request,draft,revision}:action==="recheck"?{request,revision}:
      action==="save"?{ticket:ticket.value,confirm_initial:accept.value}:action==="disconnect"?{revision}:{});
    if(!alive)return;
    state.value=data;
    if(data.revision&&action==="status")void sync.connect(epoch,null,true);
    if(action==="inspect"&&data.repo){
      const r=repo.value=data.repo;
      const remote=data.remote&&r.remotes[data.remote]?data.remote:Object.keys(r.remotes)[0];
      Object.assign(draft,{fingerprint:r.fingerprint,remote,branch:data.reference?.slice(11)??r.branch,
        author:data.author??r.author??"",email:data.email??"",account:""});
      emit("editing",true);
    }else if(action==="test"){
      ticket.value=data.ticket!;
      draft.account=Array.from(draft.account)[0]+"***";
      initial.value=data.initial;
      message.value="已读取远端引用，写入权限未验证。请在两分钟内确认。";
    }else if(action!=="status"){
      reset();
      void sync.connect(epoch,null,!!data.revision);
      message.value=action==="cleanup"?"已检查停用凭据。":action==="disconnect"?"已断开，仓库和历史保留。":action==="save"?"已绑定，未传输笔记。":
        data.initial?"连接正常，存在未创建的分支。":"连接正常，已读取远端分支。";
      if(data.cleanup)message.value+=" 有待清理的旧凭据。";
    }
  }catch(e){
    if(!alive)return;
    discard();
    initial.value=accept.value=false;
    message.value=errors[String(e)]??"操作未完成，请重试。";
    if(action==="save")draft.account="";
    if(action==="save"||action==="disconnect"){
      try{const latest=await call("status");if(alive){state.value=latest;void sync.connect(epoch,null,!!latest.revision);}}catch{state.value=undefined;}
    }
  }finally{
    busy.value=false;
    if(alive&&message.value)void nextTick(()=>feedback.value?.scrollIntoView({block:"nearest"}));
  }
}
</script>
<template>
  <section id="gitSettings" :aria-busy="busy">
    <fieldset v-if="state" :disabled="busy">
      <template v-if="repo">
        <strong>绑定 Git 仓库</strong>
        <p>本地 · refs/heads/{{repo.branch}} · {{repo.format}}{{repo.unborn?" · 尚无提交":""}}</p>
        <label>远端<select v-model="draft.remote" :disabled="!!ticket"><option v-for="(_,name) in repo.remotes" :key="name">{{name}}</option></select></label>
        <p>{{url}}</p>
        <label>目标分支<input v-model.trim="draft.branch" :disabled="!!ticket" spellcheck="false"></label>
        <p>refs/heads/{{draft.branch}}</p>
        <label>授权账号<input v-model.trim="draft.account" :disabled="!!ticket" autocomplete="off" placeholder="不填密码或令牌"></label>
        <label>提交署名<input v-model.trim="draft.author" :disabled="!!ticket"></label>
        <label>提交邮箱<input v-model.trim="draft.email" :disabled="!!ticket" type="email"></label>
        <p>请在 Windows 授权窗口核对地址并输入应用令牌。仓库读者可见内容、署名、邮箱和历史，删除文件不会清除历史。</p>
        <label v-if="initial" class="consent"><input type="checkbox" v-model="accept">确认初建分支。本次仅绑定，不创建引用。</label>
        <div>
          <button v-if="ticket" class="primary" :disabled="initial&&!accept" @click="run('save')">确认保存绑定</button>
          <button v-else class="primary" :disabled="!draft.account||!draft.branch||!draft.author||!draft.email" @click="run('test')">测试连接</button>
          <button @click="reset">取消</button>
        </div>
      </template>
      <template v-else-if="state.revision">
        <strong>Git · 已绑定</strong>
        <p>{{state.remote}} · {{state.url}}</p><p>{{state.reference}}</p>
        <p>授权账号 {{state.identity}} · 提交署名 {{state.author}} &lt;{{state.email}}&gt;</p>
        <p>最近核验成功 · {{state.last?new Date(state.last*1000).toLocaleString():"暂无"}}</p>
        <p v-if="state.compare_again&&!state.pending">有变更待重新比较</p>
        <GitPreview ref="previewPanel" v-if="(!state.pending||state.recovery)&&!confirming" :key="state.revision" :epoch="epoch"
          :revision="state.revision" :can-verify="!!state.last" :recovery="state.recovery" @refresh="run('status')"/>
        <p v-if="state.pending&&!state.recovery">上次推送尚未核验，请先检查原连接。</p>
        <button v-if="state.cleanup&&!confirming" @click="run('cleanup')">清理已停用的 Git 和 WebDAV 凭据</button>
        <template v-if="confirming">
          <p>将移除本机对应凭据，保留仓库、历史和本地文件。</p>
          <div><button @click="run('disconnect')">确认断开</button><button @click="reset">取消</button></div>
        </template>
        <div v-else>
          <button v-if="!state.recovery" @click="run('recheck')">检查已存连接</button>
          <button :disabled="state.pending" @click="leavePreview(()=>run('inspect'))">更改绑定</button>
          <button :disabled="state.pending" @click="leavePreview(()=>confirming=true)">断开绑定</button>
        </div>
      </template>
      <button v-else @click="run('inspect')">配置 Git</button>
    </fieldset>
    <p ref="feedback" role="status">{{busy?"正在检查…":message}}</p>
  </section>
</template>
<style scoped>
#gitSettings{margin-top:10px;overflow-wrap:anywhere}
fieldset{border:0;padding:0;margin:0;min-width:0}
p{color:var(--muted);margin:6px 0}
#gitSettings label{display:grid;grid-template-columns:6em minmax(0,1fr);align-items:center;margin:7px 0}
#gitSettings label.consent,div{display:flex;gap:8px;align-items:center;justify-content:flex-start}
div{flex-wrap:wrap}
input,select{min-width:0;background:var(--soft);color:inherit;border:1px solid var(--line);padding:6px;border-radius:5px}
#content #gitSettings select{width:100%}
input[type=checkbox]{width:16px;height:16px}
button{padding:6px 10px;background:var(--soft);color:var(--accent)}
#gitSettings button.primary{background:var(--accent);color:var(--top)}
button:disabled{opacity:.55}
</style>
