import {mkdir,mkdtemp,writeFile,readFile,cp} from "node:fs/promises";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
import {statSync} from "node:fs";
import {manifest} from "../m2/fixtures.mjs";
import {register} from "../m2/stage24.mjs";
export const A="周记/本周.md",B="项目甲/周报.md",C="首页.md",D="项目乙/周报.md",E="资料/周报 #1(终).markdown",F="反例.md";
export const originals={
  [A]:'\uFEFF📌 [查看结论](../项目甲/周报.md#结论)\r\n另见 [周报][r]\r\n\r\n[r]: ../项目甲/周报.md "原题"',
  [B]:"# 甲组周报\n\n## 结论\n\n甲库目标\n",
  [C]:"[[项目甲/周报#结论|查阅]]\n",
  [D]:"# 乙组周报\n\n## 结论\n\n另一份\n",
  [E]:"# 资料\n\n## 结果 100%\n\n段落位置[^1]\n\n- 列表位置\n\n[^1]: 脚注内容\n\n|标题|值|\n|---|---|\n|表格位置|一|\n\n![图](./图.png)\n",
  [F]:"`[[本周]]` 和 \\[[本周]] 和 ![[本周]]\n\n```md\n[示例](首页.md) [[本周]]\n```\n\n<div>[[本周]]</div>\n\n![图片](图.png) [附件](说明.txt) [网址](https://example.invalid)\n"
};
// Independently authored expected replacements. No app parser in these checks.
export const moved={
  [A]:'\uFEFF📌 [查看结论](../归档/周报.md#结论)\r\n另见 [周报][r]\r\n\r\n[r]: ../归档/周报.md "原题"',
  [C]:"[[归档/周报#结论|查阅]]\n"
};
export async function fixture(overrides={}){
  const home=await mkdtemp(resolve(".m0-test/refs-"));
  const a=join(home,"甲/中文 库"),b=join(home,"乙/中文 库");
  const files={...originals,...overrides};
  for(const dir of [a,b]){
    await mkdir(join(dir,"归档"),{recursive:true});
    for(const [name,body] of Object.entries(files)){
      await mkdir(join(dir,name,".."),{recursive:true});
      await writeFile(join(dir,name),dir===a?body:"乙库隔离");
    }
    await writeFile(join(dir,"资料/图.png"),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==","base64"));
  }
  await writeFile(join(home,"哨兵.md"),"不变");
  await cp(a,join(home,"备份"),{recursive:true});
  const baseline=manifest(a),other=manifest(b);
  assert.deepEqual(baseline,manifest(join(home,"备份")));
  const metadata=(dir,tree)=>tree.rows.filter(r=>r.sha256).map(({path})=>{
    const {dev,ino,mtimeNs}=statSync(join(dir,path),{bigint:true});
    return [path,dev,ino,mtimeNs];
  });
  const identities=metadata(a,baseline),foreign=metadata(b,other);
  return {a,b,home,files,prepare:dir=>register(dir,{a,b}),read:path=>readFile(join(a,path),"utf8"),
    async verify(unchanged=false){
      if(unchanged){
        assert.deepEqual(manifest(a),baseline);
        assert.deepEqual(metadata(a,baseline),identities);
      }
      assert.deepEqual(metadata(b,other),foreign);
      assert.deepEqual(manifest(b),other);
      assert.equal(await readFile(join(home,"哨兵.md"),"utf8"),"不变");
    }};
}
