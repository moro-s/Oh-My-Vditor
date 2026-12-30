# Oh-My-Vditor

一个以本地 `.md` 文件为中心的开源桌面编辑器原型。你可以在正文中编辑表格、查看公式和流程图，另存后仍能用其他编辑器打开笔记，用 Git 检查修改范围。

> **M0.5 · Windows 测试版**　已支持多文档工作区、三种编辑模式、离线公式和流程图、源码对比及另存新副本。尚无安装包或正式版本。初始说明中的 QinMD 沿用仓库名 Oh-My-Vditor。

[开发与协作](AGENTS.md) · [路线图](RoadMap.md) · [版本与发布](Release.md) · [许可证](LICENSE)

M0.5 已通过 Windows 构建复验。原路径保存、自动保存和草稿恢复处于规划阶段，详见 [M1 开发计划](M1-Plan.md)和[验收标准](M1-Acceptance.md)。

## 想解决的三个问题

- **写起来顺手。** 可在所见即所得、即时渲染和源码分屏之间切换。中文组合输入测试和 Windows 候选窗复测范围见 [M0 验证记录](M0.md)。
- **换工具也能读。** 一个文件夹就是一个笔记库。正文使用普通 Markdown，图片和附件使用相对链接。打开文件、切换模式或预览时不应改写磁盘内容。
- **多台设备都能改。** 计划让每个笔记库独立选择仅本地、WebDAV 或 Git。先做好手动同步和冲突副本，再考虑自动化。断网时本地编辑和保存应继续可用。

例如，在电脑上写好会议记录，粘贴一张截图，再用另一台设备修改结论。若两边都改了同一段，同步应保留两份内容，等你比较后再决定合并结果。

## 技术方案与待验证项

前端采用 Vue 3、TypeScript、Pinia 和 Vite。桌面端使用 Rust + [Tauri 2](https://v2.tauri.app/) + [Vditor](https://github.com/Vanessa219/vditor)。下表包含后续笔记库与同步计划，M0.5 可以同时打开多份文件。

| 层次 | 职责 | 首要验证 |
| --- | --- | --- |
| Vditor | 编辑、切换模式、渲染 GFM 表格、LaTeX 公式和 Mermaid 图 | 中文输入与撤销是否稳定，导出 Markdown 时是否改动无关段落 |
| Tauri | 桌面窗口、系统对话框、前端与 Rust 之间的命令 | 打包后能否离线加载资源，笔记内容能否被限制在授权范围内 |
| Rust | 读写文件、管理附件、检测外部修改、执行同步 | 保存失败能否保留原件，冲突后能否找回双方内容 |

[Vditor 4.0.1](https://cdn.jsdelivr.net/npm/vditor@4.0.1/README.md) 已锁定。编辑器、KaTeX、Mermaid、中文语言包和公式字体由本地构建提供。

## 在 Windows 上运行 M0.5

[界面设计规范](UI-Design.md) · [开发与验收计划](M0.5-Plan.md) · [M0.5 最终复验](M0.5.md) · [定版交互原型](prototypes/workspace/README.md)

需要 [Tauri 2 的 Windows 构建环境](https://v2.tauri.app/start/prerequisites/)、Rust MSVC 工具链、Node.js 与 npm。实测版本为 Rust 1.98.1、Node.js 26.13.1、npm 12.2.3、WebView2 158.0.4370.45。首次安装与编译需要联网取得依赖。

在包含本原型源码的仓库根目录执行以下 PowerShell 命令。

```powershell
npm ci
npm run desktop
.\src-tauri\target\debug\oh-my-vditor.exe
```

启动后会打开[会议记录样例](samples/demo.md)。用 `Ctrl+O` 打开 `.md` 或 `.markdown`，用 `Ctrl+S` 另存为**尚不存在**的文件。点击“对比源码”查看原文、Vditor 原始导出与拟写入的副本。文件读取和写入由系统对话框限定。

- 点击“新建”建立会话笔记或文件夹。笔记列表支持右键操作、搜索和标签筛选。“文件 → 最近删除”可恢复本次会话删除的笔记。关闭标签后仍可点笔记重新打开。
- 标签左侧可固定或取消固定。使用右上角布局按钮换边或隐藏侧栏，拖动分隔线调节尺寸。按 F8 进入或退出专注，Ctrl+, 打开全局设置。Ctrl+Alt+7、8、9 分别切换所见即所得、即时渲染与源码分屏。
- **退出前逐篇另存。** 只有界面偏好与快捷键跨会话保留。更名、移动、删除、标签和收藏仅影响会话。同步和图片、PDF、HTML 导出尚未开放。Markdown 导出走另存副本，保留原始文件。

**请使用测试副本。** 切换模式会重置撤销历史，关闭窗口没有草稿恢复。多处复杂编辑可能触发格式重排提示，建议先在源码分屏核对。附件管理、自动保存和同步尚未实现。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 用 Vite 打包前端并复制离线资源到 `dist` |
| `npm run dev` | 启动 Tauri 开发窗口，前端修改后重新运行以刷新静态副本 |
| `npm run desktop` | 构建内嵌静态资源的调试程序，不生成安装包 |
| `npm run desktop:release` | 生成 Windows 优化版 `src-tauri/target/release/oh-my-vditor.exe` |
| `npm test` | 运行 vue-tsc 严格类型检查，运行 Markdown 保真及 Rust 文件测试 |
| `npm run test:desktop` | 构建并依次运行四组 Windows 测试，验证离线渲染、图片预览、中文输入、[脚注及多级列表保真](tests/footnote.mjs)和[工作区交互及进程重启](tests/workspace.mjs)。每组使用独立的临时配置 |
| `npm run test:webview` | 跳过构建，复测 `M0_TEST_EXE` 指定的本机程序，默认选择调试版 |

**M0 有条件通过。** [Windows 构建 b62a0e2](https://github.com/moro-s/Oh-My-Vditor/actions/runs/52687799081) 已通过脚注、多级列表和 Joplin 图片预览复验。跨段修改仍可能重排表格。遇到提示时请先取消另存并核对“将写入副本”。详见 [M0 验证记录](M0.md)。

打开 Joplin 导出的 Markdown 时，请保留原有目录结构。三种模式可预览行内图片，路径形如 `../../_resources/0123456789abcdef0123456789abcdef.png`。文件名须为 32 位十六进制 ID，支持 PNG、JPEG、GIF 和 WebP。每次打开最多检查 512 处匹配，单图限 8 MiB，合计限 32 MiB。另存仅写 Markdown，不复制图片。将副本移到其他目录可能导致原有相对路径失效。

### 下载 Windows x64 测试构建（远端分支）

M0.5 已合入 `release/v0.1.0`。[Windows Build #7](https://github.com/moro-s/Oh-My-Vditor/actions/runs/52709114511) 的附件内含合并前的本机验收结果，下载版复验见[完整验收报告](M0.5.md)。

登录 GitHub，在 [Actions](https://github.com/moro-s/Oh-My-Vditor/actions) 中打开目标提交对应的 **Windows build** 成功记录，从 **Artifacts** 下载 `Oh-My-Vditor-windows-x64-<提交哈希>`。附件保留 14 天。

解压后在目录中运行 `Get-FileHash ./oh-my-vditor.exe -Algorithm SHA256`，与构建摘要及 `SHA256SUMS.txt` 核对。`SOURCE.txt` 指向源代码提交。程序未签名，需要 WebView2 运行时，请用笔记副本试用。

[工作流](.github/workflows/windows.yml)随 `release/**`、`master` 和 `v*` 标签的推送运行，也检查目标为上述分支的拉取请求。默认分支包含该工作流后，还可在 Actions 页面手动触发。

### 第一份验收样例

将[样例文件](samples/demo.md)复制到空目录并命名为 `before.md`，从应用中打开这份副本。也可以使用从 Joplin 导出的脱敏 Markdown 副本。样例内容如下。

````markdown
# 会议记录

结论是 **下周复测**。

| 项目 | 状态 |
| --- | --- |
| 中文输入 | 待验证 |

行内公式 $E=mc^2$。

```mermaid
flowchart LR
  A[编辑] --> B[保存] --> C[重开]
```
````

先断网打开样例，切换三种模式后不修改直接另存为 `demo.md`。在 PowerShell 中比较两份文件的 SHA-256，结果应为 `True`，以便发现换行符或编码变化。

```powershell
(Get-FileHash -LiteralPath before.md).Hash -eq (Get-FileHash -LiteralPath demo.md).Hash
```

接着用中文输入法把“下周复测”改成“周五复测”，撤销、重做、另存为 `edited.md` 并重开。先比较 `before.md` 和 `demo.md`，再比较 `before.md` 和 `edited.md`。

```sh
git diff --no-index -- before.md demo.md
git diff --no-index -- before.md edited.md
```

第一次比较应无差异。第二次应只显示结论一行变化，表格、公式和流程图源码应保持原样。该命令发现差异时返回 `1`，需要结合输出判断结果。

报告问题时请附上系统与输入法、编辑模式、复现步骤、预期结果和脱敏后的差异。涉及数据丢失风险时，请先保留原件并停止对该笔记库的同步。

## 交付顺序

先验证编辑与保存，再补齐本地笔记库和附件。WebDAV 和 Git 将分别通过双端冲突测试后再开放。移动端客户端、实时协作和自建同步服务暂不列入桌面首版范围。各阶段的完成条件见[路线图](RoadMap.md)，可用版本和升级说明见[发布文档](Release.md)。

## 许可证

项目采用 [GNU Affero General Public License v3.0](LICENSE)。Vditor 是独立的上游项目，采用 [MIT 许可证](https://cdn.jsdelivr.net/npm/vditor@4.0.1/LICENSE)。分发时还需核对随包字体、脚本和其他第三方资源的许可。
