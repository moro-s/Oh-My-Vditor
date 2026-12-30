// Optional, synthetic screenshots for comparing the actual release build.
import {runDesktop} from "../desktop.mjs";
import {register,pick,select,click,menu} from "./stage24.mjs";
import {mkdir,mkdtemp,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
const home=await mkdtemp(resolve(".m0-test/appearance-")),a=join(home,"学习笔记");
const out=join(home,"预览");await mkdir(out);
console.log(out);
const title="MySQL 与 PostgreSQL 的区别";
const example=[
  "## 一、架构设计","### 1.1 MySQL 的线程模型",
  "MySQL 通常为每个连接分配一个工作线程。当短连接数量增多时，线程的创建和切换也会增加开销。",
  "- 多个线程共享进程内存。\n- 使用连接池可以复用已建立的连接。",
  "### 1.2 PostgreSQL 的进程模型","PostgreSQL 为客户端连接分配后端进程。不同进程通过共享内存访问数据页，使用 `shared_buffers` 缓存常用数据。",
  "## 二、索引机制对比","### 2.1 常用索引类型","两者都支持 B-tree 索引。PostgreSQL 也提供 GIN、GiST 等索引，适用于不同的数据类型。",
  "```sql\n-- 为用户邮箱创建普通索引\nCREATE INDEX idx_users_email ON users (email);\n\n-- 为标签数组创建倒排索引\nCREATE INDEX idx_posts_tags ON posts USING GIN (tags);\n```",
  "### 2.2 如何选择索引","先检查查询条件，再考虑写入频率。通过执行计划验证索引的效果。",
  "## 三、数据类型","### 3.1 JSON 数据","### 3.2 数组与枚举","## 四、事务与并发控制","### 4.1 默认隔离级别","### 4.2 并发更新","## 五、选型建议"
].join("\n\n");
const folders={"技术笔记":[title,"Redis 缓存策略","消息队列的设计与实践","HTTP 协议详解","SQL 性能优化实践","索引与执行计划"],"开发工具":["Git 常用命令速查","Docker 网络配置","VS Code 快捷键"],"生活随笔":["京都漫游手记","周末阅读清单"]};
for(const [dir,files] of Object.entries(folders)){
  await mkdir(join(a,dir),{recursive:true});
  for(const name of files)await writeFile(join(a,dir,name+".md"),name===title?example:"## "+name);
}
await runDesktop(async p=>{
  const c=await p.context().newCDPSession(p);
  await c.send("Emulation.setDeviceMetricsOverride",{width:1410,height:900,deviceScaleFactor:1,mobile:false});
  const shot=async name=>{
    await p.mouse.move(6,4);await p.waitForTimeout(250);
    await p.screenshot({path:join(out,name+".png")});
  };
  await pick(p);
  for(const path of ["开发工具/Git 常用命令速查","技术笔记/Redis 缓存策略","技术笔记/"+title])await select(p,path+".md");
  await p.locator(".current .pinTab").click();
  await p.locator('#editor [title="更多操作"]').click();await menu(p,"收藏笔记");
  for(const name of ["数据库","学习笔记","后端开发","系统设计"]){
    await p.locator('button[title="新建标签"]').click();
    await p.locator("#organize input").first().fill(name);
    await p.locator('#organize [type=color]').evaluate((el,color)=>{
      el.value=color;el.dispatchEvent(new Event("input",{bubbles:true}));
    },{"数据库":"#87acff","学习笔记":"#b097ef","后端开发":"#35aa91","系统设计":"#dc9737"}[name]);
    await click(p,"#organize","保存");await p.locator("#organize").waitFor({state:"detached"});
  }
  await p.locator('#editor [title="更多操作"]').click();await menu(p,"编辑标签");
  for(const name of ["数据库","学习笔记"])await click(p,"#organize",name);
  await click(p,"#organize","保存");await p.locator("#organize").waitFor({state:"detached"});
  for(const style of ["modern","compact"])for(const theme of ["dark","light"]){
    const mode=style+"-"+theme;
    await p.locator('#tools [title="全局设置"]').click();
    await click(p,".appearance",style==="modern"?"现代":"紧凑");
    await click(p,".appearance",theme==="dark"?"深色":"浅色");
    await shot(mode+"-settings");await click(p,".preferences","完成");
    await shot(mode);
    await p.locator('#editor [title="更多操作"]').click();await menu(p,"导出");
    assert.equal(await p.locator("#formats button").count(),4);
    await shot(mode+"-menu");await p.keyboard.press("Escape");
  }
},{prepare:d=>register(d,{a})});
