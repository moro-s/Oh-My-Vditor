// Drive the official CLI's file sync and E2EE commands with generated data only.
// The parent sends a one-use random fixture password on stdin, never in argv.
const fs=require('node:fs'), path=require('node:path'), Module=require('node:module');
const [main,phase]=process.argv.slice(2);
const root=process.cwd(), profile=path.join(root,phase), target=path.join(root,phase+'-exchange');
const password=fs.readFileSync(0,'utf8').trim();
if(!/^je-/.test(path.basename(root))||!['A','Self','C'].includes(phase)||!(/^[a-f0-9]{64}$/.test(password)||(phase==='A'&&/^[0-9]{8}$/.test(password))))throw Error('fixture');
const fromCli=Module.createRequire(main);
const model=name=>fromCli('@joplin/lib/models/'+name).default;
const json=(name,data)=>fs.writeFileSync(name,JSON.stringify(data),{flag:'wx'});
async function seed(){
  const Folder=model('Folder'),Note=model('Note'),Tag=model('Tag'),Resource=model('Resource');
  const parent=await Folder.save({title:"资料"});
  const sub=await Folder.save({title:"会议",parent_id:parent.id});
  const notes=[];
  for(const [folder,title] of [[parent,"中文同名"],[sub,"中文同名"],[sub,"空笔记"]]){
    notes.push(await Note.save({title,parent_id:folder.id,body:""}));
  }
  const ids=[];
  for(const [index,name] of ['插图.png','插图.png','附件.pdf','附件.pdf','大附件.bin'].entries()){
    const data=fs.readFileSync('resource'+index);
    const resource=await Resource.save({title:name,filename:name,file_extension:name.split('.')[1],size:data.length,
      mime:['image/png','image/png','application/pdf','application/pdf','application/octet-stream'][index]});
    fs.writeFileSync(Resource.fullPath(resource),data);
    await Resource.setLocalState(resource,{fetch_status:Resource.FETCH_STATUS_DONE});
    ids.push(resource.id);
  }
  const link=(i)=>'['+i+'](:/'+ids[i]+')';
  await Note.save({id:notes[0].id,body:'虚构正文 📝\n\n[下篇](:/'+notes[1].id+')\n!'+link(0)+' !'+link(1)+' '+link(2)+' '+link(3)+' '+link(4)+'\n[失效](:/'+'a'.repeat(32)+')'});
  await Note.save({id:notes[1].id,body:'[上篇](:/'+notes[0].id+')\n!'+link(0)+'\n\n`:/'+ids[0]+'`'});
  for(const title of ['项目','工作'])await Tag.addNoteTagByTitle(notes[0].id,title);
  await Tag.addNoteTagByTitle(notes[1].id,'项目');
}
async function manifest(){
  const result={};
  for(const [type,fields] of Object.entries({Folder:['title','parent_id'],Note:['title','parent_id','body'],Tag:['title'],NoteTag:['note_id','tag_id'],Resource:['title','mime','size']})){
    for(const item of await model(type).all()){
      if(item.encryption_applied)throw Error('encrypted '+type);
      result[item.id]={type};
      for(const f of fields)result[item.id][f]=item[f]??'';
      if(type==='Resource'){
        const data=fs.readFileSync(model(type).fullPath(item));
        result[item.id].sha256=require('node:crypto').createHash('sha256').update(data).digest('hex');
      }
    }
  }
  json(phase+'.json',result);
}
const load=Module._load;
Module._load=function(request,parent,...rest){
  const out=load.call(this,request,parent,...rest);
  if(request==='@joplin/lib/shim'&&out.default)out.default.platformSupportsKeyChain=()=>false;
  if(request.endsWith('command-sync.js')&&!out.wrapped){
    out.wrapped=true;
    const sync=out.prototype.action;
    out.prototype.action=async function(args){
      const Setting=model('Setting');
      Setting.setValue('sync.target',2);
      Setting.setValue('sync.2.path',target);
      Setting.setValue('revisionService.enabled',false);
      const E2ee=fromCli('./command-e2ee');
      const auth=command=>E2ee.prototype.action.call({prompt:async()=>password,stdout:()=>{}},{command,options:{}});
      if(phase==='A'){
        await seed();
        await manifest();
        await auth('enable');
        await auth('enable');
      }
      await sync.call(this,args);
      if(phase!=='A'){
        await auth('decrypt');
        await sync.call(this,args);
        await auth('decrypt');
        await manifest();
      }
    };
  }
  return out;
};
process.argv=[process.execPath,main,'--profile',profile,'sync'];
require(main);
