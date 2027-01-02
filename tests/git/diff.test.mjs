import test from "node:test";
import assert from "node:assert/strict";
import {highlight,options,pairedLines} from "../../web/gitDiff.ts";

test("align inserted, replaced, removed and repeated lines without losing whitespace",()=>{
  for(const texts of [
    ["开头\r\n相同\r\n旧\r\n相同\r\n尾","新\n开头\n相同\n改\n相同\n尾"],
    ["一\n二\n三\n","一\n三\n"],
    ["甲\n乙\n丙","甲\n丁\n丙"],
    ["","\n"],[null,"\n恢复\n"],["\uFEFF已有\n",null]
  ]){
    const {pairs,a,b,changes}=pairedLines(texts);
    for(const [key,lines] of [["left",a],["right",b]]){
      assert.deepEqual(pairs.map(pair=>pair[key]).filter(n=>n>=0),lines.map((_,i)=>i));
    }
    for(const pair of pairs)if(!pair.changed)assert.equal(a[pair.left],b[pair.right]);
    assert.ok(changes.length&&changes.every(i=>pairs[i].changed&&!pairs[i-1]?.changed));
  }
  assert.deepEqual(pairedLines(["\uFEFF一\r\n","一\n"]).changes,[]);
});

test("highlight Unicode without splitting surrogate pairs and bound large diffs",()=>{
  assert.deepEqual(highlight("a😃b","a😅b"),[["a","😃","b"],["a","😅","b"]]);
  assert.deepEqual(highlight("abc","ab"),[["ab","c",""],["ab","",""]]);
  assert.equal(pairedLines(["\n".repeat(5001),""]),null);
  assert.equal(pairedLines(["a".repeat(530000),"b"]),null);
  assert.equal(pairedLines(["a\n".repeat(1200),"b\n".repeat(1200)]).pairs.length,1201);
});

test("deletion needs an explicit delete step and binary conflicts cannot merge",()=>{
  const local={kind:"attachment"},remote={kind:"attachment"};
  assert.ok(!options({action:"conflict",expected:{local,remote}}).merge);
  assert.deepEqual(options({action:"conflict",expected:{local:null,remote}}),{preserve:"恢复本机文件"});
  assert.equal(options({action:"delete_remote",expected:{local:null,remote}}).delete,"确认删除远端文件");
  assert.equal(options({action:"delete_local",expected:{local,remote:null}}).delete,"确认删除本机文件");
});
