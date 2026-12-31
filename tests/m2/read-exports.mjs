// Use an independent offline browser, not the app's WebView profile.
import {chromium} from "playwright-core";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {copyFile,mkdtemp,readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const base=resolve(process.argv[2]);
const browser=await chromium.launch({channel:"msedge",headless:true,args:["--disable-background-networking"]});
try{
  for(const mode of ["sv","ir","wysiwyg"]){
    const folder=await mkdtemp(resolve(".m0-test/readback-"));
    const html=join(folder,"单页.html");
    await copyFile(join(base,mode+".html"),html);
    const ctx=await browser.newContext({offline:true});
    const page=await ctx.newPage(),external=[];
    page.on("request",req=>{if(!req.url().startsWith("data:") && req.url()!==pathToFileURL(html).href)external.push(req.resourceType());});
    await page.goto(pathToFileURL(html).href);
    const stats=await page.evaluate(()=>({
      images:[...document.images].map(i=>i.naturalWidth),
      rows:document.querySelectorAll("tr").length, math:document.querySelectorAll("math").length,
      code:document.querySelectorAll(".hljs-keyword").length,
      end:document.body.innerText.endsWith("文末标记"), scripts:document.scripts.length
    }));
    assert.equal(stats.images.length,2);assert.ok(stats.images[0]>100);assert.equal(stats.images[1],32);
    assert.equal(stats.rows,43);assert.equal(stats.math,1);assert.ok(stats.code);
    assert.equal(stats.scripts,0);assert.equal(stats.end,true);assert.deepEqual(external,[]);
    await ctx.close();
    console.log(mode,stats,"external requests",external.length);
    for(const ext of ["html","png","pdf"]){
      console.log(mode,ext,createHash("sha256").update(await readFile(join(base,mode+"."+ext))).digest("hex"));
    }
  }
}finally{await browser.close();}
