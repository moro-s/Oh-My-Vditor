import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runDesktop } from "./desktop.mjs";
import { prepareSession } from "./session.mjs";

let a,b;
const demo=await readFile("samples/demo.md","utf8");
const link="_resources/0123456789abcdef0123456789abcdef.png";
const body=demo+"\n![同名图]("+link+")\n\n<script>document.title='unsafe'</script>\n\n![禁止远程](https://invalid.example/image.png)\n";
const next=body.replace("待验证","已通过").replace("mc^2","mc^3").replace("重开","再打开");
const additions=["## 标题","[链接](./示例.md)","- 列表","- [ ] 任务","> 引用","```js\nlet x = 1;\n```"].join("\n\n");
const source="#editor textarea.vditor-sv";
async function images(page,expected) {
  await page.waitForFunction(width=>[...document.querySelectorAll("#editor .vditor-preview img")].some(
    img=>img.naturalWidth===width),expected);
  assert.notEqual(await page.title(),"unsafe");
}
await runDesktop(async (page,context)=>{
  const input=page.locator(source);
  await input.waitFor();
  const requests=[];
  page.on("response",res=>{if(res.url().startsWith("https://")) requests.push(res.url());});
  const png=await page.evaluate(()=>{
    const canvas=document.createElement("canvas");
    return [32,64].map(width=>{canvas.width=width;return canvas.toDataURL().split(",")[1];});
  });
  for(const [i,path] of [a,b].entries()) {
    const img=join(dirname(path),link);
    await mkdir(dirname(img));
    await writeFile(img,Buffer.from(png[i],"base64"));
  }
  // The initial note may still be importing bundled KaTeX. Do not
  // interrupt that request while reloading the newly created fixtures.
  await page.locator("#editor .vditor-preview .katex").first().waitFor();
  await page.locator("#editor .vditor-preview g.node").first().waitFor();
  await page.waitForLoadState("networkidle");
  await page.reload();
  await images(page,32);
  await page.locator(".tabTitle").last().click();
  await images(page,64);
  await page.locator(".tabTitle").first().click();
  await images(page,32);
  await input.fill(next);
  await page.keyboard.press("Control+s");
  await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  await input.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("\n"+additions);
  await page.keyboard.press("Control+s");
  await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  assert.equal(await readFile(a,"utf8"),next+"\n"+additions);
  assert.equal(await readFile(b,"utf8"),body);
  assert.deepEqual(requests,[]);
  await page.locator("#tools [title=全局设置]").click();
  await page.getByText("保存与恢复",{exact:true}).first().click();
  await page.locator(".savePrefs select").first().selectOption("5");
  await page.locator(".savePrefs select").last().selectOption("sv");
  await page.locator(".preferences").getByText("完成").click();
  await page.waitForTimeout(850);
  console.log("E02/W02 source edits, relative images, scripts, offline resources OK");
},{
  blockedImage:"https://invalid.example/image.png",
  async prepare(dir) {
    a=join(dir,"甲","记录.md");
    b=join(dir,"乙","记录.md");
    await prepareSession(dir,[{path:a,text:body},{path:b,text:body,active:false}]);
  },
  async afterRestart(page){
    await images(page,32);
    const preview=page.locator("#editor .vditor-preview");
    await preview.locator(".katex").first().waitFor();
    await preview.locator("g.node").last().waitFor();
    assert.match(await preview.locator("table").first().innerText(),/已通过/);
    assert.equal(await preview.locator(".katex").first().textContent(),"E=mc3");
    assert.equal(await preview.locator("g.node").last().textContent(),"再打开");
    assert.equal(await page.locator(source).inputValue(),next+"\n"+additions);
    await page.locator("#tools [title=全局设置]").click();
    await page.locator("#tabs").getByText("保存与恢复",{exact:true}).click();
    assert.equal(await page.locator(".savePrefs select").first().inputValue(),"5");
    assert.equal(await page.locator(".savePrefs select").last().inputValue(),"sv");
    await page.locator(".preferences").getByText("完成").click();
    const input=page.locator(source);
    await input.fill(next+"\n"+additions+"\n再编辑");
    await page.waitForTimeout(2900);
    assert.equal(await readFile(a,"utf8"),next+"\n"+additions);
    await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
    assert.equal(await readFile(a,"utf8"),next+"\n"+additions+"\n再编辑");
    await page.keyboard.press("Control+n");
    await page.locator("#dialog input").fill("新建测试");
    await page.locator("#dialog").getByText("确定").click();
    await input.waitFor();
    assert.equal(await input.inputValue(),"");
    console.log("E05/W02 persisted options, offline formula and diagram reopen OK");
  },
});
const lines=["开头","标题","链接","列表","任务","引用","代码","最后一段"];
const expected=["开头","## 标题","[链接](https://)","* 列表","* [ ] 任务","> 引用","```\n代码\n```","最后一段"].join("\n\n");
let formatted;
await runDesktop(async page=>{
  const input=page.locator(source);
  await input.waitFor();
  await page.keyboard.press("F8");
  for(const [index,command] of ["headings","link","list","check","quote","code"].entries()) {
    await input.evaluate((el,word)=>{
      el.focus();
      const pos=el.value.indexOf(word);
      if(pos<0) throw Error("Missing target");
      el.setSelectionRange(pos,pos+word.length);
    },lines[index+1]);
    await page.locator("#editor .format button[data-type="+command+"]").click();
    if(command==="headings") await page.locator("#editor .format button[data-tag=h2]").click();
  }
  assert.equal(await input.inputValue(),expected);
  await page.keyboard.press("Control+s");
  await page.waitForFunction(()=>document.querySelector("#state").innerText==="已保存");
  for(const mode of ["ir","wysiwyg","sv"]) await page.locator("#editor [data-view="+mode+"]").click();
  assert.equal(await input.inputValue(),expected);
  await page.locator("#tools [title=全局设置]").click();
  for(const i of [0,1]){
    const slider=page.locator("#ranges input").nth(i);
    await slider.press("Home");
    await slider.press("ArrowRight");
  }
  await page.locator(".preferences").getByText("完成").click();
  await page.waitForTimeout(800);
},{prepare:async dir=>{
  formatted=join(dir,"格式.md");
  await prepareSession(dir,[{path:formatted,text:lines.join("\n\n")}]);
},afterRestart:async page=>{
  assert.equal(await readFile(formatted,"utf8"),expected);
  assert.equal(await page.locator(source).inputValue(),expected);
  await page.locator("#editor [data-view=ir]").click();
  const css=await page.locator("#editor .vditor-ir pre").first().evaluate(el=>[
    getComputedStyle(el).fontSize,getComputedStyle(el.closest("article")).maxWidth]);
  assert.deepEqual(css,["14px","601px"]);
  console.log("E02/E05 six toolbar formats, mode changes, disk, restart, font and width OK");
}});
