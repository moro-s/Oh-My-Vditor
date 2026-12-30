# Oh-My-Vditor

一个以本地 `.md` 文件为中心的开源桌面编辑器原型。你可以在正文中编辑表格、查看公式和流程图，另存后仍能用其他编辑器打开笔记，用 Git 检查修改范围。

> **M2.2 · Windows 本地开发版**　笔记库现在可以直接编辑和保存，默认开启自动保存。支持新建笔记和嵌套文件夹、整理无引用项目、从最近删除恢复。尚未正式发布，请用测试副本试用。

[开发与协作](AGENTS.md) · [路线图](RoadMap.md) · [版本与发布](Release.md) · [许可证](LICENSE)

M0.5 已通过 Windows 构建复验。M1 已通过 32 项验收，合入 `release/v0.1.0` 后通过 [Windows Build #9](https://github.com/moro-s/Oh-My-Vditor/actions/runs/52734094228) 下载复验。详见 [M1 开发计划](M1-Plan.md)、[验收标准](M1-Acceptance.md)和[实测报告](M1.md)。

本地开发分支的 [M2.0 技术验证](M2.0.md)、[M2.1 只读工作区验证](M2.1.md)和 [M2.2 文件操作验证](M2.2.md)分别记录。后续功能见[开发计划](M2-Plan.md)和[验收标准](M2-Acceptance.md)。应用图标保留在 Windows 标题栏，菜单栏从“文件”开始。

## 想解决的三个问题

- **写起来顺手。** 可在所见即所得、即时渲染和源码分屏之间切换。中文组合输入与 Windows 候选窗的实测范围见 [M1 输入记录](M1.md#输入记录)。
- **换工具也能读。** 一个文件夹就是一个笔记库。正文使用普通 Markdown，图片和附件使用相对链接。打开文件、切换模式或预览时不应改写磁盘内容。
- **多台设备都能改。** 计划让每个笔记库独立选择仅本地、WebDAV 或 Git。先做好手动同步和冲突副本，再考虑自动化。断网时本地编辑和保存应继续可用。

例如，在电脑上写好会议记录，粘贴一张截图，再用另一台设备修改结论。若两边都改了同一段，同步应保留两份内容，等你比较后再决定合并结果。

## 技术方案与待验证项

前端采用 Vue 3、TypeScript、Pinia 和 Vite。桌面端使用 Rust + [Tauri 2](https://v2.tauri.app/) + [Vditor](https://github.com/Vanessa219/vditor)。下表包含后续笔记库与同步计划，M1 可以同时打开并分别保存多份文件。

| 层次 | 职责 | 首要验证 |
| --- | --- | --- |
| Vditor | 编辑、切换模式、渲染 GFM 表格、LaTeX 公式和 Mermaid 图 | 中文输入与撤销是否稳定，导出 Markdown 时是否改动无关段落 |
| Tauri | 桌面窗口、系统对话框、前端与 Rust 之间的命令 | 打包后能否离线加载资源，笔记内容能否被限制在授权范围内 |
| Rust | 读写文件、管理附件、检测外部修改、执行同步 | 保存失败能否保留原件，冲突后能否找回双方内容 |

[Vditor 4.0.1](https://cdn.jsdelivr.net/npm/vditor@4.0.1/README.md) 已锁定。编辑器、KaTeX、Mermaid、中文语言包和公式字体由本地构建提供。

## 在 Windows 上运行开发版

[界面设计规范](UI-Design.md) · [开发与验收计划](M0.5-Plan.md) · [M0.5 最终复验](M0.5.md) · [定版交互原型](prototypes/workspace/README.md)

需要 [Tauri 2 的 Windows 构建环境](https://v2.tauri.app/start/prerequisites/)、Rust MSVC 工具链、Node.js 与 npm。本机 M1 验收使用 Rust 1.100.0、Node.js 26.13.1、npm 12.2.3 和 WebView2 159.0.4402.78。首次安装与编译需要联网取得依赖。

在包含本原型源码的仓库根目录执行以下 PowerShell 命令。

```powershell
npm ci
npm run desktop
.\src-tauri\target\debug\oh-my-vditor.exe
```

### 使用本地笔记库

1. 在左上角“本次会话”或“全局设置 → 工作区”选择“打开笔记库”。也可选“新建工作区”，填写显示名称后选择本机已有目录，或在系统窗口中新建目录。首次打开和浏览不会在库内创建管理文件。
2. 展开左侧笔记树打开 UTF-8 的 `.md` 和 `.markdown` 文件。按 `Ctrl+K` 搜索路径和已扫描正文，点击正文命中会切换到源码分屏并选中文字。`Ctrl+F` 只查当前文档。`Ctrl+H` 可在当前文档替换。库搜索以已保存的正文为准。
3. 切换时点击左上角库名，展开“最近工作区”选另一个库，或在“全局设置 → 工作区”点击对应路径。每个库单独记住标签页、固定状态、模式和滚动位置。
4. 在其他程序改动文件后，回到窗口或点击“重新扫描”。部分项目未加载时可在左侧查看原因。目录被替换时请重新选取。工作区列表中的改名、移除都只影响本机记录。
5. “启动时恢复上次工作区”默认关闭，独立于“保存与恢复 → 启动时恢复文件标签页”。有待恢复草稿时先处理草稿。切库前如有未保存项，可保存、保留草稿或取消。关闭笔记库即可返回本次会话。

### 在库内新建、保存与恢复

- 点击“新建”选笔记或文件夹。文件夹右键可新建子目录，行尾“＋”直接在该目录添加笔记。创建即写入磁盘，未指定扩展名时补 `.md`。已有目标不会被覆盖。
- `Ctrl+S` 直接写回，自动保存沿用“全局设置 → 保存与恢复”。库内 `Ctrl+Shift+S` 另存副本，当前笔记仍绑定原文件。遇到外部修改请先比较磁盘版本，确认合并后再保存。旧文件被替换时请保留草稿或另存副本，再重新打开。
- 右键笔记或文件夹，或点击标题旁的“更多操作”，可更名、移动和删除。确认前先保存待处理的笔记，或取消操作。遇到相关本地引用或无法完整核对的目录时会阻止操作，自动修复链接与库内附件预览留待 M2.3。
- 删除会把完整项目移入库内 `.omv/trash`。从列表的回收站按钮或“笔记 → 最近删除”可恢复。重名请换名或换位置，原父目录缺失请手动选择目标。应用不会接管已有的未知 `.omv`。请同时备份整个库和本机应用恢复目录，保留回收清单与操作记录。

### 单文件编辑

第一次启动会打开[会议记录样例](samples/demo.md)。按 `Ctrl+O` 打开本机 UTF-8 的 `.md` 或 `.markdown` 测试文件。已绑定文件默认停输 2 秒后写回，切换笔记、窗口失焦和关闭时提前保存。按 `Ctrl+S` 立即保存。无改动跳过写盘。可在“全局设置 → 保存与恢复”关闭自动保存、修改延迟、设置默认编辑模式和启动恢复。

- **新建与另存。** 新笔记和内置样例先留恢复草稿，第一次按 `Ctrl+S` 选择新文件名。取消后可继续编辑。按 `Ctrl+Shift+S` 另存为新文件后，当前标签切换到新路径。笔记菜单的“导出 → Markdown”只写副本，保留当前保存目标。已有文件不会被另存操作覆盖。
- **核对修改。** 点击底部“对比源码”查看原文、Vditor 导出和拟写入内容。跨段修改可能重排格式。出现提示时暂停原路径保存，请先对比并另存新文件。切换模式会重建撤销历史。按 `Ctrl+F` 或 `Ctrl+H` 在源码分屏内查找或替换，`Ctrl+K` 搜索当前会话。
- **处理冲突。** 原件在外部改变时，点击底部错误提示或“文件 → 比较磁盘版本”。左侧是磁盘文本，右侧可整理合并结果。确认合并会重新核对原件。尚未决定时可以另存本地稿。遇到只读、拒写、文件消失、链接路径或不支持事务写入的文件系统，请保留缓冲并另存。原路径替换在本机 NTFS 上验证。
- **恢复内容。** 停输 1 秒或持续输入 10 秒后保留已提交内容。只保证恢复最近成功的草稿。异常退出后可预览并恢复到编辑区，核对后手动保存。普通文件替换前备份，保留最近 10 个历史版本。通过“文件”菜单管理最近打开、草稿、当前文件历史。草稿与历史按当前 Windows 用户保存在本机应用数据目录，路径见设置。这些文件含明文正文，不要放进同步目录或作为日志提交。缺失原件的草稿恢复后须另存新文件。损坏的草稿有可用备份时显示上一版，继续编辑写入时将损坏数据隔离到同一私有目录。
- **会话与布局。** 点击“新建”建立笔记或会话文件夹。分组、更名、删除、标签和收藏只影响会话，退出前可从“文件 → 最近删除”恢复。标签左侧可固定。布局按钮可换边或隐藏侧栏，拖动分隔线调节尺寸。按 F8 进入或退出专注，Ctrl+, 打开全局设置。Ctrl+Alt+7、8、9 分别切换所见即所得、即时渲染和源码分屏。
- **退出。** 从“文件 → 退出”或关闭窗口退出。若有未处理项，按笔记选择保存、保留草稿、确认放弃或取消退出。
- 当前只支持单个应用进程使用同一份恢复数据。暂未开放库内附件管理、同步及图片、PDF、HTML 导出。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 用 Vite 打包前端并复制离线资源到 `dist` |
| `npm run dev` | 启动 Tauri 开发窗口，前端修改后重新运行以刷新静态副本 |
| `npm run desktop` | 构建内嵌静态资源的调试程序，不生成安装包 |
| `npm run desktop:release` | 生成 Windows 优化版 `src-tauri/target/release/oh-my-vditor.exe` |
| `npm run desktop:installer` | 在 `src-tauri/target/release/bundle/nsis/` 生成当前用户的 Windows x64 测试安装包。测试机需已装 WebView2，构建时可能联网下载 NSIS 工具 |
| `npm test` | 运行 vue-tsc 严格类型检查，运行 Markdown 保真、检索及 Rust 文件测试。M2.0 使用 Node.js 26，NTFS 临时目录须可创建符号链接和联接 |
| `npm run test:desktop` | 构建并依次运行 Windows 测试，验证离线渲染、图片预览、中文输入、[脚注及多级列表保真](tests/footnote.mjs)、[工作区交互及进程重启](tests/workspace.mjs)、[真实临时文件保存](tests/files.mjs)及[字节保真](tests/fidelity.mjs)。每组使用独立的临时配置 |
| `npm run test:webview` | 跳过构建，复测 `M0_TEST_EXE` 指定的本机程序，默认选择调试版 |
| `npm run test:performance` | 用 `BASELINE_EXE`、`M0_TEST_EXE` 指定两个优化版绝对路径，`BASELINE_NAME`、`CANDIDATE_NAME` 指定名称。兼容原来的 `M05_BASELINE`。预热一次，再测五次 |
| `npm run test:m2:fixtures` | 在 .m0-test 下新建合成库与清单，不读取用户笔记 |
| `npm run test:m2:search` | 在隔离的 WebView2 测量合成库检索原型，程序选择同 test:webview |
| `npm run test:m2:picker` | 构建后人工操作系统目录选择器，依次取消、选择“空目录”、两次选择“中文 库”。其余工作区回归已接入 `test:webview` |
| `npm run test:m2:windows` | 使用测试窗口验证系统粘贴与资源管理器拖放。点击开始会覆盖系统剪贴板，详见[步骤](M2.0.md) |

**M0 有条件通过。** [Windows 构建 b62a0e2](https://github.com/moro-s/Oh-My-Vditor/actions/runs/52687799081) 已通过脚注、多级列表和 Joplin 图片预览复验。跨段修改仍可能重排表格。遇到提示时请先取消另存并核对“拟保存内容”。详见 [M0 验证记录](M0.md)。

在本次会话中单独打开 Joplin 导出的 Markdown 时，请保留原有目录结构。三种模式可预览行内图片，路径形如 `../../_resources/0123456789abcdef0123456789abcdef.png`。文件名须为 32 位十六进制 ID，支持 PNG、JPEG、GIF 和 WebP。每次打开最多检查 512 处匹配，单图限 8 MiB，合计限 32 MiB。另存仅写 Markdown，不复制图片。将副本移到其他目录可能导致原有相对路径失效。

[M1 安装验收工作流](.github/workflows/m1-acceptance.yml)只在 M1 开发分支的相关推送上运行。测试附件里的 `previous.exe` 是升级基准包，`candidate.exe` 是候选安装包，`oh-my-vditor.exe` 是免安装程序。只有基准包内嵌 WebView2 离线依赖。如果仅修改验收脚本，工作流可复用同分支上源码一致、摘要通过校验的附件，下载时请查看[验收报告](M1.md)中的来源构建。所有产物仅供测试。

### 下载 Windows x64 测试构建（远端分支）

M1 合并后的 Windows build 提供免安装程序和合并前的 M1 验收记录。此前 [Windows Build #7](https://github.com/moro-s/Oh-My-Vditor/actions/runs/52709114511) 的附件内含合并前的本机验收结果，下载版复验见[完整验收报告](M0.5.md)。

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

先断网打开样例，切换三种模式后不修改，选择“导出 → Markdown”导出副本 `demo.md`。在 PowerShell 中比较两份文件的 SHA-256，结果应为 `True`，以便发现换行符或编码变化。

```powershell
(Get-FileHash -LiteralPath before.md).Hash -eq (Get-FileHash -LiteralPath demo.md).Hash
```

接着先按 `Ctrl+Shift+S` 另存为 `edited.md`，再用中文输入法把“下周复测”改成“周五复测”，撤销、重做、保存并重开。先比较 `before.md` 和 `demo.md`，再比较 `before.md` 和 `edited.md`。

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
