import assert from "node:assert/strict";
import { lstatSync, watch } from "node:fs";
import { join } from "node:path";
import { manifest } from "./fixtures.mjs";

// A Windows folder picker can change a directory's last-access timestamp.
// Never ignore a file event, rename, unknown target or change to a directory's
// identity, creation/modification time, size or mode.
export function observeTree(root) {
  const before=manifest(root);
  function fingerprint(relative){
    const st=lstatSync(join(root,relative),{bigint:true});
    return [st.dev,st.ino,st.birthtimeNs,st.mtimeNs,st.mode,st.size];
  }
  const identity=()=>before.rows.map(({path})=>fingerprint(path));
  const initial=identity();
  const dirs=new Map(before.rows.flatMap(({path},i)=>path.endsWith("/")?[[path.slice(0,-1),initial[i]]]:[]));
  const changes=[];
  const watcher=watch(root,{recursive:true},(event,name)=>{
    const path=name?.replaceAll("\\","/");
    const dir=dirs.get(path);
    if(event==="change" && dir) {
      try {
        assert.deepEqual(fingerprint(path),dir);
        console.log("Directory metadata event with stable identity and mtime",path);
        return;
      } catch { /* Fail closed if the directory vanished or changed. */ }
    }
    changes.push({event,path});
  });
  return {
    close:()=>watcher.close(),
    verify:()=>{
      watcher.close();
      assert.deepEqual(changes,[]);
      assert.deepEqual(manifest(root),before);
      assert.deepEqual(identity(),initial);
      return before.digest;
    },
  };
}
