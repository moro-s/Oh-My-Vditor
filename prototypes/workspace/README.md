# 三栏笔记界面原型

用 Edge 打开 [index.html](index.html) 即可试用，也可以先看 [1440 × 900 预览图](preview.png)。请保留当前目录结构。页面复用项目在 `dist/vendor` 中构建的 Vditor 资源。如果是首次检出，在仓库根目录依次运行 `npm ci` 和 `npm run build`。

## 标签页与笔记操作

- 点击笔记可在工具栏上方打开标签页，再次点击同一篇会切回原标签。点击标签左侧的图标或右键选择「固定标签」，可以把它放在最前方。再次点击图钉即可取消固定。
- 标签右侧的「×」只关闭标签页，笔记仍在列表里。标签过多时可以横向滚动。打开记录、当前笔记和固定状态按工作区保存。原型切换文档时会重置编辑器的撤销历史。
- 在笔记列表中[右键点击笔记](context-menu.png)，可以更名、移动、导出或删除该笔记。删除前会要求确认。点击笔记列表上方的回收站图标或选择「笔记 → 最近删除」可恢复笔记。
- [右键点击文件夹](folder-menu.png)可添加文档、更名或删除。更名会更新子目录和笔记路径。删除前会显示完整的子文件夹和笔记数量，包括折叠或筛选隐藏的内容。
- 点击[标题旁的「…」](note-menu.png)可以删除当前笔记。文件夹和笔记都可以从「最近删除」中恢复。恢复文件夹时会一并恢复其子目录和笔记，遇到同名文件夹会自动添加「（已恢复）」后缀。
- [全局设置](preferences.png)左侧切换分类，右侧调整选项。

## 试用建议

1. 点击左上角「个人笔记」，选择「新建工作区」，输入虚构的名称和 Windows 路径。工作区之间的笔记、标签和同步设置相互独立。路径只作标识，不访问磁盘。
2. 点击「新建」选择笔记或文件夹，可指定上级目录。点击文件夹行尾的「＋」直接在该目录新建笔记。笔记标题旁的「…」菜单可以移动当前笔记。左侧标签支持筛选，按 `Ctrl + K` 搜索「京都」可以打开带图的示例笔记。
3. 在默认笔记的目录点击「二、索引机制对比」跳到 SQL 代码段。工具栏右侧的三个图标从左到右分别是所见即所得、即时渲染、源码分屏。悬停可查看名称和快捷键。
4. 点击右上角的三栏图标打开[布局菜单](layout.png)，可分别隐藏侧栏或左右互换。拖动分隔线调整宽度，双击恢复默认尺寸。按 `F8` 进入或退出专注模式。点击齿轮或按 `Ctrl + ,` 打开全局设置。
5. 在[同步设置](settings.png)选择 WebDAV 或 Git，保存后点击笔记栏底部的「同步」，预览当前工作区待上传的示例笔记。点击「模拟同步」清空待上传列表，再修改一篇笔记查看变化。服务地址为固定示例，不收集账号、密码或令牌，不发送网络请求。模拟只演示本地笔记的新增和修改，不处理远端变更或冲突。

6. 打开[全局设置中的快捷键页](shortcuts.png)，点击操作右侧的按键，按新组合后保存。退格键清除绑定，Esc 取消录入，「恢复默认」会在保存后生效。快捷键只在原型页面内有效，所有工作区共用。浏览器或操作系统可能优先处理部分组合。

原型只含虚构数据，不连接桌面程序或真实笔记库。草稿、布局和快捷键保存在当前浏览器的 `localStorage` 中，键名为 `omv-design-v1`。浏览器清理数据或移动页面可能导致草稿丢失。请只用示例内容体验布局。

## 导出

从「文件」「笔记」或标题旁的「…」打开[导出子菜单](export.png)，选择格式后由浏览器下载当前笔记。也可以在列表中右键导出另一篇笔记，无需切换标签。

| 格式 | 文件内容 |
| --- | --- |
| 图片 | 白底 PNG 长图，含笔记标题和正文。超长笔记建议改用 PDF 或 HTML |
| Markdown | 原型中的正文，保留图片引用，标题用作文件名，不打包附件 |
| PDF | A4 分页图片，文字不能选中或搜索 |
| HTML | 含标题、正文和样式的静态网页，可离线打开 |

排版导出保留常用 Markdown 结构。插图支持随原型打包的京都示例图和嵌入式位图。其他图片以文字占位，不访问远程地址或本机附件。公式和流程图未做专门排版。请保留 `kyoto-export.js`，用于直接从本地页面离线导出示例插图。

## 应用图标

[蓝紫色折页 V 图标](app-icon.png) 由内置图像生成工具生成，用在原型左上角和浏览器标签页。原始提示词如下。

> Square 1:1 transparent PNG. Design one original high-contrast Windows app icon for a Markdown writing app. A compact sculptural letter V made from two folded paper pages that also read as an open notebook, left page radiant sky blue and right page violet periwinkle. A bright near-white folded corner on the upper right, strong sharp lower point, simple geometric silhouette with softly rounded tips and subtle dimensional gradients in the folds, luminous edges. Premium minimalist productivity software branding. Legible even at 24 pixels. Straight-on, centered, fill 92% of the canvas. No background tile, no shadow outside the mark, no text, no extra letters or elements, no lines, no watermark, no mockup, transparent around the symbol.

## 示例插画

[京都清晨](kyoto.png) 由内置图像生成工具生成，供「京都漫游手记」试排使用。下方保留原始提示词。

> Use case: stylized-concept. A very wide cinematic panoramic horizontal landscape illustration, 3:1 aspect ratio, edge-to-edge, for an illustrated travel journal about Kyoto. Exquisite contemporary Japanese shin-hanga woodblock art in layered ink and gouache on subtly textured fine paper. A small distinctive, perfectly drawn dark traditional five-story Yasaka pagoda on right third with tiled rooftops beneath, a dreamy valley of Kyoto town houses nestled beneath overlapping misty pale sage and muted blue-teal receding hills. A small pale apricot sun and three tiny distant swifts in the airy cream sky left of center, lush deep spruce green trees and slanting pine branches frame the far left, hints of vermilion autumn maple leaves on right edge. Strong readable graphic silhouettes with refined intricate delicate etched details in foreground. Serene luminous warm early morning. Keep key features, including all of the pagoda and sun, in the central 65 percent of the image height so it can crop to a wide 4:1 strip. Artwork only, no text or characters or calligraphy, no signature, no frame, no UI, no photo.
