if(!window.Vditor){
  document.body.textContent='请在项目根目录运行 npm ci 和 npm run build，然后刷新此页。';
  throw new Error('Missing local Vditor build');
}
const initialize=mermaid.initialize.bind(mermaid);
mermaid.initialize=options=>initialize({...options,securityLevel:'strict'});
const $ = id => document.getElementById(id);
const paths = {
  trash:'M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7',
  move:'M3 18V6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM8 13.5h8m-3-3 3 3-3 3',
  keyboard:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.2M10 9h.2M14 9h.2M18 9h.2M6 12h.2M10 12h.2M14 12h.2M18 12h.2M8 15h8',
  export:'M12 15V3m-5 5 5-5 5 5M4 13v6q0 2 2 2h12q2 0 2-2v-6',
  picture:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 16l5-5 4 4 3-3 6 6M16 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  markup:'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  markdown:'M2 18V6l5 7 5-7v12M18 6v12m-4-4 4 4 4-4',
  layout:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM8 4v16M16 4v16',
  swap:'M3 7h17l-4-4M21 17H4l4 4',
  library:'M4 4h4v16H4ZM11 4v16M14 5l4-1 4 15-4 1z',
  gear:'M10 2h4l.6 2.5 2 .9 2.3-1.1 2.1 3.5-2 1.9v4.6l2 1.9-2.1 3.5-2.3-1.1-2 .9L14 22h-4l-.6-2.5-2-.9-2.3 1.1L3 16.2l2-1.9V9.7L3 7.8l2.1-3.5 2.3 1.1 2-.9ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  sync:'M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 14-3l3 4M20 15a8.5 8.5 0 0 1-14 3l-3-4',
  outline:'M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2',
  notes:'M6 3h13q2 0 2 2v14q0 2-2 2H6q-2 0-2-2V5q0-2 2-2ZM8 3v18M12 8h5M12 12h3M2 7h3M2 12h3M2 17h3',
  file:'M5 4q0-2 2-2h7l5 5v13q0 2-2 2H7q-2 0-2-2ZM14 2v6h5M9 12h6M9 16h5',
  tag:'M3 4q0-1 1-1h8l9 9q1 1 0 2l-7 7q-1 1-2 0l-9-9ZM8 8h.3',
  hash:'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17',
  plus:'M12 5v14M5 12h14',x:'m6 6 12 12M6 18 18 6',
  down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',fold:'m7 3 5 5 5-5M7 21l5-5 5 5',
  unfold:'m7 8 5-5 5 5M7 16l5 5 5-5',sort:'M3 6h11M3 12h8M3 18h5M18 4v16m-4-4 4 4 4-4',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  leftPanel:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM9 4v16',
  rightPanel:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM15 4v16',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon:'M21 14A9 9 0 0 1 10 3a9.2 9.2 0 1 0 11 11Z',
  focus:'M3 9V4h5M16 4h5v5M21 15v5h-5M8 20H3v-5',
  settings:'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  star:'m12 2 3 6.4 7 1-5 5 1.2 7L12 18l-6.2 3.4 1.2-7-5-5 7-1Z',
  dots:'M5 12h.1M12 12h.1M19 12h.1',
  date:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4M17 3v4M3 10h18',
  done:'M21 12a9 9 0 1 1-4-7M8 11l4 4 9-10',
  edit:'m4 16 12-12q1.5-1.5 3 0l1 1q1.5 1.5 0 3L8 20l-5 1ZM14 6l4 4',
  check:'m5 12 4 4L19 6',pin:'m16 3 5 5-3 1-5 6v4l-8-8h4l6-5ZM4 20l5-5',
  split:'M3 5h18v14H3ZM12 5v14',eye:'M2 12q10-16 20 0-10 16-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'
};
function icon(name) {
  return '<svg class="ic '+name+'" aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[name]+'"/></svg>';
}
document.querySelectorAll('[data-icon]').forEach(i => i.outerHTML=icon(i.dataset.icon));
function button(box,label,html,fn,cls=''){
  const el=document.createElement('button');
  el.type='button'; el.className=cls; el.title=label; el.setAttribute('aria-label',label);
  el.innerHTML=html; el.onclick=fn; box.append(el); return el;
}
function text(box,value,cls='') {
  const el=document.createElement('span'); el.className=cls; el.textContent=value;box.append(el);return el;
}
function tool(id,name,label,fn){return button($(id),label,icon(name),fn,'tool')}
const initial=examples.map(([title,tags,blocks,star=false],i)=>({
  title,tags,star,body:blocks.join('\n\n')+'\n',date:'2026-12-'+(29-i)+'  '+['15:20','10:35','18:14'][i%3]
}));
const defaults={l:286,r:228,h:232,font:16,width:900,light:false,left:true,right:true,swapped:false};
const key='omv-design-v1';
let stored;
try{stored=JSON.parse(localStorage.getItem(key))}catch{}
const spaces=stored?.spaces||[sampleSpace(stored?.notes||structuredClone(initial))];
let space=spaces[stored?.current]||spaces[0],notes=space.notes,note=restoreTabs(space);
let prefs={...defaults,...stored?.prefs};
if(stored&&!stored.spaces){
  [prefs.l,prefs.r]=[prefs.r,prefs.l];
  [prefs.left,prefs.right]=[prefs.right,prefs.left];
}
let currentFolder=note.folder;
let ed,baseline,ready=false,selectedTag='',onlyStar=false,sortTitle=false,collapsed=new Set(),outline=[],timer;
const narrow=matchMedia('(max-width:760px)');
let drawer='', targetHeading=null;
const hiddenPane=side=>(narrow.matches?drawer!==side:!prefs[side])||document.body.classList.contains('focus');
function closeDrawer(){if(drawer){drawer='';applyPrefs()}}
narrow.onchange=()=>{drawer='';applyPrefs()};
$('paper').addEventListener('pointerdown',closeDrawer);
const status=(msg,ico='done')=>{$('status').innerHTML=icon(ico);text($('status'),msg)};
function persist(){
  space.last=notes.indexOf(note);
  try{localStorage.setItem(key,JSON.stringify({prefs,spaces,bindings,current:spaces.indexOf(space)}));status('已保存到浏览器')}
  catch{status('仅本次预览','edit')}
}
function readBody(){
  return ed.getCurrentMode()==='sv'?document.querySelector('.vditor-sv').value:ed.getValue();
}
function saveBody(){
  if(!ready)return;
  clearTimeout(timer);timer=null;
  const value=readBody();
  if(value===baseline){
    if($('status').querySelector('.edit'))status('浏览器草稿');
    return;
  }
  note.body=baseline=value;
  note.pending=true;
  note.date=new Date().toLocaleString('sv-SE').slice(0,16);
  persist(); update();
}
function flush(){if(ready&&notes.includes(note))saveBody()}
function changed(){if(!ready||readBody()===baseline&&!timer)return;status('编辑中','edit');clearTimeout(timer);timer=setTimeout(saveBody,260)}
addEventListener('pagehide',flush);
function escapeTitle(str){return str||'无标题笔记'}
function closeMenu(){
  const box=$('popup');
  box.owner?.classList.remove('contextTarget');
  closeFormats();box.hidden=true;box.owner=null;
  layoutButton.setAttribute('aria-expanded','false');
}
function menu(anchor,items,event,target=note){
  const box=$('popup');
  if(!event&&!box.hidden&&box.owner===anchor)return closeMenu();
  closeMenu();box.owner=anchor;box.replaceChildren();
  if(event)anchor.classList.add('contextTarget');
  layoutButton.setAttribute('aria-expanded',String(anchor===layoutButton));
  items.forEach(item=>{
    if(!item)return box.append(document.createElement('hr'));
    const [label,action,on,symbol]=item;
    if(action===showFormats)return exportButton(box,target);
    const b=button(box,label,symbol?icon(symbol):'',()=>{closeMenu(); action()});
    if(symbol==='trash'&&label==='删除')b.className='danger';
    b.onpointerenter=closeFormats;
    text(b,label);
    if(on)b.insertAdjacentHTML('beforeend',icon('check'));
  });
  box.hidden=false;
  const rect=anchor.getBoundingClientRect();
  const room=innerWidth-box.offsetWidth-10;
  if(event){
    box.listTop=$('list').scrollTop;
    const pointer=event.clientX||event.clientY;
    const x=pointer?event.clientX:rect.left+30,y=pointer?event.clientY:rect.bottom;
    box.style.left=Math.max(6,Math.min(x,room))+'px';
    box.style.top=Math.max(6,Math.min(y,innerHeight-box.offsetHeight-6))+'px';
    if(!pointer)box.querySelector('button').focus();
    return;
  }
  const withFormats=box.querySelector('[aria-haspopup]')&&room>180&&rect.left<room+10;
  box.style.left=Math.max(6,Math.min(rect.left,withFormats?room-174:room))+'px';
  box.style.top=Math.max(6,rect.bottom+box.offsetHeight>innerHeight-6?rect.top-box.offsetHeight-4:rect.bottom+5)+'px';
}
document.addEventListener('pointerdown',e=>{
  if(!e.target.closest('.popup')&&($('popup').owner?.classList.contains('contextTarget')||!$('popup').owner?.contains(e.target)))closeMenu()
});
$('list').addEventListener('scroll',()=>{
  const box=$('popup');
  if($('list').contains(box.owner)&&box.listTop!==$('list').scrollTop)closeMenu();
});
addEventListener('resize',closeMenu);
const modes=[['wysiwyg','所见即所得','eye'],['ir','即时渲染','edit'],['sv','源码分屏','split']];
for(const [id,label,symbol] of modes){
  const b=button($('mode'),label,icon(symbol),()=>switchMode(id));
  b.dataset.view=id;
}
function switchMode(m){
  if(!ready||!note.id||m===ed.getCurrentMode())return;
  flush();ready=false;
  document.querySelector('#editor .vditor-toolbar [data-mode="'+m+'"]').click();
  load(note);
}
function renderMode(){
  const m=ed.getCurrentMode();
  for(const b of $('mode').children)b.setAttribute('aria-pressed',String(b.dataset.view===m));
  document.body.classList.toggle('splitview',m==='sv');
}
const palette=['#8da8ff','#b19af7','#61c6b0','#eeaf71','#e78da7','#78badb'];
function allTags(){return [...new Set(notes.flatMap(n=>n.tags))]}
function tagColor(t){return palette[allTags().indexOf(t)%palette.length]}
function filter(t){
  selectedTag=selectedTag===t?'':t;onlyStar=false;$('search').value='';
  showList();revealMatches();
}
function resetFilter(){selectedTag='';onlyStar=false;$('search').value='';renderList()}
function renderList(){
  const query=$('search').value.trim().toLowerCase();
  const visible=notes.filter(matchesFilter);
  if(sortTitle)visible.sort((a,b)=>a.title.localeCompare(b.title,'zh'));
  $('amount').textContent=visible.length;
  $('finder').classList.toggle('filled',!!query);
  $('filter').replaceChildren();
  if(selectedTag||onlyStar){
    const el=button($('filter'),'清除筛选',icon('x'),resetFilter);
    el.prepend(selectedTag?'# '+selectedTag:'已收藏');
  }
  renderTree(visible,!!(query||selectedTag||onlyStar));
  const tags=$('tags');tags.replaceChildren();
  if(!allTags().length)text(tags,'暂无标签','empty');
  $('tagCount').textContent=allTags().length;
  allTags().forEach(t=>{
    const b=button(tags,'筛选标签 '+t,icon('hash'),()=>filter(t),'entry'+(t===selectedTag?' active':''));
    b.style.setProperty('--tag',tagColor(t));text(b,t,'truncate');text(b,notes.filter(n=>n.tags.includes(t)).length,'number');
  });
}
function renderMeta(){
  $('title').value=note.title;
  $('meta').innerHTML=icon('date');
  text($('meta'),note.date);
  if(note.tags.length)text($('meta'),'','sep');
  note.tags.forEach(t=>{
    const b=button($('meta'),'筛选标签 '+t,icon('hash'),()=>filter(t),'chip');text(b,t);b.style.setProperty('--tag',tagColor(t));
  });
  $('favorite').classList.toggle('on',note.star);
  $('favorite').firstChild.title=note.star?'取消收藏':'收藏笔记';
}
function load(n=blankNote('','')){
  if(!ed)return;
  flush();rememberPosition();ready=false;note=n;currentFolder=n.folder;collapsed.clear();targetHeading=null;
  if(notes.includes(n))openTab(n);
  renderTabs();
  ed.setValue(note.body,true);
  ed.clearStack();
  baseline=readBody();
  renderMeta();renderList();renderMode();
  restorePosition(n);
  ready=true;update();
  $('list').querySelector('.active')?.scrollIntoView({block:'nearest'});
  persist();
}
function star(){note.star=!note.star;persist();renderList();renderMeta()}
function create(){createItem('note')}
$('title').oninput=()=>{note.title=$('title').value;note.pending=true;renderList();renderTabs();persist()};
$('title').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();ed.focus()}};
$('search').oninput=revealMatches;
function showList(){
  if(narrow.matches)drawer='left';else prefs.left=true;
  document.body.classList.remove('focus');applyPrefs();
}
function search(){showList();$('search').focus();$('search').select()}
function jump(i){
  closeDrawer();targetHeading=i;
  const h=outline[i].node,p=$('paper');
  if(ed.getCurrentMode()==='sv'){
    const ta=document.querySelector('.vditor-sv');
    const line=ta.value.split('\n').findIndex(x=>x.replace(/^#+\s*/,'')===outline[i].name);
    if(line>=0)ta.scrollTop=line*parseFloat(getComputedStyle(ta).lineHeight);
    const prev=document.querySelector('.vditor-preview');prev.scrollTop+=h.getBoundingClientRect().top-prev.getBoundingClientRect().top-10;
  }else p.scrollBy({top:h.getBoundingClientRect().top-p.getBoundingClientRect().top-20,behavior:'smooth'});
  mark(i);
}
function mark(i){
  const rows=Array.from($('outline').querySelectorAll('.row'));
  const active=rows.findLast(b=>Number(b.dataset.i)<=i);
  rows.forEach(b=>b.classList.toggle('active',b===active));
}
function scroll(){
  const split=ed.getCurrentMode()==='sv';
  const p=split?document.querySelector('#editor .vditor-preview'):$('paper');
  if(!p)return;
  const max=p.scrollHeight-p.clientHeight;
  $('position').textContent='阅读进度 '+(max>0?Math.round(100*p.scrollTop/max):100)+'%';
  if(!outline.length)return;
  if(targetHeading!==null)return mark(targetHeading);
  let i=0;
  outline.forEach(({node},j)=>{if(node.getBoundingClientRect().top<p.getBoundingClientRect().top+50)i=j});
  if(p.scrollTop>0&&p.scrollHeight-p.clientHeight-p.scrollTop<2)i=outline.length-1;
  mark(i);
}
$('paper').onscroll=scroll;
for(const event of ['wheel','pointerdown','keydown','touchstart']){
  $('paper').addEventListener(event,()=>{targetHeading=null},{passive:true});
}
function renderOutline(){
  const box=$('outline');box.replaceChildren();
  if(!outline.length)text(box,'暂无标题','empty');
  let skip=7;
  outline.forEach(({level,name},i)=>{
    if(level>skip)return;
    skip=7;
    const parent=outline[i+1]?.level>level;
    const row=document.createElement('div');row.className=level?'row child':'row';row.dataset.i=i;
    row.style.setProperty('--level',level);
    if(parent){
      button(row,collapsed.has(i)?'展开':'收起',icon(collapsed.has(i)?'right':'down'),()=>{
        if(collapsed.has(i))collapsed.delete(i);else collapsed.add(i);renderOutline();
      },'arrow');
      if(collapsed.has(i))skip=level;
    }
    const b=button(row,name,'',()=>jump(i),'truncate');b.textContent=name;
    box.append(row);
  });
  $('fold').firstChild.innerHTML=icon(collapsed.size?'unfold':'fold');
  mark(0);scroll();
}
function update(){
  $('words').textContent=note.body.replace(/\s/g,'').length.toLocaleString()+' 字符';
  const root=ed.getCurrentMode()==='sv'?document.querySelector('#editor .vditor-preview'):ed.vditor[ed.getCurrentMode()].element;
  const headings=Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'));
  const min=Math.min(...headings.map(h=>Number(h.tagName[1])));
  outline=headings.map(node=>({node,level:Math.min(3,Number(node.tagName[1])-min),name:node.textContent.replace(/^[#\s\u200b]+/,'').trim()}));
  renderOutline();
}
function sizing(){ed?.vditor?.[ed.getCurrentMode()]?.element?.style.removeProperty('padding')}
function applyPrefs(){
  const body=document.body;
  body.classList.toggle('light',prefs.light);
  body.classList.toggle('swapped',prefs.swapped);
  for(const side of ['left','right'])body.classList.toggle('no'+side,hiddenPane(side));
  for(const k of ['l','r','h','font','width'])body.style.setProperty('--'+k,prefs[k]+'px');
  theme.innerHTML=icon(prefs.light?'moon':'sun');
  sizing();
}
// The original pane IDs identify their content even when the columns swap.
function layoutItems(){
  const panes=prefs.swapped?['right','left']:['left','right'];
  const items=panes.map((side,i)=>[
    (i?'右栏 · ':'左栏 · ')+(side==='left'?'笔记列表':'目录'),
    ()=>toggle(side),!hiddenPane(side),i?'rightPanel':'leftPanel'
  ]);
  if(!narrow.matches){
    const visible=panes.some(side=>!hiddenPane(side));
    items.push([visible?'隐藏两侧栏':'显示两侧栏',()=>{
      document.body.classList.remove('focus');
      prefs.left=prefs.right=!visible;applyPrefs();persist();
    },false,'layout']);
  }
  items.push(null,['左右互换',()=>{prefs.swapped=!prefs.swapped;applyPrefs();persist()},false,'swap']);
  return items;
}
function toggle(side){
  if(narrow.matches){
    drawer=drawer===side?'':side;document.body.classList.remove('focus');applyPrefs();return;
  }
  if(document.body.classList.contains('focus')){document.body.classList.remove('focus');prefs[side]=true}else prefs[side]=!prefs[side];
  applyPrefs();persist();
}
function focusMode(){drawer='';document.body.classList.toggle('focus');applyPrefs()}
function changeTheme(){prefs.light=!prefs.light;applyPrefs();persist()}
function resize(grip,k,sign,low,high){
  const g=$(grip);
  g.onpointerdown=e=>{
    const vertical=k==='h',axis=vertical?'clientY':'clientX';
    const pos=e[axis],start=vertical?$('labels').offsetHeight:g.parentNode.offsetWidth;
    g.setPointerCapture(e.pointerId);
    const direction=!vertical&&prefs.swapped?-sign:sign;
    g.onpointermove=ev=>{prefs[k]=Math.round(Math.max(low,Math.min(high(),start+direction*(ev[axis]-pos))));applyPrefs()};
  };
  g.onlostpointercapture=()=>{g.onpointermove=null;persist()};
  g.ondblclick=()=>{prefs[k]=defaults[k];applyPrefs();persist()};
}
function dialog(title,html){
  $('dialog').classList.remove('preferences');
  $('dialog').querySelector('form').onsubmit=null;
  $('dlgTitle').textContent=title;$('content').innerHTML=html;
  $('dialog').showModal();
}
function appearance(){
  $('options').innerHTML='<div id="ranges"></div><div class="actions"><button type="button" id="reset">恢复默认布局</button><button class="primary">完成</button></div>';
  for(const [k,label,min,max] of [['font','正文字号',14,21],['width','正文最大宽度',560,1120],['l','笔记列表宽度',220,420],['r','目录宽度',170,340],['h','标签区域高度',100,400]]){
    const row=document.createElement('label');row.textContent=label;
    const slider=document.createElement('input');slider.type='range';slider.min=min;slider.max=max;slider.value=prefs[k];row.append(slider);
    const num=text(row,prefs[k]+' px');slider.oninput=()=>{prefs[k]=+slider.value;num.textContent=slider.value+' px';applyPrefs();persist()};
    $('ranges').append(row);
  }
  $('reset').onclick=()=>{prefs={...defaults};document.body.classList.remove('focus');applyPrefs();persist();appearance()};
}
function editTags(){
  dialog('当前笔记的标签','<p>用空格或逗号分隔标签</p><input id="tagInput" maxlength="112" autocomplete="off"><div class="actions"><button type="button" id="cancel">取消</button><button type="button" class="primary" id="confirm">保存</button></div>');
  const field=$('tagInput');field.value=note.tags.join(' ');field.focus();
  $('cancel').onclick=()=>$('dialog').close();
  $('confirm').onclick=()=>{note.tags=[...new Set(field.value.split(/[ ,，#]+/).filter(Boolean))];note.pending=true;resetFilter();renderMeta();persist();$('dialog').close()};
  field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('confirm').click()}};
}
function about(){dialog('Oh-My-Vditor · 界面原型','<p>右上角的布局按钮可以隐藏或互换两侧栏。拖动分隔线调整宽度，双击复位。</p><p>示例与修改保存在此浏览器中。工作区路径和同步仅供演示，不读写本机笔记库，也不连接远端。</p><p>在「全局设置 → 快捷键」查看或修改按键。</p>')}
const exportItem=['导出',showFormats];
function noteActions(){
  const target=note;
  return [[target.star?'取消收藏':'收藏笔记',star,false,'star'],['编辑标签',editTags,false,'tag'],
    ['移动到文件夹',()=>createItem('move'),false,'folder'],exportItem,null,
    ['删除',()=>deleteNote(target),false,'trash']];
}
function toggleFavorites(){onlyStar=!onlyStar; selectedTag='';$('search').value='';revealMatches();search()}
const layoutButton=tool('panels','layout','布局',e=>menu(e.currentTarget,layoutItems()));
layoutButton.setAttribute('aria-expanded','false');
layoutButton.setAttribute('aria-controls','popup');
tool('tools','focus','专注模式',focusMode);
const theme=tool('tools','sun','切换明暗主题',changeTheme);
tool('tools','gear','全局设置',()=>settings());
$('closeDialog').onclick=()=>$('dialog').close();
tool('fold','fold','折叠或展开全部目录',()=>{collapsed=collapsed.size?new Set():new Set(outline.map((_,i)=>i));renderOutline()});
tool('trash','trash','最近删除',showTrash);
$('emptyCreate').onclick=create;
$('emptyFind').onclick=search;
$('emptyRestore').onclick=showTrash;
bindTabs();
tool('sort','sort','排序和筛选',e=>menu(e.currentTarget,[['默认顺序',()=>{sortTitle=false;renderList()},!sortTitle],['按标题排序',()=>{sortTitle=true;renderList()},sortTitle],null,['只看收藏',toggleFavorites,onlyStar]]));
bindLibrary();
tool('clear','x','清空搜索',()=>{$('search').value='';renderList();search()});
tool('newtag','plus','编辑当前笔记的标签',editTags);
tool('favorite','star','收藏笔记',star);
tool('more','dots','更多操作',e=>menu(e.currentTarget,noteActions()));
const menus={
  文件:()=>[...newItems(),null,['新建工作区',newSpace],['同步',manualSync],['全局设置',()=>settings()],...(note.id?[null,exportItem]:[])],
  编辑:()=>[['撤销',()=>command('undo')],['重做',()=>command('redo')],null,['搜索笔记',search]],
  视图:()=>[...layoutItems(),null,['专注模式',focusMode,document.body.classList.contains('focus')],['全局设置',()=>settings()]],
  笔记:()=>[...(note.id?[...noteActions(),null,['只看收藏',toggleFavorites,onlyStar]]:newItems()),['最近删除',showTrash,false,'trash']],
  帮助:()=>[['关于原型和快捷键',about]]
};
Object.entries(menus).forEach(([label,items])=>button($('menus'),label,label,e=>menu(e.currentTarget,items())));
const command=t=>document.querySelector('#format button[data-type="'+t+'"]')?.click();
initShortcuts();
resize('leftGrip','l',1,220,()=>420);resize('rightGrip','r',-1,170,()=>340);resize('tagGrip','h',-1,96,()=>innerHeight*.55);
applyPrefs();
status(stored?'已保存到浏览器':'本地示例');
ed=new Vditor('editor',{
  cdn:new URL('../../dist/vendor',location.href).href,lang:'zh_CN',cache:{enable:false},
  mode:'ir',value:note.body,height:'auto',theme:'dark',icon:'ant',undoDelay:250,placeholder:'开始写作…',
  toolbar:['undo','redo','|','headings','bold','italic','strike','|','list','ordered-list','check','quote','|','inline-code','code','link','table','edit-mode'],
  toolbarConfig:{pin:false}, image:{isPreview:false},link:{isOpen:false},
  preview:{mode:'both',delay:100,actions:[],markdown:{sanitize:true},render:{media:{enable:false}},
    hljs:{renderMenu(code,menu){
      const copy=menu.querySelector('span');
      if(!copy)return;
      copy.onpointerdown=e=>e.stopPropagation();
      copy.onclick=async e=>{
        e.stopPropagation();
        try{await navigator.clipboard.writeText(code.textContent);copy.ariaLabel='已复制'}
        catch{copy.ariaLabel='请手动复制'}
        setTimeout(()=>copy.ariaLabel='复制',1500);
      };
    }}
  },
  input:changed,
  after(){
    const bar=document.querySelector('#editor .vditor-toolbar');
    for(const wrapper of Array.from(bar.children)){
      if(wrapper.querySelector('[data-type="edit-mode"]'))continue;
      $('format').append(wrapper);
    }
    ed.clearStack();baseline=readBody();ready=true;renderTabs();renderMeta();renderMode();renderList();update();
    const el=document.querySelector('#editor .vditor-preview');
    if(el)new MutationObserver(()=>{if(ed.getCurrentMode()==='sv')update()}).observe(el,{subtree:true,childList:true});
    if(el)el.addEventListener('scroll',scroll);
    new ResizeObserver(scroll).observe($('editor'));
  }
});
