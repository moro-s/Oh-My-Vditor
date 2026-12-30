// Browser-only workspaces. Folder paths are labels, never filesystem operations.
function sampleSpace(items){
  const folders=['技术笔记','开发工具','生活随笔'];
  for(const n of items){
    n.folder=n.tags.includes('生活随笔')?folders[2]:n.tags.includes('开发工具')?folders[1]:folders[0];
  }
  return {name:'个人笔记',root:'D:\\Notes\\个人笔记',notes:items,folders,closed:folders.filter(f=>f!==items[0].folder),backend:'local'};
}

function newItems(){
  return [['新建笔记',create,false,'file'],['新建文件夹',()=>createItem('folder'),false,'folder']];
}
function bindLibrary(){
  $('add').onclick=e=>menu(e.currentTarget,newItems());
  $('space').onclick=e=>menu(e.currentTarget,[
    ...spaces.map(s=>[s.name,()=>activate(s),s===space,'library']),
    null,['新建工作区',newSpace,false,'plus'],['工作区设置',()=>settings('space'),false,'settings']
  ]);
  $('sync').onclick=manualSync;
  $('syncStatus').onclick=()=>settings('sync');
}
function renderSpace(){
  $('trash').hidden=!space.trash?.length;
  $('emptySpace').hidden=!!note.id;
  $('emptyMessage').textContent=notes.length?'选择一篇笔记继续编辑':'当前工作区暂无笔记';
  $('emptyFind').hidden=!notes.length;
  $('emptyRestore').hidden=!space.trash?.length;
  $('newtag').hidden=!note.id;
  $('spaceName').textContent=space.name;
  $('space').title=space.name+' · '+space.root;
  $('syncStatus').textContent=space.backend==='local'?'仅本地':space.backend+' · 演示';
}
function activate(next){
  flush();persist();
  space=next;notes=next.notes;
  selectedTag='';onlyStar=false;$('search').value='';
  load(restoreTabs(space));
  persist();showList();
}
function parentOf(path){return path.split('/').slice(0,-1).join('/')}
function withinFolder(path,folder){return path===folder||path.startsWith(folder+'/')}
function joinFolder(parent,name){return parent?parent+'/'+name:name}
function folderExists(path,skip){
  return space.folders.some(f=>f!==skip&&f.toLowerCase()===path.toLowerCase());
}
function folderError(name,path,skip){
  if(!name||/[\\/:*?"<>|]/.test(name)||name.endsWith('.'))return '请输入有效的单级文件夹名称';
  if(folderExists(path,skip))return '该目录下已存在同名文件夹';
}
function expand(path){
  space.closed=space.closed.filter(f=>f!==path&&!path.startsWith(f+'/'));
}
function renderTree(visible,filtered){
  renderSpace();
  const list=$('list');list.replaceChildren();
  function branch(path,level){
    const folders=space.folders.filter(f=>parentOf(f)===path);
    if(sortTitle)folders.sort((a,b)=>a.localeCompare(b,'zh'));
    for(const f of folders){
      const count=visible.filter(n=>withinFolder(n.folder,f)).length;
      if(filtered&&!count)continue;
      const open=!space.closed.includes(f);
      const line=document.createElement('div');line.className='folderLine';list.append(line);
      const row=button(line,f,icon(open?'down':'right')+icon('folder'),()=>{
        currentFolder=f;
        if(open)space.closed.push(f);else expand(f);
        renderList();persist();
      },'entry directory');
      row.setAttribute('aria-expanded',open);
      line.oncontextmenu=e=>{
        e.preventDefault();
        menu(row,[
          ['添加文档',()=>createItem('note',f),false,'plus'],
          ['更名',()=>renameFolder(f),false,'edit'],
          null,['删除',()=>deleteFolder(f),false,'trash']
        ],e);
      };
      row.style.setProperty('--depth',level);
      text(row,f.split('/').at(-1),'truncate');text(row,count,'number');
      button(line,'在「'+f+'」中新建笔记',icon('plus'),()=>createItem('note',f),'quickAdd');
      if(open)branch(f,level+1);
    }
    for(const n of visible.filter(n=>n.folder===path)){
      const row=button(list,escapeTitle(n.title),icon('file'),()=>{
        closeDrawer();if(n!==note)load(n);
      },'entry document'+(n===note?' active':''));
      row.oncontextmenu=e=>{
        e.preventDefault();
        menu(row,[
          ['更名',()=>renameNote(n),false,'edit'],
          ['移动',()=>createItem('move',n.folder,n),false,'move'],
          exportItem,null,['删除',()=>deleteNote(n),false,'trash']
        ],e,n);
      };
      row.style.setProperty('--depth',level);
      text(row,escapeTitle(n.title),'truncate');
      if(n.star)row.insertAdjacentHTML('beforeend',icon('star'));
    }
  }
  branch('',0);
  if(filtered&&!visible.length)text(list,'没有匹配的笔记','empty');
}
function renameNote(target){
  dialog('更名','');
  $('content').append(field('renameTitle','笔记标题',target.title,'输入笔记标题'));
  const input=$('renameTitle');
  finishForm($('content'),'保存',()=>{
    const title=input.value.trim();
    if(!title)return invalid(input,'请输入笔记标题');
    $('dialog').close();
    if(title===target.title)return;
    target.title=title;target.pending=true;
    if(target===note)$('title').value=title;
    renderList();renderTabs();persist();
  });
  input.select();
}
function renameFolder(folder){
  dialog('文件夹更名','');
  $('content').append(field('folderName','文件夹名称',folder.split('/').at(-1)));
  const input=$('folderName');
  finishForm($('content'),'保存',()=>{
    const name=input.value.trim(),path=joinFolder(parentOf(folder),name);
    const error=folderError(name,path,folder);
    if(error)return invalid(input,error);
    $('dialog').close();
    if(path===folder)return;
    flush();
    const rename=f=>withinFolder(f,folder)?path+f.slice(folder.length):f;
    space.folders=space.folders.map(rename);
    space.closed=space.closed.map(rename);
    currentFolder=rename(currentFolder);
    for(const item of notes){
      if(!withinFolder(item.folder,folder))continue;
      item.folder=rename(item.folder);item.pending=true;
    }
    renderTabs();renderList();persist();
  });
  input.select();
}
function confirmDelete(title,message,action){
  dialog(title,'');
  const box=$('content');
  text(box,message,'deleteTitle');
  text(box,'可以从当前工作区的「最近删除」中恢复。','hint');
  finishForm(box,'删除',()=>{
    flush();$('dialog').close();action();
  });
  box.querySelector('.primary').classList.add('deleteConfirm');
  box.querySelector('.actions button').focus();
}
function deleteNote(target){
  confirmDelete('删除笔记','确定要删除「'+escapeTitle(target.title)+'」吗？',()=>{
    const index=notes.indexOf(target);
    if(index<0)return;
    const adjacent=removeTab(target);
    (space.trash??=[]).unshift({item:target,index});
    notes.splice(index,1);
    afterDelete(adjacent||notes.find(n=>n.folder===target.folder&&matchesFilter(n))||notes.find(matchesFilter)||notes[index]||notes.at(-1));
  });
}
function deleteFolder(folder){
  // Count the whole subtree even if the list is currently filtered or collapsed.
  const inside=path=>withinFolder(path,folder);
  const folders=space.folders.filter(inside);
  const items=notes.flatMap((item,index)=>inside(item.folder)?[{item,index}]:[]);
  confirmDelete('删除文件夹','确定要删除「'+folder+'」及其中的 '+(folders.length-1)+' 个子文件夹、'+items.length+' 篇笔记吗？',()=>{
    const ids=new Set(items.map(({item})=>item.id));
    (space.trash??=[]).unshift({folder,folders,items});
    space.folders=space.folders.filter(f=>!inside(f));
    space.closed=space.closed.filter(f=>!inside(f));
    space.openTabs=space.openTabs.filter(id=>!ids.has(id));
    if(inside(currentFolder))currentFolder=parentOf(folder);
    for(let i=items.length-1;i>=0;i--)notes.splice(items[i].index,1);
    afterDelete(openNotes()[0]);
  });
}
function afterDelete(preferred){
  if(selectedTag&&!allTags().includes(selectedTag))selectedTag='';
  if(note.id&&!notes.includes(note)){
    const next=preferred||notes.find(matchesFilter)||notes[0];
    if(!next||!matchesFilter(next))resetFilter();
    if(next)expand(next.folder);
    load(next);
  }else{
    renderList();renderMeta();renderTabs();
  }
  persist();
}
// A parent may have been removed while a separate note or subfolder was in trash.
function ensureParent(path){
  let parent='';
  for(const segment of path.split('/').filter(Boolean)){
    const part=joinFolder(parent,segment);
    const existing=space.folders.find(f=>f.toLowerCase()===part.toLowerCase());
    if(!existing)space.folders.push(part);
    parent=existing||part;
  }
  return parent;
}
function restoreDeleted(entry){
  $('dialog').close();flush();
  const entries=entry.items||[entry];
  let destination;
  if(entry.folder){
    const parent=ensureParent(parentOf(entry.folder));
    const base=joinFolder(parent,entry.folder.split('/').at(-1));
    destination=base;
    for(let i=1;folderExists(destination);i++)destination=base+'（已恢复'+(i===1?'':' '+i)+'）';
    const relocate=path=>destination+path.slice(entry.folder.length);
    for(const folder of entry.folders)space.folders.push(relocate(folder));
    for(const {item} of entries){
      if(destination!==entry.folder)item.pending=true;
      item.folder=relocate(item.folder);
    }
  }else{
    destination=ensureParent(entry.item.folder);
    entry.item.folder=destination;
  }
  for(const {item,index} of entries){
    notes.splice(index,0,item);
    if(item.pinned)openTab(item);
  }
  space.trash.splice(space.trash.indexOf(entry),1);
  expand(destination);resetFilter();
  if(!note.id&&entries.length)load(entries[0].item);
  else {renderMeta();renderTabs()}
  persist();
}
function showTrash(){
  dialog('最近删除','<div id="deletedList"></div>');
  const list=$('deletedList');
  if(!space.trash?.length)text(list,'当前工作区没有已删除的笔记','empty');
  for(const entry of space.trash||[]){
    const row=document.createElement('div'),name=document.createElement('div');
    list.append(row);row.append(name);
    const label=entry.folder||escapeTitle(entry.item.title);
    text(name,label,'truncate');
    text(name,entry.folder?'文件夹 · '+entry.items.length+' 篇笔记':entry.item.folder||space.name,'truncate');
    name.title=label;
    button(row,'恢复','恢复',()=>restoreDeleted(entry));
  }
}
function revealMatches(){
  const query=$('search').value.trim().toLowerCase();
  if(query||selectedTag||onlyStar){
    for(const n of notes.filter(matchesFilter))expand(n.folder);
  }
  renderList();
}
function matchesFilter(n){
  const q=$('search').value.trim().toLowerCase();
  return (!selectedTag||n.tags.includes(selectedTag))&&(!onlyStar||n.star)&&
    (!q||[n.title,n.body,n.folder,...n.tags].join(' ').toLowerCase().includes(q));
}

function blankNote(title,folder){
  return {title,folder,body:'',tags:[],star:false,date:new Date().toLocaleString('sv-SE').slice(0,16)};
}
function field(id,label,value='',placeholder=''){
  const row=document.createElement('label');row.className='field';
  text(row,label);
  const el=document.createElement('input');el.id=id;el.value=value;el.placeholder=placeholder;
  el.maxLength=90;el.autocomplete='off';el.required=true;row.append(el);
  el.oninput=()=>el.setCustomValidity('');
  return row;
}
function invalid(el,message){el.setCustomValidity(message);el.reportValidity()}
function finishForm(box,label,submit){
  const actions=document.createElement('div');actions.className='actions';box.append(actions);
  button(actions,'取消','取消',()=>$('dialog').close());
  const save=button(actions,label,label,null,'primary');save.type='submit';
  $('dialog').querySelector('form').onsubmit=e=>{
    e.preventDefault();submit();
  };
}
function createItem(kind,destination=currentFolder,target=note){
  const folder=kind==='folder',move=kind==='move';
  dialog(move?'移动笔记':folder?'新建文件夹':'新建笔记',
    '<label class="field">所在目录<select id="parent"></select></label>');
  const parent=$('parent');
  parent.add(new Option(space.name+'（根目录）',''));
  for(const f of [...space.folders].sort((a,b)=>a.localeCompare(b,'zh')))parent.add(new Option(f,f));
  parent.value=destination;
  if(move)text($('content'),escapeTitle(target.title),'moveTitle');
  if(!move)$('content').prepend(field('itemName',folder?'文件夹名称':'笔记标题','',folder?'输入文件夹名称':'输入笔记标题'));
  finishForm($('content'),move?'移动':'创建',()=>{
    const dir=parent.value;
    const name=move?target.title:$('itemName').value.trim();
    if(!move&&!name)return invalid($('itemName'),'请输入名称');
    const path=joinFolder(dir,name);
    if(folder){
      const error=folderError(name,path);
      if(error)return invalid($('itemName'),error);
    }
    flush();$('dialog').close();showList();
    if(folder){
      space.folders.push(path);currentFolder=path;expand(path);resetFilter();
      const b=Array.from($('list').querySelectorAll('.directory')).find(el=>el.title===path);
      b?.scrollIntoView({block:'nearest'});b?.focus();
    }else if(move){
      if(target.folder!==dir){target.folder=dir;target.pending=true}
      if(target===note)currentFolder=dir;
      expand(dir);renderList();renderTabs();
    }else{
      const n=blankNote(name,dir);
      n.pending=true;
      if(selectedTag)n.tags.push(selectedTag);
      notes.unshift(n);
      expand(dir);resetFilter();load(n);closeDrawer();ed.focus();
    }
    persist();
  });
  if(!move)$('itemName').focus();
}

function newSpace(){
  dialog('新建工作区','');
  spaceForm($('content'),true);
}
function spaceForm(box,createNew){
  box.append(field('libraryName','工作区名称',createNew?'':space.name,'例如，项目笔记'),
    field('rootPath','工作区目录',createNew?'':space.root,'D:\\Notes\\项目笔记'));
  text(box,'原型只记录路径作为标识，不读取、创建或移动磁盘文件。'+
    (!createNew&&space.backend!=='local'?'更改路径会将此工作区改回仅本地。':''),'hint');
  finishForm(box,createNew?'创建并切换':'保存',()=>{
    const name=$('libraryName').value.trim(),root=$('rootPath').value.trim().replaceAll('/','\\');
    const others=spaces.filter(s=>createNew||s!==space);
    if(!name||others.some(s=>s.name===name))return invalid($('libraryName'),'请输入未使用的工作区名称');
    if(!/^[a-z]:\\[^\\]/i.test(root)||/[<>|?*":]/.test(root.slice(2))||root.split('\\').some(x=>x==='.'||x==='..')){
      return invalid($('rootPath'),'请输入 Windows 文件夹路径，例如 D:\\Notes\\项目笔记');
    }
    const normalize=p=>p.toLowerCase().replace(/\\+$/,'');
    if(others.some(s=>normalize(s.root)===normalize(root)))return invalid($('rootPath'),'该目录已经属于另一个工作区');
    $('dialog').close();
    if(createNew){
      const next={name,root,notes:[blankNote('第一篇笔记','')],folders:[],closed:[],backend:'local'};
      spaces.push(next);activate(next);
    }else{
      if(root!==space.root){space.backend='local';clearSync()}
      Object.assign(space,{name,root});renderSpace();persist();
    }
  });
  if(createNew)$('libraryName').focus();
}

function settings(section='appearance'){
  flush();
  dialog('全局设置','<nav id="tabs" aria-label="设置分类"></nav><section id="settingsPane"><h2 id="settingsTitle"></h2><div id="options"></div></section>');
  $('dialog').classList.add('preferences');
  for(const [key,label,symbol] of [['appearance','外观与编辑','settings'],['space','工作区','library'],['sync','同步','sync'],['keys','快捷键','keyboard']]){
    const tab=button($('tabs'),label,icon(symbol)+label,()=>settings(key));
    tab.classList.toggle('active',key===section);
    if(key===section){$('settingsTitle').textContent=label;tab.setAttribute('aria-current','page')}
  }
  if(section==='appearance')appearance();
  if(section==='space')spaceForm($('options'),false);
  if(section==='sync')syncForm();
  if(section==='keys')shortcutForm();
}

function clearSync(){
  delete space.lastSync;
  for(const n of notes)delete n.pending;
}
function syncForm(){
  const box=$('options');
  box.innerHTML='<div class="context"></div><label class="field">同步方式<select id="backend"><option value="local">仅本地</option><option>WebDAV</option><option>Git</option></select></label><div id="destination"></div>';
  box.firstChild.textContent='当前工作区 · '+space.name;
  const backend=$('backend');backend.value=space.backend;
  function details(){
    const dest=$('destination');dest.replaceChildren();
    if(backend.value==='local'){
      text(dest,'选择 WebDAV 或 Git 后，点击笔记列表下方的「同步」预览变更。每个工作区单独设置。','hint');
      return;
    }
    const git=backend.value==='Git';
    const endpoint=field('endpoint',git?'远程仓库（示例）':'服务地址（示例）',git?'https://git.example.org/demo/notes.git':'https://dav.example.org/notes/');
    endpoint.querySelector('input').readOnly=true;
    dest.append(endpoint,field('target',git?'分支':'远端文件夹',backend.value===space.backend?space.target:git?'main':'personal'));
    text(dest,'仅演示手动同步。不会连接远端或保存凭据，请使用虚构名称。','hint');
  }
  backend.onchange=details;details();
  finishForm(box,'保存',()=>{
    const target=$('target')?.value.trim()||'';
    if(backend.value!=='local'&&!/^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u.test(target)){
      return invalid($('target'),'请填写示例名称，支持文字、数字、下划线、短横线和斜杠');
    }
    if(space.backend!==backend.value||space.target!==target)clearSync();
    space.backend=backend.value;space.target=target;
    renderSpace();persist();$('dialog').close();
  });
}
function manualSync(){
  flush();
  if(space.backend==='local')return settings('sync');
  const pending=notes.filter(n=>!space.lastSync||n.pending);
  dialog('同步预览 · 演示','<div class="context"></div><div id="changes"></div>');
  $('content').firstChild.textContent=[space.name,space.backend,space.target].join('  /  ');
  const box=$('changes');
  text(box,pending.length?'待上传笔记 '+pending.length+' 篇':'没有待上传的笔记','summary');
  for(const n of pending)text(box,[n.folder,escapeTitle(n.title)].filter(Boolean).join(' / '),'truncate');
  text($('content'),(space.lastSync?'上次模拟同步 '+space.lastSync+'。':'')+'此处仅模拟本地变更，不会上传或下载文件。','hint');
  if(pending.length){
    finishForm($('content'),'模拟同步',()=>{
      space.lastSync=new Date().toLocaleString('sv-SE').slice(0,19);
      for(const n of pending)delete n.pending;
      persist();$('dialog').close();manualSync();
    });
  }else{
    const actions=document.createElement('div');actions.className='actions';$('content').append(actions);
    button(actions,'完成','完成',()=>$('dialog').close(),'primary');
  }
}
