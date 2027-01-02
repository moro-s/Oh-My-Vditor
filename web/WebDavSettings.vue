<script setup lang="ts">
import {nextTick,onBeforeUnmount,onMounted,reactive,ref} from "vue";
import {invoke} from "./persistence";
import {useSyncPanel} from "./syncPanel";

const emit=defineEmits<{editing:[boolean]}>();
type Draft={service:string;directory:string;account:string};
type State={git:boolean;read_only:boolean;draft:Draft|null;revision:string|null;cleanup:boolean;ticket:string|null};
const messages:Record<string,string>={
  backend:"请先断开 Git 绑定。",pending:"请先核验上次传输结果。",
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
  response:"无法确认目录，请核对 WebDAV 服务地址和权限。",
  origin:"成员地址不属于当前服务。",outside:"成员超出当前目录。",path:"成员路径不符合 Windows 命名规则。",
  encoding:"路径编码无效或存在多种解释。",collision:"文件名、大小写或目录层级冲突。",duplicate:"清单包含重复项。",
  xml:"目录响应损坏或包含不支持的 XML。",namespace:"无法识别目录响应的命名空间。",
  property:"服务器未能读取成员属性。","missing-property":"目录缺少必要的文件属性。",
  limit:"超过远端比较的安全上限，请缩小目录范围。",depth:"目录层级过深。",size:"文件长度无效。",
  incomplete:"清单不完整或服务要求分页。",omitted:"列举与单项复查结果不一致。",loss:"文件大量减少，请先核实远端目录。",
  changed:"读取时文件版本或内容发生变化，请重新比较。",weak:"服务没有提供可靠的强版本标识。",
  mismatch:"测试文件回读不一致。",unsafe:"服务未正确执行条件请求。",occupied:"测试目录已被占用。",
  version:"无法确认文件版本。",oversize:"附件超过 128 MiB。",image:"图片格式与扩展名不符。",
  attachment:"附件校验失败。",utf8:"笔记含无效 UTF-8 或空字符。",parent:"请核实父目录。",
  locked:"文件被占用。",later:"服务暂不可用，请稍后再试。",space:"远端空间不足。",
  reparse:"本地目录存在链接或联接。",unreadable:"无法读取本地文件。",directory:"本地目录发生变化或不可访问。"
};
const {epoch}=defineProps<{epoch:string}>();
const sync=useSyncPanel();
const empty=()=>({service:"",directory:"",account:""});
const draft=reactive<Draft>(empty()),state=ref<State>();
const busy=ref(false),message=ref(""),failed=ref(false),edit=ref(false);
const remove=ref(true),confirming=ref(false),ticket=ref("");
const feedback=ref<HTMLElement>();
type Row={path:string;action:string};
type Preview={local:number;remote:number;weak:string[];plan:{steps:Row[]};skipped:Record<string,string>;local_skipped:Record<string,string>};
type Inspection={preview:Preview}|{probe:{failure:string|null;directory:string|null;possible_file:string|null}}|{blocked:{code:string;path:string}};
const labels:Record<string,string>={upload:"仅本地",download:"仅远端",align:"内容相同",conflict:"内容不同",delete_local:"本地待确认",delete_remote:"远端待确认",
  confirmation:"附件待确认",excluded:"已排除",unlinked:"未引用",type:"不支持的类型"};
const preview=ref<Preview>(),shown=ref(50),residue=ref("");
let request="",alive=true;
function clearResult(){
  preview.value=undefined;
  residue.value="";
  shown.value=50;
}
async function inspect(probe:boolean){
  if(busy.value||!state.value?.revision)return;
  clearResult();
  busy.value=true;
  failed.value=false;
  message.value=probe?"正在检查写入能力…":"正在比较已保存的文件…";
  try{
    const result=await invoke<Inspection>("webdav_inspect",{epoch,revision:state.value.revision,probe});
    if(!alive)return;
    if("preview" in result){
      const data=preview.value=result.preview;
      message.value="只读比较 · 本地 "+data.local+" 项，远端 "+data.remote+" 项。未应用变更。";
    }else if("blocked" in result){
      const {code,path}=result.blocked;
      failed.value=true;
      message.value="比较已停止。"+(messages[code]??"无法安全读取文件。")+(path?" · "+path:"");
    }else{
      await sync.connect(epoch,state.value.revision);
      const {failure,directory,possible_file}=result.probe;
      failed.value=!!failure&&failure!=="cancelled";
      message.value=failure==="cancelled"?"已取消，未发送探测请求。":failure?
        (messages[failure]??"未完成写入检查。")+"仍只允许比较。":sync.davWritable?"检查通过。请从同步入口预览，确认后才会写入。":"条件读写检查通过，部署尚未核验，仍只允许比较。";
      if(directory)residue.value=possible_file?"请核对可能残留的测试文件及目录 · "+possible_file:
        (failure?"请核对测试目录 · ":"已保留空测试目录 · ")+directory;
    }
  }catch(error){
    failed.value=true;
    message.value=messages[String(error)]??"检查未完成，请核实目录后再试。";
  }finally{
    busy.value=false;
    if(alive)void nextTick(()=>feedback.value?.scrollIntoView({block:"start"}));
  }
}
const call=(action:string,args:object={})=>invoke<State>("webdav_settings",{epoch,command:{action,...args}});
function apply(data:State){
  state.value=data;
  void sync.connect(epoch,data.revision,data.git);
  Object.assign(draft,data.draft??empty());
}
function discard(){
  if(request)void call("discard",{request}).catch(()=>{});
  request=ticket.value="";
}
function reset(){
  clearResult();
  discard();
  Object.assign(draft,state.value?.draft??empty());
  confirming.value=edit.value=failed.value=false;
  emit("editing",false);
  message.value="";
}
async function run(action:string){
  if(busy.value)return;
  clearResult();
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
      <p v-if="!state.draft||edit">请指定已有的独立目录。绑定后可只读比较，不上传笔记。</p>
      <p v-else-if="!confirming">{{sync.davWritable?"可同步已保存的文件，确认前不会写入笔记。":"当前只读。仅已核验部署可在检查通过后同步。"}}检查写入能力需单独确认，会留下空测试目录。</p>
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
          <div v-if="state.draft" class="buttons">
              <button class="primary" @click="inspect(false)">只读比较</button>
              <button @click="inspect(true)">检查写入能力</button>
              <button @click="run('recheck')">检查已存连接</button>
          </div>
          <div class="buttons">
            <button @click="reset();edit=true;emit('editing',true)">{{state.draft?"修改配置或密码":"配置 WebDAV"}}</button>
            <button v-if="state.draft" @click="reset();remove=true;confirming=true">断开绑定</button>
          </div>
          <div v-if="state.cleanup" class="buttons">本机保留了旧凭据<button @click="run('cleanup')">移除旧凭据</button></div>
        </template>
      </fieldset>
    </template>
    <p v-if="busy||message" ref="feedback" role="status" :class="{warning:failed}">{{message||"正在检查…"}}</p>
    <p v-if="residue">{{residue}}</p>
    <section v-if="preview" class="comparison" aria-label="只读比较结果">
      <details v-if="preview.weak.length">
        <summary>{{preview.weak.length}} 项无强版本标识，已复读核对</summary>
        <div v-for="path in preview.weak" :key="path">{{path}}</div>
      </details>
      <template v-for="(set,i) in [preview.local_skipped,preview.skipped]" :key="i">
        <details v-if="Object.keys(set).length">
          <summary>{{i?'远端':'本地'}}跳过 {{Object.keys(set).length}} 项</summary>
          <div v-for="(reason,path) in set" :key="path">{{labels[reason]}} · {{path}}</div>
        </details>
      </template>
      <div class="line" :class="{different:row.action==='conflict'}" v-for="row in preview.plan.steps.slice(0,shown)" :key="row.path">
        <bdi>{{row.path}}</bdi><small>{{labels[row.action]}}</small>
      </div>
      <button v-if="shown<preview.plan.steps.length" @click="shown+=50">显示更多</button>
    </section>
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
#dav p,.comparison{overflow-wrap:anywhere}
.comparison{font-size:13px}
.comparison summary{cursor:pointer;color:var(--accent);padding:4px 0}
.comparison .line small{white-space:nowrap}
.comparison .different small{color:var(--accent);font-weight:600}
#dav p.warning{color:var(--warn,var(--fg))}
</style>
