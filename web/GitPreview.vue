<script lang="ts">
import {shallowReactive} from "vue";
// Refresh can rotate the workspace epoch and remount this panel.
const pendingScans=shallowReactive(new Map<string,()=>Promise<void>>());
</script>
<script setup lang="ts">
import {computed,inject,nextTick,onBeforeUnmount,onMounted,ref,type ShallowRef} from "vue";
import GitComparison from "./GitComparison.vue";
import {options} from "./gitDiff";
import {invoke} from "./persistence";
import {useWorkspace} from "./workspace";
import {useBooks} from "./books";
import {savedWorkspace,syncSession} from "./sync";

import {useSyncPanel} from "./syncPanel";
const {epoch,revision,recovery}=defineProps<{canVerify:boolean;epoch:string;revision:string;recovery:{batch:string;phase:"sending"|"remote"|"local";count:number}|null}>();
const emit=defineEmits<{refresh:[]}>();
const sync=useSyncPanel();
const defaultSubject="Sync notes with Oh-My-Vditor";
const subject=ref(defaultSubject),external=ref(false),stopping=ref(false);
const workspaceKey=useBooks().key;
let mounted=true;
function record(stage:"complete"|"failed"|"preview",count:number,code=""){
  if(!mounted||w.book!==epoch||books.key!==workspaceKey||sync.info.endpoint!=="Git")return;
  sync.info.pending=count;
  sync.info.log=[...sync.info.log.slice(-19),{stage,count,code:Object.hasOwn(messages,code)?code:""}];
}
function feedback(value:string){
  message.value=value;
  if(books.key===workspaceKey)w.notice=value;
}
type Content={sha256:string;bytes:number;kind:"note"|"attachment"};
type Step={path:string;action:string;expected:{local:Content|null;remote:Content|null}};
type Preview={local:string|null;remote:string|null;tree:string|null;staged:string[];unpushed:string[];
  blocked:string|null;plan:{steps:Step[];transfer_bytes:number}|null;local_skipped:Record<string,string>;
  remote_skipped:Record<string,string>;unreferenced:string[];ticket:string|null;verified:boolean;writable:boolean;
  fork?:{head:string;base:string};
  review:{pending:string[];texts:Record<string,[string|null,string|null]>;
    changes:Record<string,Content|null>;copies:Record<string,[string,string]>;
    links:Record<string,{note:string;target:string;old:string;copy:string;owner:string;pick:string|null}>};
  outcome?:{again:boolean;removed:string[];head:string|null;pushed:boolean;downloads:Record<string,string>;success:number}};
const messages:Record<string,string>={
  cancelled:"已停止。若请求已经发出，请先核验远端。",again:"未重发推送，请重新比较并确认变更。",
  external:"检测到外部编辑，未覆盖文件。可保留现状并转入冲突比较。",
  journal:"恢复记录损坏或不匹配，请保留工作区及私有备份。",unreachable:"远端无法追溯到候选。已保留本机和备份，请核对历史。",
  message:"提交说明须为 1 至 120 个字符的单行文字。",
  rejected:"服务端拒绝推送。已保留本机修改和候选，请重新比较。",history:"无法核验候选历史，请保留备份。",
  decision:"请逐项选择处理方式。",pick:"引用已变化，请重新比较。",merge_format:"合并稿换行格式不受支持，请检查原稿。",
  readonly:"当前部署未开放写入。",initial:"请确认创建目标分支。",invalid:"请核对 Git 提交署名和邮箱。",
  blocked:"存在尚未处理的冲突或删除。",scope:"远端有范围外变更，请在 Git 中独立核对。",
  branch:"请切回与目标同名的本机分支。",repair:"远端已核验，本机状态待核对。请保留备份，勿重复推送。",
  backup:"无法备份原文件，请检查磁盘空间和权限。",rescan:"文件已同步，请重试扫描，无需重新传输。",
  auth:"授权已过期，请重新配置。",denied:"无读取权限，请检查授权。",redirect:"已拒绝跳转，请核对远端地址。",
  tls:"证书校验失败，请检查主机名和证书。",offline:"无法连接远端，请检查网络。",timeout:"检查超时，请稍后重试。",
  credentials:"无法读取凭据，请重新授权。",missing:"找不到远端仓库，请核对地址。",
  stale:"预览过期或仓库已变化，请重新比较。",changed:"比较期间内容发生变化，请重新比较。",
  pending:"请先核验上次推送。",busy:"工作区忙，请稍后重试。",composing:"请先完成选词。",
  unresolved:"请先处理冲突、恢复稿或未完成的导入。",unsaved:"请先保存所有改动。",recovery:"请先处理恢复草稿。",
  vanished:"远端分支已消失。请核对远端和备份，未按删除处理。",rewritten:"已观察的远端提交不再可达，请先在 Git 中核对历史。",
  unrelated:"两端没有共同祖先，请确认分支或另开独立克隆。",unpushed:"存在本机未推送提交，请先在 Git 中处理。",
  detached:"HEAD 已分离，请切回原分支。",locked:"检测到 Git 锁，请先确认其他操作已结束，不要直接删除锁。",
  merge:"合并尚未完成，请先在 Git 中处理。",cherry:"拣选或还原尚未完成，请先在 Git 中处理。",
  rebase:"变基尚未完成，请先在 Git 中处理。",bisect:"请先结束 Git 二分查找。",
  staged:"索引中有暂存改动，请先在 Git 中处理，应用不会替你提交。",unmerged:"索引存在未解决的合并冲突，请先在 Git 中处理。",
  index:"索引缺失、损坏或使用了未支持的标志，请先在 Git 中检查。",objects:"无法验证完整的提交树或对象包，请检查网络和仓库完整性。",
  unsupported:"请使用完整独立的普通克隆，检查浅克隆、稀疏检出和链接。",lfs:"发现 Git LFS 指针，请改用含原始文件的独立仓库。",
  link:"远端含符号链接，已停止。请检查仓库树。",submodule:"发现子模块，请使用不含子模块的独立克隆。",
  collision:"路径存在大小写、规范化或文件与目录冲突，请先消除重名。",path:"发现 Windows 不支持的路径，请在 Git 中处理。",
  unreadable:"文件不可读或存在硬链接，请检查权限和文件身份。",limit:"仓库超出本次预览上限，请缩小范围。",
  runtime:"请检查系统级 Git 版本。",ignore:"无法核实忽略规则，请检查 .gitignore。",
  private:"请检查临时目录的可用空间和权限，并确保它在 Git 仓库之外。",
  reparse:"目录中存在链接或重解析点，请使用独立副本。",oversize:"单个文件超过预览上限，请检查文件大小。",
  encoding:"存在不支持的路径或编码，请检查仓库。",utf8:"正文无法作为 UTF-8 读取，请先检查原件。",
  config:"仓库配置不受支持，请检查仓库或改用普通克隆。",format:"对象格式不匹配，请检查两端仓库。"
};
const actions:Record<string,string>={upload:"待上传",download:"待接收",conflict:"冲突",align:"内容相同",delete_local:"本地删除",delete_remote:"远端删除"};
const reasons:Record<string,string>={excluded:"管理、临时或敏感文件",type:"范围外类型",tracked:"已跟踪的非受管文件",ignored:"Git 忽略规则",confirmation:"未确认纳入",unlinked:"未引用的外部资源"};
const w=useWorkspace(),books=useBooks(),guard=savedWorkspace(w,books);
const applying=ref(false),confirming=ref(false),retry=computed(()=>pendingScans.has(revision));
const creating=computed(()=>!data.value?.remote&&data.value?.plan?.steps.some(s=>s.action==="upload"));
const data=ref<Preview>(),busy=ref(false),message=ref(""),panel=ref<HTMLElement>();
const choices=ref<Record<string,string>>({}),drafts=ref<Record<string,string>>({}),picks=ref<Record<string,string>>({});
const history=ref(false),dirty=ref(false);
const subjectInput=ref<HTMLInputElement>(),syncButton=ref<HTMLButtonElement>();
function confirmation(open:boolean){
  confirming.value=open;
  void nextTick(()=>(open?subjectInput:syncButton).value?.focus());
}
// Let the IME consume the key. Only suppress the dialog's own close request,
// including one dispatched in the same turn as compositionend.
let composing=false,ending=false;
function endComposition(){
  composing=false;
  ending=true;
  setTimeout(()=>{ending=false;},0);
}
const leaveGuard=inject<ShallowRef<((next:()=>void)=>void)|undefined>>("settingsLeaveGuard");
const discardDialog=ref<HTMLDialogElement>();
let discardAction:(()=>void)|undefined;
function guardLeave(next:()=>void){
  if(composing||ending)return;
  if(!Object.keys(drafts.value).length){next();return;}
  discardAction=next;
  discardDialog.value?.showModal();
}
function resolveDiscard(discard:boolean){
  const action=discardAction;
  discardAction=undefined;
  discardDialog.value?.close();
  if(discard)action?.();
  else {
    const draft=conflicts.value.find(step=>Object.hasOwn(drafts.value,step.path));
    if(draft)inspecting.value=draft;
    else panel.value?.querySelector("textarea")?.focus();
  }
}
defineExpose({guardLeave});
onMounted(()=>{if(leaveGuard)leaveGuard.value=guardLeave;});
const conflicts=computed(()=>data.value?.plan?.steps.filter(s=>["conflict","delete_local","delete_remote"].includes(s.action))??[]);
const inspecting=ref<Step>();
function resolveChoice(mode:string,body?:string){
  const step=inspecting.value;
  if(!step||!data.value)return;
  choices.value[step.path]=mode;
  if(body!==undefined)drafts.value[step.path]=body;
  else delete drafts.value[step.path];
  inspecting.value=undefined;
  changeDecision();
  review(data.value);
}
function changeDecision(){
  dirty.value=true;
  picks.value={};
}
function review(view:Preview){
  if(!view.ticket)return;
  const decisions=Object.fromEntries(Object.entries(choices.value).filter(([,v])=>v).map(([p,v])=>
    [p,v==="merge"?{merge:drafts.value[p]??view.review.texts[p]?.[0]??""}:v]));
  const links=Object.fromEntries(Object.entries(picks.value).filter(([,v])=>v));
  void run(view.ticket,undefined,{decisions,picks:links,history:history.value?view.fork?.head:null});
}
const approved=ref<string[]>([]);
let request="",snapshot="";
const call=(command:object)=>invoke<Preview>("git_preview",{epoch,revision,request,command});
const problem=(code:string)=>messages[code]??"检查未完成，请核对库、路径、文件类型和权限后重试。";
const groups=computed(()=>Object.entries(actions).map(([action,title])=>({
  title,steps:data.value?.plan?.steps.filter(s=>s.action===action)??[]
})).filter(g=>g.steps.length));
async function refreshOnly(){
  const scan=pendingScans.get(revision);
  if(!scan||busy.value)return;
  busy.value=true;
  try{
    await scan();
    pendingScans.delete(revision);
    w.notice=message.value="已重新扫描，未重复同步。";
  }catch{message.value=messages.rescan;}
  finally{busy.value=false;}
}
async function execute(recompare=false){
  const view=data.value;
  if(busy.value||(!recovery&&(!view?.ticket||!view.writable||!confirming.value)))return;
  const batch=recovery?.batch,token=batch??view!.ticket!,create=!!creating.value;
  if(batch){request=crypto.randomUUID();snapshot=guard.revisions();}
  let again=false;
  const count=recovery?.count??view?.plan?.steps.length??0;
  applying.value=busy.value=true;
  const session=syncSession(w,books,{
    open:(epoch,node)=>invoke("open_node",{epoch,id:node}),
    preview:async()=>({token,writable:true,items:{}}),
    cancel:async()=>{},
    confirm:async(ticket,_,current)=>{
      if(!await current()||stopping.value||!mounted||w.book!==epoch||snapshot!==guard.revisions())throw Error("stale");
      const result=await call(batch?{action:"recover",batch,recompare}:{action:"apply",ticket,create,message:subject.value.trim()});
      if(!result.outcome)throw Error("repair");
      again=result.outcome.again;
      const downloads=result.outcome.downloads;
      return {downloads,verified:1,refresh:!!batch||Object.keys(downloads).length>0||result.outcome.removed.length>0};
    }
  });
  try{
    await session.preview();
    await session.confirm();
    record("complete",0);
    feedback(again?"已恢复上次提交。远端又有更新，请重新比较。":"已同步，远端和本机内容已核验。");
    subject.value=defaultSubject;
    drafts.value={};
  }catch(e){
    const code=e instanceof Error?e.message:String(e);
    if(code==="rescan"){
      pendingScans.set(revision,session.retryScan);
    }
    external.value=code==="external";
    record("failed",count,code);
    feedback(problem(code));
  }finally{
    request="";
    data.value=undefined;
    applying.value=busy.value=confirming.value=stopping.value=false;
    if(mounted&&w.book===epoch)emit("refresh");
  }
}
function cancel(){
  if(applying.value){
    stopping.value=true;
    if(request)void call({action:"cancel"}).catch(()=>{});
    return;
  }
  confirming.value=false;
  if(request)void call({action:"cancel"}).catch(()=>{});
  request=message.value="";
  approved.value=[];
  inspecting.value=undefined;choices.value={};drafts.value={};picks.value={};history.value=dirty.value=false;
  data.value=undefined;
  busy.value=false;
}
onBeforeUnmount(()=>{
  if(leaveGuard?.value===guardLeave)leaveGuard.value=undefined;
  mounted=false;
  cancel();
});
async function run(ticket?:string, include?:string,decision?:object,confirmClean=false){
  if(busy.value)return;
  if(!ticket){
    const paths=include?[...approved.value,include]:[];
    cancel();
    approved.value=paths;
    request=crypto.randomUUID();
  }
  const id=request;
  busy.value=true;
  data.value=undefined;
  message.value="";
  try{
    if(w.busy)throw Error("busy");
    await guard.drain(false);
    if(id!==request)return;
    if(!ticket)snapshot=guard.revisions();
    if(w.book!==epoch||snapshot!==guard.revisions())throw Error("stale");
    const view=await call(decision?{action:"review",ticket,choices:decision}:ticket?{action:"verify",ticket}:{action:"compare",approved:approved.value,confirm_clean:confirmClean});
    if(id!==request)return;
    await guard.drain(false);
    if(id!==request)return;
    if(w.book!==epoch||snapshot!==guard.revisions())throw Error("stale");
    if(view.outcome){
      record("complete",0);
      feedback("两端一致，已更新核验时间。");
      emit("refresh");
      return;
    }
    data.value=view;
    record("preview",view.plan?.steps.filter(s=>s.action!=="align").length??0);
    dirty.value=false;
    if(view.blocked)message.value=problem(view.blocked);
    else if(view.verified)message.value="复核一致，未执行写入。";
  }catch(e){
    if(id!==request)return;
    const saved=drafts.value;
    cancel();
    drafts.value=saved;
    const code=e instanceof Error?e.message:String(e);
    record("failed",0,code);
    message.value=problem(code);
  }finally{
    if(id===request)busy.value=false;
    await nextTick();
    if(data.value||message.value)panel.value?.scrollIntoView({block:"nearest"});
  }
}
</script>
<template>
  <section id="gitPreview" ref="panel" aria-label="Git 同步" @compositionstart="composing=true" @compositionend="endComposition">
    <p v-if="recovery">{{recovery.phase==="sending"?"远端结果待核验":recovery.phase==="remote"?"远端已核验，本机待恢复":"本机已写入，待核验基线"}} · {{recovery.count}} 项</p>
    <template v-if="!data&&!busy">
      <label v-for="(text,path) in drafts" :key="path">{{path}} · 未提交的合并稿
        <textarea readonly :value="text" rows="5"/>
      </label>
    </template>
    <p v-if="recovery">仅补全已确认的变更，不会再次推送。请先保存工作区内的编辑。</p>
    <div class="controls">
      <button v-if="retry" :disabled="busy" @click="refreshOnly">仅重试扫描</button>
      <button v-else-if="recovery&&!busy" @click="execute()">核验并恢复</button>
      <button v-else-if="!busy" @click="guardLeave(()=>run())">{{data||message?"重新比较":"只读预览"}}</button>
      <button v-if="canVerify&&!busy&&!data&&!recovery&&!retry" title="只在两端一致时更新核验时间，有变化则仅预览"
        @click="guardLeave(()=>run(undefined,undefined,undefined,true))">核验同步状态</button>
      <button v-if="data?.ticket&&!dirty&&!busy&&!confirming" @click="run(data.ticket)">复核预览</button>
      <button v-if="data?.ticket&&data.writable&&!dirty&&!busy&&!confirming" ref="syncButton" @click="confirmation(true)">同步这些变更</button>
      <button v-if="data?.ticket&&dirty&&!busy" @click="review(data)">重新核对裁决</button>
      <button v-if="recovery&&external&&!busy" @click="execute(true)">保留外部编辑并重新比较</button>
      <button v-if="applying" :disabled="stopping" @click="cancel">{{stopping?"正在停止…":"停止同步"}}</button>
      <button v-if="confirming&&!applying" @click="confirmation(false)">返回预览</button>
      <button v-if="!applying&&!retry&&(busy||data)" @click="guardLeave(cancel)">取消预览</button>
    </div>
    <div v-if="confirming&&!applying">
      <p>仅执行下列变更。请核对上方远端、目标分支和提交署名。</p>
      <label class="subject">提交说明（仅生成提交时使用）
        <input ref="subjectInput" v-model="subject" maxlength="120" autocomplete="off" spellcheck="false">
      </label>
      <button :disabled="!subject.trim()" @click="execute()">{{creating?"确认创建分支并同步":"确认同步"}}</button>
    </div>
    <p role="status">{{applying?(recovery?"正在核验并恢复…":"正在同步并核验两端…"):busy?"正在核对已保存文件和远端提交…":message||(data?.review.pending.length?"有变更待处理，请核对下方文件并选择处理方式。":data?.writable?"确认前不会提交或推送。":"当前只读。未建立基线时不推断删除。")}}</p>
    <template v-if="data&&!applying">
      <p :title="(data.local??'无')+' → '+(data.remote??'无')">本机 {{data.local?.slice(0,12)??"无提交"}} · 远端 {{data.remote?.slice(0,12)??"无分支"}}</p>
      <div v-if="data.ticket&&(conflicts.length||data.fork)" class="decisions">
        <fieldset :disabled="confirming">
          <legend>待确认文件 · {{conflicts.length}}</legend>
          <label v-if="data.fork" class="line"><input type="checkbox" v-model="history" @change="changeDecision">
            合并远端 {{data.remote}} 和已登记候选 {{data.fork.head}}，共同祖先 {{data.fork.base}}</label>
          <div v-for="s in conflicts" :key="s.path" class="gitItem decision">
            <div>
              <strong>{{s.path}}</strong>
              <small>{{actions[s.action]}} · {{options(s)[choices[s.path]]||"待选择"}}</small>
            </div>
            <button @click="inspecting=s">查看差异</button>
          </div>
          <template v-if="!dirty||Object.keys(picks).length">
            <label v-for="(link,key) in data.review.links" :key="key" class="line">
              {{key}} · {{link.old}}
              <select v-model="picks[key]" @change="dirty=true">
                <option value="">选择引用目标</option>
                <option v-for="side in ['local','remote']" :key="side" :value="side">{{side==="local"?"本机":"远端"}} · {{link.owner===side?link.copy:link.old}}</option>
              </select>
            </label>
          </template>
        </fieldset>
        <template v-if="!dirty">
          <p v-for="key in data.review.pending.filter(s=>s.startsWith('inspect:'))" :key="key">请先在原文核对共享或不明确的引用，保存后重新比较 · {{key.slice(8)}}</p>
          <div v-for="(v,p) in data.review.changes" :key="p" class="gitItem">{{v?"最终版本":"删除"}} · {{p}}<small v-if="v" :title="v.sha256">{{v.bytes}} B · SHA-256 {{v.sha256.slice(0,12)}}…</small></div>
        </template>
      </div>
      <div class="results">
        <div v-for="path in data.staged" :key="path">已暂存 · {{path}}</div>
        <div v-for="id in data.unpushed" :key="id">未推送 · {{id}}</div>
        <p v-if="data.plan&&!data.plan.steps.length">没有可比较的文件</p>
        <details v-for="group in groups" :key="group.title" :open="group.title!=='内容相同'">
          <summary>{{group.title}} · {{group.steps.length}}</summary>
          <div v-for="s in group.steps" :key="s.path" class="gitItem">
            <span>{{s.path}}</span>
            <small>{{(s.expected.local??s.expected.remote)?.kind==="note"?"笔记":"附件"}} · 本机 {{s.expected.local?.bytes??"—"}} / 远端 {{s.expected.remote?.bytes??"—"}} B</small>
          </div>
        </details>
        <details v-if="data.unreferenced.length"><summary>未引用的受管资源 · {{data.unreferenced.length}}</summary><div v-for="p in data.unreferenced" :key="p">{{p}}</div></details>
        <template v-for="(items,i) in [data.local_skipped,data.remote_skipped]" :key="i">
          <details v-if="Object.keys(items).length"><summary>{{i?"远端":"本机"}}跳过 · {{Object.keys(items).length}}</summary>
            <div v-for="(why,path) in items" :key="path" class="gitItem">{{path}}<small>{{reasons[why]}}</small>
              <button v-if="i===0&&why==='confirmation'&&data.ticket&&!confirming" @click="guardLeave(()=>run(undefined,String(path)))">纳入本次预览</button>
            </div>
          </details>
        </template>
      </div>
    </template>
    <GitComparison v-if="inspecting&&data" :step="inspecting" :texts="data.review.texts[inspecting.path]"
      :choice="choices[inspecting.path]" :draft="drafts[inspecting.path]"
      @close="inspecting=undefined" @choose="resolveChoice"/>
    <dialog ref="discardDialog" aria-label="放弃合并稿" @cancel.prevent="resolveDiscard(false)">
      <p>合并稿还没有保存，是否放弃本次编辑？</p>
      <div class="controls">
        <button autofocus @click="resolveDiscard(false)">继续编辑</button>
        <button @click="resolveDiscard(true)">放弃合并稿</button>
      </div>
    </dialog>
  </section>
</template>
<style scoped>
#gitPreview{margin:12px 0;padding:12px 0;border-block:1px solid var(--line);overflow-wrap:anywhere}
#gitPreview .subject{display:block;margin:8px 0}
.subject input{box-sizing:border-box;width:100%;min-width:0}
#gitPreview :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.controls{display:flex;gap:8px;flex-wrap:wrap}
button{background:var(--soft);color:var(--accent);padding:6px 10px}
button:first-child{background:var(--accent);color:var(--top)}
fieldset{min-width:0;border:1px solid var(--line);margin:8px 0;padding:6px}
.decisions .line{display:block;margin:8px 0}
.decisions input[type=checkbox]{width:auto;margin-right:6px}
select,textarea,pre{display:block;box-sizing:border-box;width:100%;min-width:0;white-space:pre-wrap;background:var(--soft);color:inherit;padding:6px;margin:6px 0}
.decision{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px}
.decision strong{display:block;font-size:14px}
#gitPreview .decision button{background:var(--soft);color:var(--accent)}
#gitPreview .decision button:hover{background:var(--hover)}
#gitPreview .gitItem small{margin-top:4px;font-size:12px}
#gitPreview .decisions fieldset{margin-inline:0}
#gitPreview .decisions legend{font-size:13px;font-weight:600;padding-inline:6px}
#gitPreview .results .gitItem{display:block}
#gitPreview .results .gitItem span{max-width:none;text-align:left}
#gitPreview .decisions .line select{width:100%}
#gitPreview dialog{padding:18px}
.results{max-height:28vh;overflow:auto}
summary{cursor:pointer;padding:6px 0;font-weight:600}
.gitItem{padding:9px 6px;line-height:1.55;overflow-wrap:anywhere;border-top:1px solid var(--line)}
small{display:block;color:var(--muted)}
</style>
