// Keep tab order local to the workspace. Titles and folders can change independently.
const scrollPositions=new WeakMap();
function restoreTabs(workspace){
  const items=workspace.notes;
  const selected=workspace.last===-1?null:items[workspace.last]||items[0];
  for(const item of items)item.id??=crypto.randomUUID();
  workspace.openTabs=(workspace.openTabs||[]).filter(id=>items.some(n=>n.id===id));
  if(selected&&!workspace.openTabs.includes(selected.id))workspace.openTabs.push(selected.id);
  return selected||blankNote('','');
}
function openTab(item){
  item.id??=crypto.randomUUID();
  if(!space.openTabs.includes(item.id))space.openTabs.push(item.id);
}
function openNotes(){
  const lookup=new Map(notes.map(n=>[n.id,n]));
  return space.openTabs.map(id=>lookup.get(id)).filter(Boolean)
    .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned));
}
function rememberPosition(){
  if(!note.id||!ready)return;
  scrollPositions.set(note,{
    page:$('paper').scrollTop,
    source:document.querySelector('.vditor-sv')?.scrollTop||0,
    preview:document.querySelector('.vditor-preview')?.scrollTop||0
  });
}
function restorePosition(item){
  const pos=scrollPositions.get(item);
  $('paper').scrollTop=pos?.page||0;
  const source=document.querySelector('.vditor-sv'),preview=document.querySelector('.vditor-preview');
  if(source)source.scrollTop=pos?.source||0;
  if(preview)preview.scrollTop=pos?.preview||0;
}
function removeTab(item){
  const opened=openNotes(),index=opened.indexOf(item);
  if(index<0)return;
  space.openTabs=space.openTabs.filter(id=>id!==item.id);
  delete item.pinned;
  return opened[index+1]||opened[index-1];
}
function closeTab(item){
  if(item.pinned)return;
  const next=removeTab(item);
  if(item===note)load(next);
  else {renderTabs();persist()}
}
function pinTab(item){
  item.pinned=!item.pinned;
  renderTabs();persist();
}
function selectTab(item){
  if(item===note)return;
  expand(item.folder);load(item);
}
function bindTabs(){
  $('tabAdd').onclick=create;
  const bar=$('documents');
  bar.onwheel=e=>{
    if(!e.deltaY||e.ctrlKey||bar.scrollWidth<=bar.clientWidth)return;
    e.preventDefault();bar.scrollLeft+=e.deltaY;
  };
  bar.onkeydown=e=>{
    if(!e.target.matches('[role=tab]'))return;
    const items=openNotes(),i=items.indexOf(note);
    const index={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:items.length-1}[e.key];
    if(index===undefined)return;
    e.preventDefault();selectTab(items[(index+items.length)%items.length]);
    bar.querySelector('[aria-selected=true]')?.focus();
  };
}
function renderTabs(){
  const bar=$('documents');bar.replaceChildren();
  for(const item of openNotes()){
    const current=item===note,label=escapeTitle(item.title);
    const tab=document.createElement('div');
    tab.className='docTab'+(current?' current':'')+(item.pinned?' pinned':'');
    bar.append(tab);
    const pin=button(tab,item.pinned?'取消固定':'固定标签',icon('file')+icon('pin'),()=>pinTab(item),'pinTab');
    pin.setAttribute('aria-pressed',String(!!item.pinned));
    const title=button(tab,label,'',()=>selectTab(item),'tabTitle truncate');
    title.textContent=label;
    title.title=[item.folder,label].filter(Boolean).join(' / ');
    title.setAttribute('role','tab');title.setAttribute('aria-selected',String(current));
    title.tabIndex=current?0:-1;
    if(!item.pinned)button(tab,'关闭标签',icon('x'),()=>closeTab(item),'closeTab');
    tab.onauxclick=e=>{if(e.button===1)closeTab(item)};
    tab.oncontextmenu=e=>{
      e.preventDefault();
      const items=[[item.pinned?'取消固定':'固定标签',()=>pinTab(item),false,'pin']];
      if(!item.pinned)items.push(['关闭标签',()=>closeTab(item),false,'x']);
      menu(tab,items,e);
    };
  }
  bar.querySelector('.current')?.scrollIntoView({block:'nearest',inline:'nearest'});
}
