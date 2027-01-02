import type { useWorkspace, FileData, Note } from "./workspace";
import type { useBooks } from "./books";

type Workspace = ReturnType<typeof useWorkspace>;
type Books = ReturnType<typeof useBooks>;
type Preview = {token:string; writable:boolean; items:Record<string,string>};
type Choice = {selected?:number[]; edits?:string[]; updates?:boolean; confirm_deletes?:string[]};
type Review = {decisions:Record<string,string|{merge:string}>;picks?:Record<string,"local"|"remote">};
type Outcome = {refresh?:boolean;error?:string; verified:number; downloads:Record<string,string>};
type Transport = {
  preview():Promise<Preview>;
  cancel():Promise<void>;
  review?(token:string,choices:Review):Promise<Preview>;
  confirm(token:string,choice:Choice,stillCurrent:()=>Promise<boolean>):Promise<Outcome>;
  open(epoch:string,id:string):Promise<FileData>;
};

export function savedWorkspace(w:Workspace,b:Books,key=b.key){
  const dirty=(n:Note)=>n.draft.text!==n.saved;
  const composing=()=>w.notes.some(n=>w.session(n)?.editor.composing);
  const revisions=()=>JSON.stringify(w.notes.map(n=>[n.id,n.handle,n.revision,n.scope]));
  function check(){
    if(!key || key!==b.key || !w.book) throw Error("workspace");
    if(composing()) throw Error("composing");
    if(w.notes.some(n=>n.conflict || n.recovered || n.retained || n.importing || n.deleted))
      throw Error("unresolved");
  }
  async function drain(save:boolean){
    check();
    for(const n of w.notes) w.session(n)?.editor.refresh();
    const epoch=w.book;
    // An acknowledgement can itself enqueue another checkpoint.
    for(;;){
      const pending=w.notes.map(n=>w.channel(n).settled());
      await Promise.all(pending);
      if(epoch!==w.book) throw Error("workspace");
      if(w.notes.length===pending.length && w.notes.every((n,i)=>pending[i]===w.channel(n).settled())) break;
    }
    check();
    if(save){
      for(const n of w.notes){
        if(!dirty(n) && !n.failure) continue;
        if(!n.node || !n.handle || !await w.channel(n).flush("save")) throw Error("save");
        check();
      }
    }
    const info=await w.catalog();
    check();
    if(epoch!==w.book) throw Error("workspace");
    if(w.notes.some(n=>dirty(n)||n.writing||n.failure)) throw Error("unsaved");
    if(info.drafts.length || info.warnings.length) throw Error("recovery");
  }
  return {dirty,revisions,check,drain};
}

// One session per authorized workspace. Only saved content is eligible.
export function syncSession(w:Workspace,b:Books,io:Transport) {
  const key=b.key;
  let pending:{epoch:string; revisions:string; preview:Preview}|undefined;
  let running=false, needsScan=false;
  const remap=new Map<string,{sha256:string;star:boolean;tags:string[]}>();
  // Restore local metadata only for a verified replacement of this very note.
  // Nothing about favorites or tags is included in a remote operation.
  async function restoreFlags(){
    for(const [path,flags] of remap){
      const node=b.nodes.find(n=>n.path===path && !n.directory)?.id;
      if(!node)throw Error("rescan");
      const file=await io.open(w.book,node);
      const bytes=new TextEncoder().encode(file.text);
      const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
      if(Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("")!==flags.sha256)
        throw Error("rescan");
      if(flags.tags.length && !await b.organize("assign",{node,tags:flags.tags}))throw Error("rescan");
      if(flags.star && !b.prefs.notes[node]?.star && !await b.organize("star",{node}))throw Error("rescan");
      remap.delete(path);
    }
  }
  const {dirty,revisions,check,drain}=savedWorkspace(w,b,key);
  async function exclusive<T>(run:()=>Promise<T>){
    if(running || w.busy) throw Error("busy");
    running=w.busy=true;
    try{return await run();}
    finally{running=w.busy=false;}
  }
  async function invalidate(){
    if(!pending)return;
    pending=undefined;
    await io.cancel();
  }
  function preview(save=false){
    return exclusive(async()=>{
      await invalidate();
      if(needsScan) throw Error("rescan");
      await drain(save);
      const epoch=w.book, snapshot=revisions();
      const plan=await io.preview();
      pending={preview:plan,epoch,revisions:snapshot};
      return plan;
    });
  }

  function review(choices:Review){
    return exclusive(async()=>{
      const plan=pending;
      if(!plan || !io.review)throw Error("stale");
      try{
        await drain(false);
        if(plan.epoch!==w.book || revisions()!==plan.revisions)throw Error("stale");
        const result=await io.review(plan.preview.token,choices);
        check();
        if(plan.epoch!==w.book || revisions()!==plan.revisions)throw Error("stale");
        plan.preview=result;
        return result;
      }catch(e){await invalidate();throw e;}
    });
  }

  // Scanning rotates the epoch and clears indexStatus before scheduling
  // its own index job. Starting another here would invalidate that job.
  function waitForIndex(epoch:string){
    return new Promise<void>((resolve,reject)=>{
      const finish=(ok:boolean)=>{
        unsubscribe();
        clearTimeout(deadline);
        if(ok)resolve();else reject(Error("rescan"));
      };
      const checkIndex=()=>{
        if(w.book!==epoch)finish(false);
        else if(!b.indexing && b.indexStatus)finish(!b.indexError);
      };
      const deadline=setTimeout(()=>finish(false),30000);
      const unsubscribe=b.$subscribe(checkIndex,{detached:true});
      checkIndex();
    });
  }
  async function refresh(){
    check();
    if(w.notes.some(n=>dirty(n)||n.writing||n.failure)) throw Error("unsaved");
    const tabs=w.opened.map(n=>({path:n.relative,mode:n.mode,active:n.id===w.current,
      pinned:n.pinned,scroll:n.scroll,source_scroll:n.sourceScroll}));
    // run takes the busy flag synchronously and rotates the workspace epoch.
    w.busy=false;
    try{
      if(!await b.run("refresh"))throw Error("rescan");
    }finally{w.busy=true;}
    check();
    const epoch=w.book;
    let active=0;
    for(const tab of tabs){
      const node=b.nodes.find(n=>n.path===tab.path && !n.directory);
      if(!node) continue; // confirmed removal
      const file=await io.open(epoch,node.id);
      if(w.book!==epoch)throw Error("workspace");
      const existing=w.notes.find(n=>n.node===node.id);
      // A replaced file has a different identity and is intentionally omitted
      // by normal tab restoration. Rebind only after reading its new handle.
      const n=existing??w.add({...file,node:node.id,scope:epoch,relative:node.path},"",{...tab,key:node.id});
      if(n.saved!==file.text || n.handle!==file.handle || dirty(n))throw Error("rescan");
      if(existing){
        n.images=file.images;
        n.ready=false;
        n.epoch++;
      }
      if(tab.active) active=n.id;
    }
    if(active) w.current=active;
    await restoreFlags();
    await w.rememberBook();
    if(!await b.organize("list"))throw Error("rescan");
    await waitForIndex(epoch);
    needsScan=false;
  }
  async function rescan(){
    needsScan=true;
    try{await refresh();}
    catch(e){
      w.notice="磁盘操作已完成，请重新扫描笔记库";
      throw e;
    }
  }
  function confirm(choice:Choice={}){
    return exclusive(async()=>{
      const plan=pending;
      if(!plan)throw Error("stale");
      try{
        await drain(false);
        if(plan.epoch!==w.book || revisions()!==plan.revisions)throw Error("stale");
        if(!plan.preview.writable)throw Error("unsupported");
      }catch(e){await invalidate();throw e;}
      pending=undefined;
      // A download can outlive the original drain. Recheck the same tabs,
      // workspace and save channels immediately before replacing local bytes.
      const stillCurrent=async()=>{
        try{
          await drain(false);
          return plan.epoch===w.book && revisions()===plan.revisions;
        }catch{return false;}
      };
      const result=await io.confirm(plan.preview.token,choice,stillCurrent);
      for(const node of b.nodes){
        const sha256=result.downloads[node.path], flags=b.prefs.notes[node.id];
        if(sha256 && flags)remap.set(node.path,{sha256,star:flags.star,tags:flags.tags.slice()});
      }
      if(result.refresh ?? (result.verified && Object.values(plan.preview.items).some(v=>v==="download"||v==="delete_local")))
        await rescan();
      if(result.error)throw Error(result.error);
      return result.verified;
    });
  }
  function repair(operation:()=>Promise<{refresh?:boolean}>){
    return exclusive(async()=>{
      await invalidate();
      await drain(false);
      const result=await operation();
      if(result.refresh)await rescan();
    });
  }
  function retryScan(){
    return exclusive(async()=>{
      if(!needsScan)throw Error("no-rescan");
      await rescan();
    });
  }
  return {preview,review,confirm,repair,cancel:()=>exclusive(invalidate),retryScan};
}
