import test from "node:test";
import assert from "node:assert/strict";
import {triggerAt,filterNotes} from "../../web/referenceSearch.js";
test("trigger respects literal brackets, escaping, embeds and line breaks",()=>{
  for(const s of ["[[", "📌 [[","\\\\[["]) assert.equal(triggerAt(s,s.length),"");
  for(const s of ["[[[", "\\[[", "![[", "[[📌\n", "[[x]]","[["+"a".repeat(121)])assert.equal(triggerAt(s,s.length),undefined);
  assert.equal(triggerAt("前[[周报后",5),"周报");
});
test("duplicates keep stable path order, titles only filter",()=>{
  const a={path:"A/周报.md",title:"甲组周报"},b={path:"B/周报.markdown",title:null};
  assert.deepEqual(filterNotes([a,b],"周报"),[a,b]);
  assert.deepEqual(filterNotes([a,b],"甲组"),[a]);
  assert.deepEqual(filterNotes([a,b],"b/周"),[b]);
  assert.deepEqual(filterNotes([a,b],"未找到"),[]);
});
