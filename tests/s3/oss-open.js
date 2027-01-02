// Test WebView only. Navigate before entry. Never inspect input contents.
(async()=>{
  const write=/*write*/false;
  const wait=async selector=>{
    for(let i=0;i<150;i++){
      const el=document.querySelector(selector);
      if(el)return el;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error("settings unavailable");
  };
  const click=async(selector,text)=>{
    const root=await wait(selector);
    [...root.querySelectorAll("button")].find(b=>b.textContent.trim()===text).click();
  };
  (await wait("#space")).click();
  await click("#popup","工作区设置");
  (await wait(".workspaceName")).click();
  await wait('#left [title="重新扫描"]');
  (await wait('#tools [title="全局设置"]')).click();
  await click("#tabs","同步");
  const picker=await wait("#syncMethod:enabled");
  picker.value="S3";
  picker.dispatchEvent(new Event("change"));
  const prefix=await wait('#s3 input[placeholder="notes/workspace"]');
  prefix.value="omv-test";
  prefix.dispatchEvent(new Event("input"));
  const hint=document.createElement("p");
  if(write)prefix.readOnly=true;
  hint.textContent=write?"OSS 读写验收 · 点测试连接后，核对测试桶和随机目录。确认后才写入，不保存绑定。":"OSS 只读验证 · 仅限公网端点，不保存绑定。完成后请关闭窗口。";
  document.querySelector("#s3").prepend(hint);
  document.querySelector("#s3 input").focus();
})();
