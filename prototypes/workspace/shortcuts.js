// Prototype-wide bindings, independent of the workspace and appearance preferences.
const actionsByKey=[
  ['search','搜索笔记','Ctrl+K',()=>search()],
  ['note','新建笔记','',()=>create()],
  ['folder','新建文件夹','',()=>createItem('folder')],
  ['focus','专注模式','F8',()=>focusMode()],
  ['settings','全局设置','Ctrl+,',()=>settings()],
  ['sync','同步','',()=>manualSync()],
  ['wysiwyg','所见即所得','Ctrl+Alt+7',()=>switchMode('wysiwyg')],
  ['ir','即时渲染','Ctrl+Alt+8',()=>switchMode('ir')],
  ['sv','源码分屏','Ctrl+Alt+9',()=>switchMode('sv')]
];
const defaultKeys=Object.fromEntries(actionsByKey.map(([id,,combo])=>[id,combo]));
let bindings;
function keyName(e){
  const key=/^Key[A-Z]$/.test(e.code)?e.code.slice(3):
    /^Digit[0-9]$/.test(e.code)?e.code.slice(5):e.code==='Comma'?',':e.key;
  if(!/^([a-z0-9,]|F[1-9]|F1[0-2])$/i.test(key)||e.metaKey)return '';
  return [e.ctrlKey&&'Ctrl',e.altKey&&'Alt',e.shiftKey&&'Shift',key.toUpperCase()].filter(Boolean).join('+');
}
function updateHints(){
  const badge=$('finder').querySelector('kbd');
  badge.textContent=bindings.search.replaceAll('+',' ');
  badge.hidden=!bindings.search;
  badge.title=bindings.search;
  const controls={focus:document.querySelector('#tools .focus').parentElement,
    settings:document.querySelector('#tools .gear').parentElement,sync:$('sync')};
  for(const b of $('mode').children)controls[b.dataset.view]=b;
  for(const [id,b] of Object.entries(controls))b.title=[b.ariaLabel||b.textContent,bindings[id]].filter(Boolean).join(' · ');
}
function initShortcuts(){
  bindings={...defaultKeys,...stored?.bindings};
  updateHints();
  document.addEventListener('keydown',e=>{
    if(e.isComposing||$('dialog').open||e.keyCode===229)return;
    if(e.key==='Escape'){
      if(!$('formats').hidden){closeFormats();$('popup').querySelector('[aria-haspopup]')?.focus();return}
      if(!$('popup').hidden){closeMenu();return}
      closeDrawer();if(document.body.classList.contains('focus'))focusMode();
      return;
    }
    const combo=keyName(e);
    if(!combo)return;
    const action=actionsByKey.find(([id])=>bindings[id]===combo);
    // Prevent Vditor from also handling its original mode shortcuts after remapping.
    if(!action&&!/^Ctrl\+Alt\+[789]$/.test(combo))return;
    e.preventDefault();e.stopPropagation();
    if(action&&!e.repeat&&ready){closeMenu();action[3]()}
  },true);
}
function shortcutForm(){
  const box=$('options');
  box.innerHTML='<div id="keyRows"></div><div id="keyHint" class="hint" role="status"></div>';
  const draft={...bindings},fields=new Map();
  const normal='点击按键后按下新组合。退格清除，Esc 取消录入。';
  const hint=$('keyHint');
  const info=(message=normal)=>{hint.textContent=message;hint.classList.toggle('warning',message!==normal)};
  let recording;
  function stop(){
    if(recording){
      const b=fields.get(recording);
      b.textContent=draft[recording]||'未设置';b.classList.remove('recording');
      recording=null;
    }
    info();
  }
  function start(id){
    stop();recording=id;
    const b=fields.get(id);b.classList.add('recording');b.textContent='请按键…';
  }
  for(const [id,label] of actionsByKey){
    const row=document.createElement('div');row.className='keyRow';$('keyRows').append(row);
    text(row,label);
    const b=button(row,'修改'+label+'快捷键','',()=>start(id),'keyCap');
    fields.set(id,b);b.textContent=draft[id]||'未设置';
    b.onblur=stop;
    b.onkeydown=e=>{
      if(!recording||e.key==='Tab'||e.isComposing)return;
      e.preventDefault();e.stopPropagation();
      if(e.repeat||['Shift','Control','Alt','Meta'].includes(e.key))return;
      if(e.key==='Escape')return stop();
      if(e.key==='Backspace'||e.key==='Delete'){draft[id]='';return stop()}
      const combo=keyName(e);
      if(!combo||(!e.altKey&&!e.ctrlKey&&!/^F\d+$/.test(e.key))){
        return info('请使用 Ctrl 或 Alt 加字母、数字、逗号，或使用功能键。');
      }
      const conflict=actionsByKey.find(([other])=>other!==id&&draft[other]===combo);
      if(conflict)return info(combo+' 已用于「'+conflict[1]+'」，请改用其他组合。');
      if(/^(Ctrl\+([ABCFILNPRSTUVWXYZ0-9]|Shift\+[INTW])|Alt\+F4|F[15]|F11|F12)$/.test(combo)){
        return info('这个组合是常用的系统、浏览器或编辑按键，请换一个。');
      }
      draft[id]=combo;stop();
    };
  }
  stop();
  finishForm(box,'保存',()=>{
    bindings={...draft};updateHints();persist();$('dialog').close();
  });
  const actions=box.querySelector('.actions');
  const reset=button(actions,'恢复默认快捷键','恢复默认',()=>{
    Object.assign(draft,defaultKeys);stop();
    for(const [id,b] of fields)b.textContent=draft[id]||'未设置';
  });
  actions.prepend(reset);
}
