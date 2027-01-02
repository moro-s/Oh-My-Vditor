// S311: retain the same private data, workspace identity and WebView across versions.
import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {runDesktop} from "../desktop.mjs";
import {pick,invoke,scan,byPath} from "../m2/stage24.mjs";
import {hash} from "../m2/fixtures.mjs";
import baseline from "../m6/baseline.json" with {type:"json"};

export async function audit(dir,keys){
  let count=0;
  for(const file of await readdir(dir,{withFileTypes:true})){
    assert.ok(!file.isSymbolicLink());
    const path=join(dir,file.name);
    if(file.isDirectory())count+=await audit(path,keys);
    if(file.isFile()){
      const bytes=await readFile(path);
      for(const value of [...keys,"X-Amz-Signature=","AWS4-HMAC-SHA256 Credential="]){
        for(const encoding of ["utf8","utf16le"])
          assert.ok(!bytes.includes(Buffer.from(value,encoding)),"private request in diagnostic data: "+file.name+" marker "+keys.indexOf(value)+" "+encoding);
      }
      count++;
    }
  }
  return count;
}

export async function exercise({args,prepare,configs,open,click,setup,keys,a,server,lines}){
  const old=resolve(process.env.BASELINE_EXE||".m0-test/accept-2bb25ab/windows/oh-my-vditor.exe");
  assert.equal(hash(await readFile(old)),baseline.exe);
  const current=process.env.M0_TEST_EXE;
  const startArgs=[];
  let profile,stage=0,text="离线笔记\n";
  const note=join(a,"本地.md");
  const offline=async(p,label)=>{
    const call=invoke(p);
    const previous=await p.evaluate(()=>document.querySelector("#app").__vue_app__.config.globalProperties.$pinia._s.get("workspace").book);
    const tree=await scan(call,"a",previous||null);
    const node=byPath(tree,"本地.md");
    const doc=await call("open_node",{epoch:tree.epoch,id:node});
    assert.equal(doc.text,text);
    text+=label+"\n";
    await call("library_io",{epoch:tree.epoch,request:{action:"save_document",handle:doc.handle,node,text}});
    assert.equal(await readFile(note,"utf8"),text);
    console.log("S311 offline",label,hash(text));
  };
  const upgraded=async p=>{
    await pick(p,0);
    await open(p);
    const picker=p.locator("#syncMethod:enabled");
    await picker.selectOption("S3");
    const area=p.locator("#s3");
    for(const [i,v] of ["https://127.0.0.1:"+setup.port,"us-east-1","test-notes","notes"].entries())
      await area.locator("input").nth(i).fill(v);
    await area.locator("select").selectOption({label:"路径式"});
    await area.getByLabel("Access Key ID").fill(keys[0]);
    await area.getByLabel("Secret Access Key").fill(keys[1]);
    await click(p,"测试连接");
    await click(p,"确认保存绑定");
    await area.getByText("断开绑定").waitFor();
    try{
      assert.ok(JSON.parse((await configs())[0]).s3);
      assert.equal(await readFile(note,"utf8"),text);
    }finally{
      await click(p,"断开绑定");
      await click(p,"确认断开");
      await picker.waitFor();
    }
    assert.deepEqual(JSON.parse((await configs())[0]),{binding:null,retired:[]});
    await p.keyboard.press("Escape");
    await offline(p,"新版断开后");
  };
  process.env.M0_TEST_EXE=old;
  try{
    await runDesktop(p=>offline(p,"旧版建档"),{
      args:startArgs,prepare:async dir=>{profile=dir;await prepare(dir);},
      beforeRestart:async web=>{
        await new Promise(resolve=>setTimeout(resolve,2000));
        if(stage++===0){
          process.env.M0_TEST_EXE=current;
          startArgs.push(...args);
        }else{
          process.env.M0_TEST_EXE=old;
          startArgs.length=0;
          console.log("S311 inspected files",await audit(profile,keys),await audit(web,keys));
        }
      },
      afterRestart:[upgraded,async p=>{
        await offline(p,"旧版回退后");
        assert.deepEqual(JSON.parse((await configs())[0]),{binding:null,retired:[]});
        server.stdin.write("{}\n");
        assert.equal(JSON.parse((await lines.next()).value).writes,0);
        console.log("S311 rollback completed, zero writes");
      }]
    });
  }finally{process.env.M0_TEST_EXE=current;}
}
