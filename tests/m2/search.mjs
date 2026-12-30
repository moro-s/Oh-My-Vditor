// Benchmark harness for freshly generated fixtures only. The Rust authorization
// boundary, not this synthetic walker, is required before indexing user libraries.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { hash } from "./fixtures.mjs";

const fold = text => text.replace(/[A-Z]/g, c=>c.toLowerCase());
const decoder = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
export function snapshot(root,path) {
  const file=join(root,path);
  const meta=lstatSync(file,{bigint:true});
  if (!meta.isFile() || meta.nlink!==1n) throw Error("Not a single regular file");
  const bytes=readFileSync(file);
  const body=decoder.decode(bytes);
  return {path, body, name:fold(path), text:fold(body), digest:hash(bytes), identity:String(meta.ino)};
}

function *walk(root,signal,dir="") {
  signal?.throwIfAborted();
  for (const entry of readdirSync(join(root,dir),{withFileTypes:true})) {
    signal?.throwIfAborted();
    if (entry.isSymbolicLink()) throw Error("Unexpected link");
    const path=dir ? dir+"/"+entry.name : entry.name;
    if (entry.isDirectory()) {
      if (![".git",".omv","_attachments","_resources"].includes(fold(entry.name))) yield* walk(root,signal,path);
    } else if (/\.(md|markdown)$/i.test(entry.name)) yield snapshot(root,path);
  }
}

function segments() {
  const docs=new Map();
  return {
    put:doc=>docs.set(doc.path,doc),
    remove:path=>docs.delete(path),
    candidates:()=>docs.values(),
    close:()=>docs.clear()
  };
}

function sqlite(file) {
  const db=new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE docs(path TEXT PRIMARY KEY,body TEXT,name TEXT,text TEXT,digest TEXT,identity TEXT)");
    const put=db.prepare("INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?,?)");
    const remove=db.prepare("DELETE FROM docs WHERE path=?");
    const query=db.prepare("SELECT * FROM docs WHERE instr(name,?) OR instr(text,?)");
    return {
      put:d=>put.run(d.path,d.body,d.name,d.text,d.digest,d.identity),
      remove:path=>remove.run(path),
      candidates:q=>query.iterate(q,q),
      transaction:op=>db.exec(op),
      close:()=>db.close()
    };
  } catch(error) { db.close(); throw error; }
}

export function build(root,engine,file,signal) {
  const db=engine==="segments"?segments():sqlite(file);
  try {
    db.transaction?.("BEGIN");
    for (const doc of walk(root,signal)) db.put(doc);
    db.transaction?.("COMMIT");
  } catch(error) { db.close(); throw error; }
  return {...db, query(value) {
    const hits=[], q=fold(value);
    if (!q) return hits;
    for (const row of db.candidates(q)) {
      const name=row.name.indexOf(q);
      const offset=name<0?row.text.indexOf(q):name;
      if (offset<0) continue;
      const field=name<0?"body":"path";
      const snippet=row[field].slice(Math.max(0,offset-20),offset+q.length+20);
      hits.push({path:row.path,field,offset,snippet});
    }
    return hits.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  }};
}
