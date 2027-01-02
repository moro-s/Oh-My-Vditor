# Oh-My-Vditor 协作指南

本指南适用于整个仓库。项目文档集中在 `docs/`，命令默认在仓库根目录执行。默认用简体中文维护项目文档和说明验证结果。代码标识符、命令、报错与上游 API 保留原文。

## 开始工作

1. 阅读 [README.md](../README.md)、[RoadMap.md](RoadMap.md) 和 [Release.md](Release.md)。区分已实现行为、计划和待验证假设。版本号以实际标签与发布记录为准。
2. 先运行 `git status --short --branch` 和 `git ls-files`，检查相关目录是否有更具体的协作说明。先读再改，保留他人的未提交变更。
3. 选择一个可复现的场景，说明预期结果。若改动影响保存、同步或数据格式，先准备输入样例、预期差异与恢复办法。
4. 仅修改当前任务所需内容。不要顺带格式化整库、替换技术栈、修改许可证或发布版本。

Windows 单文件编辑以 M1 为基线。Vue 3 入口在 `web/main.ts`，Pinia 会话在 `web/workspace.ts`，Vditor 适配在 `web/editor.ts`，保存调度在 `web/saving.ts` 和 `web/persistence.ts`，静态资源构建在 `scripts/build.mjs`。Rust 入口在 `src-tauri/src/main.rs`，文件事务与恢复分别在 `storage.rs` 和 `vault.rs`。依赖以 npm 和 Cargo 锁文件为准，避免直接改生成的 `dist/`、`src-tauri/target/` 和依赖目录。

- 在根目录运行 `npm ci`，日常使用 `npm run dev`。前端文件改动后重新构建静态副本。
- 运行 `npm test`（含 `vue-tsc` 类型检查），再运行 `cargo fmt --manifest-path src-tauri/Cargo.toml --check` 和 `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings`。
- [Windows 工作流](../.github/workflows/windows.yml)执行上述检查，再用 `npm run desktop:release` 构建优化版并上传带校验值的测试附件。WebView2 桌面回归在本地运行。
- M2.7 的自动化用例随 `npm run test:webview` 执行。指定 `M0_TEST_EXE` 为 Windows 优化版后，用 `npm run test:references:performance` 单独测量大库。真实输入需另运行 `npm run test:references:windows` 并按窗口提示操作，自动演练不算人工通过。
- M3 同步专项在本机普通优化构建后运行 `npm run test:sync:pair` 和 `npm run test:sync:performance`。前者覆盖 SY01–SY06 的自动化部分，单独复跑三方比较用 `npm run test:sync:compare`，执行与保存队列用 `npm run test:sync:execute`，冲突和引用用 `npm run test:sync:conflicts`，中断恢复用 `npm run test:sync:recovery`。恢复专项根据进程信号注入故障，只终止本次创建的测试子进程。需要允许修改临时私有目录的 ACL，脚本在结束禁写测试时还原权限。执行专项需要本机支持 NTFS 事务，测试控制器只在隔离 WebView 中加载。单独复跑工作区交互用 `npm run test:sync:ui`，人工键鼠与微软拼音用 `npm run test:sync:manual`。只在桌面空闲时串行运行，组合事件演练不能替代真实选词。仅使用启动器新建的临时目录，保留每次打印的证据目录。所需权限、范围与局限见 [M3.0 报告](M3.0.md)、[M3.1 报告](M3.1.md)、[M3.2 报告](M3.2.md)、[M3.3 报告](M3.3.md)、[M3.4 报告](M3.4.md)和 [M3.5 报告](M3.5.md)。
- M3.6 使用 `npm run test:sync:journey`、`npm run test:sync:responsive`、`npm run test:sync:scroll` 和 `npm run test:sync:rollback`。单独安排 `npm run test:sync:throughput`，避免同时运行其他性能测试。回退、性能对照及 `npm run test:sync:audit` 需设置 `BASELINE_EXE` 指向已核验的 #13。`npm run test:sync:display` 需要操作人先切换指定的 Windows 显示设置。证据路径与顺序见 [M3 验收标准](M3-Acceptance.md)和[总报告](M3.md)。
- 桌面回归前关闭自己启动的调试程序，运行 `npm run test:desktop`。测试使用独立的 WebView2 和恢复目录，目录权限与联接用例只操作临时副本。对照 [M1 验收标准](M1-Acceptance.md) 区分 WebView 组合事件与系统拼音选词。
- 使用 Node.js 26 运行直接加载 TypeScript 的调度测试。运行 `npm run desktop:installer` 生成需要预装 WebView2 的当前用户 NSIS 测试包。性能测试设置 `BASELINE_EXE` 和 `M0_TEST_EXE` 为两个优化版的绝对路径，用 `BASELINE_NAME` 和 `CANDIDATE_NAME` 明确名称后运行 `npm run test:performance`。
- [M2.0 技术验证](M2.0.md)使用 Node.js 26、Windows NTFS 和可创建文件符号链接与目录联接的测试环境。用 `npm run test:m2:fixtures` 创建合成库，`npm run test:m2:search` 单独测量检索。真实剪贴板和资源管理器拖放需另跑 `npm run test:m2:windows`，仅在操作人同意替换剪贴板时点击开始。不要将自动事件计为系统操作。
- [M2.1](M2.1.md) 的只读库命令在 `src-tauri/src/library.rs`，工作区状态在 `web/books.ts`。`npm run test:webview` 包含预置临时授权和目录权限回归。另跑 `npm run test:m2:picker`，用系统窗口实选脚本创建的临时目录。两者串行执行，均可通过 `M0_TEST_EXE` 指定优化版。只读验证要核对监视事件、文件身份、修改时间和清单。
- [M2.2 文件操作](M2.2.md)在 `src-tauri/src/members.rs` 和 `src-tauri/src/operations.rs`。`npm test` 包含子进程中断与重试。`npm run test:webview` 依次执行 [库内操作](../tests/m2/operations.mjs)和[权限与冲突](../tests/m2/protection.mjs)等测试。只允许在独立的 NTFS 测试副本修改权限、建立联接或构造损坏清单。
- [M2.3 引用与附件](M2.3.md)的链接修复和导入故障测试随 `npm test`、`npm run test:webview` 执行。另跑 `npm run test:m2:attachments` 验证系统粘贴、拖放和默认应用打开。可加 `-- --paste-only` 或 `-- --drop-only` 分开补验。操作人同意替换剪贴板后才点开始，仅使用本次生成的测试文件。按[复跑说明](M2.3.md#复跑与恢复)用随机后缀验证无关联提示，不要更改系统关联。
- [M2.4 整理与检索](M2.4.md)的整理、索引和合成迁移测试随 `npm run test:webview` 串行运行。按[复跑说明](M2.4.md#复跑)单独测试脱敏副本和隔离 Joplin CLI 导出。只允许打开脚本生成并逐字节核验的 PDF、TXT。私有样本禁用错误截图与正文输出，不使用真实笔记库或同步目录。
- [M2.5 与 M2.6 复验](M2.md#复跑)须串行运行。`npm run test:m2:appearance` 仅使用合成笔记。`npm run test:m2:native-export` 要求 PowerShell 7 和可交互的 Windows 桌面，限制目标为测试进程的导出窗口和新建临时目录。导出回读使用独立离线浏览器和 PDF 查看器。性能测量期间不要并行启动其他桌面回归。
- 参照 [M1 专用工作流](../.github/workflows/m1-acceptance.yml)和[安装验收脚本](../tests/installer.ps1)，仅在 GitHub 托管的全新 Windows x64 虚拟机中使用 `-CleanDisposableVM`。核对安装附件来源与摘要后，在本机运行 `node tests/upgrade.mjs <旧版程序路径> <候选程序路径>` 验证真实草稿恢复，两个参数均指向免安装程序。
- 先运行 `npm run build`，再运行 `node tests/picker-flow.mjs`，在临时源码副本中只替换选址结果，复测桌面保存与导出。原生对话框验证用 `node tests/native.mjs`，需要操作人员在各窗口按提示选址。
- 复验 Actions 附件时，核对来源和 SHA-256 后，在临时 PowerShell 会话中将 `$env:M0_TEST_EXE` 设为下载的程序绝对路径，执行 `npm run test:webview`。检查日志中的程序路径。

- M4.0 先构建普通优化版。按 [M4.0 报告](M4.0.md)准备 #14、非 root 的 Ubuntu 24.04 WSL 和固定摘要的离线包。比较器用 `npm run test:webdav:compare`，普通版隔离和升级用 `npm run test:webdav:desktop`，Windows 原生能力用 `npm run test:webdav:windows`，真实服务探测和固定清单分别用 `npm run test:webdav:probe`、`npm run test:webdav:fixture`。桌面测试需空闲交互桌面，凭据框自动取消，不输入内容。不得传入个人账号、现用服务或笔记目录。

- M4.1 按 [绑定验证](M4.1.md)准备隔离环境。运行 `npm run test:webdav:binding`，`npm run test:webdav:manual` 仅用于旧版原生框测试，当前设置页使用下方 inline 分组。普通优化构建后用 `npm run test:webdav:settings` 检查设置与重启。交互测试串行运行。测试 CA 仅在隔离的 Rust 测试程序中使用，不能导入系统信任库。
- M4.2 按 [远端读取验证](M4.2.md)使用同一套固定包。`npm run test:webdav:reading` 只运行 DAV03。先构建普通优化版，再单独运行 `npm run test:webdav:preview`。仅在测试进程和临时服务确认随机探测，禁止指定日常远端或导入测试 CA。
- M4.3 按 [传输与竞争验证](M4.3.md)准备普通优化版和隔离环境后运行 `npm run test:webdav:transfer`。每个新服务实例先验证并发条件和中断行为，失败即停。`OMV_DAV04` 可按场景名前缀筛选，仅用于补测。禁止把单请求工作线程之外的配置视为已通过，不允许用真实端点替换测试目标。
- M4.4 按[冲突与恢复验证](M4.4.md)准备普通优化版、非 root WSL 与隔离服务，运行 `npm run test:webdav:recovery`。仅补测时按场景名前缀设置 `OMV_DAV05`，结束后移除。故障代理、进程强退、目录禁写和索引只读仅作用于自动创建的测试副本。
- M4.5 按[工作区验证](M4.5.md)运行 `npm run test:webdav:workspace`。用 `OMV_DAV06` 选择待补场景。先构建静态资源，使用隔离的 WebView2、凭据和 HTTPS 服务。模拟组合事件与视口不能代替人工输入和真实 Windows 缩放。普通构建不设置服务准入摘要。
- M4.6 按[综合验收记录](M4.md)准备 #14 和隔离服务。新增入口为 `npm run test:webdav:delivery`、`npm run test:webdav:handoff`、`npm run test:webdav:throughput`、`npm run test:webdav:regression` 和 `npm run test:webdav:audit`。先核对本地证据，再补未过项。正式计时独占机器，原始记录留在临时库，提交前只保留脱敏清单。

- M5.0 按 [Git 方案验证](M5.0.md#复现步骤)准备系统 Git 与测试专用 Python 环境。新增 Rust 检查用 `npm run test:git:runtime`，优化版检查用 `npm run test:git:desktop`，隔离服务比较与竞争用 `npm run test:git:lab`。只测试脚本新建的仓库和回环服务，不传入外部路径、账号或地址，不改变系统信任。
- M5.1 见[绑定与认证验收](M5.1.md#复现步骤)。仅运行新增 Rust 检查用 `npm run test:git:binding`。构建本机优化版后，用 `npm run test:git:settings` 检查临时克隆、令牌输入、绑定和后端互斥。设置 `OMV_GT02` 为 `inline` 可单测 WebDAV 和 Git 的设置页凭据输入。只使用脚本生成的虚构值。
- M5.2 见[获取与预览验收](M5.2.md#复现步骤)。用 `npm run test:git:preview` 单测对象、路径、操作状态和复核票据。构建本机优化版后，用 `npm run test:git:inspection` 验证回环 HTTPS 预览和用户仓库不变性。可用 `OMV_GT03` 筛选未过组，只用脚本生成的测试库、临时证书和虚构凭据。
- M5.3 按[提交与传输验收](M5.3.md#复现步骤)执行 `npm run test:git:commit` 和 `npm run test:git:transfer`。需要支持 NTFS 事务的本地临时目录。只能使用脚本新建的工作区和开启禁止删除及非快进保护的临时裸库。不得将测试写入权限用于其他仓库。
- M5.4 按[冲突与历史验收](M5.4.md#复现步骤)运行 `npm run test:git:review` 和 `npm run test:git:conflicts`。双端桌面测试需要本机优化构建和独立配置。只允许在脚本新建的临时裸库注入拒推、第三方更新和历史改写。用 `OMV_GT05` 筛选缺证组。
- M5.5 按[恢复与工作区验收](M5.5.md#复现步骤)运行 `npm run test:git:journal` 和 `npm run test:git:recovery`。用 `OMV_GT06` 选择缺证组。人工补验见 [M5 报告](M5.md#人工补验)，设置 `OMV_GT_MANUAL` 为 `entry`、`push` 或 `merge` 后串行运行 `npm run test:git:manual`。只在临时库中检查真实交互，不模拟选词或改变系统缩放。进程中断、文件独占及临时拒写只在脚本创建的隔离目录和子进程执行。不得把用户仓库、凭据或日常配置传给脚本。
- M5.6 按[综合验收报告](M5.md#复现与审计)串行执行。普通 Windows 优化版与 #15 用于 `npm run test:git:upgrade` 和 `npm run test:git:regression`。双端验证用 `npm run test:git:delivery`，`OMV_GT07` 指定逗号分隔的缺证组，计时组 `time0` 至 `time5` 须独占运行。仅使用脚本自动创建的临时库和虚构凭据。只读核对已留存证据用 `npm run test:git:audit`，缺少原始文件时保留待验，不用旧摘要代替实测。

- M6.1 按[内部安装报告](M6.1.md)和[客户端手册](M6.1-Windows.md)验收。仅获授权的 M6 分支推送才可运行[打包](../.github/workflows/m6-package.yml)与[临时机验收](../.github/workflows/m6-install.yml)。先核对来源与下载摘要，更新 [internal.json](../tests/m6/internal.json) 后由独立临时机读取同一附件。不要在日常电脑运行 clean-vm.ps1 或安装验收包。
- M6.0 按[基线报告](M6.0.md#复验入口与局限)准备 #17、W05 基准安装包、NSIS、普通优化版与隔离环境。完整采集用 `npm run test:m6:baseline`，只读核验用 `npm run test:m6:audit -- rc01-2ucPGu`，其他批次替换为实际运行名。M6.1 只补采环境时将 `M0_TEST_EXE` 指向 #17，运行 `npm run test:m6:environment`。仅在脚本创建的临时库和回环服务生成未决样例，不在日常系统安装或卸载。真实系统缩放留到项目完成后统一验收。

- S3 专项按[本地报告](S3.md)准备 Python、OpenSSL、隔离测试程序及可选的独立服务。用 `npm run test:s3` 验证本地场景，`npm run test:s3:service` 验证固定版本的独立服务。构建静态资源后串行执行 `npm run test:s3:desktop` 及其 `-- --layout`、`-- --switch` 分组。自动化仅使用本机回环、脚本新建的临时桶、临时库和随机凭据。不得向系统导入测试 CA 或在普通构建设置 S3 写入准入摘要。真实服务验证需独立授权与隔离资源。用户明确授权的 OSS 私有测试桶只读接入见[只读补验](S3.md#阿里云-oss-只读补验)。需要真实 OSS 读写时，必须先明确获得对私有测试桶和指定前缀的读写授权，核实版本、保留策略和费用范围，按[小文件读写验收](S3.md#阿里云-oss-小文件读写验收)操作。仅使用测试 RAM 身份，禁止扩大至整个桶。[兼容同步增量验证](S3.md#兼容同步增量验证)包括本地、独立服务、Windows 桌面和单独授权的云端子集。专用测试配置仅在用户另行同意后保存，后续复用仍需确认操作范围。独立服务的分页、续页中断与清单变化可分别用 `npm run test:s3:pages`、`npm run test:s3:interrupted`、`npm run test:s3:changes`。设置页凭据与布局分别用 `npm run test:s3:desktop -- --inline` 和 `npm run test:s3:desktop -- --fit`。使用 `-- --privacy` 检查未确认凭据在关闭与重启后的残留。手工观察用 `npm run test:s3:desktop -- --manual`，仅填写虚构值后取消。升级回退用 `npm run test:s3:desktop -- --upgrade`，需已核验的 #17 程序，路径可用 `BASELINE_EXE` 指定。

- 按 [Joplin 加密交换报告](Joplin.md)准备隔离的官方 CLI。仅运行本地故障检查用 `npm run test:joplin:local`。官方双向回读、密钥切换和异常分组分别用 `npm run test:joplin`、`npm run test:joplin:history` 和 `npm run test:joplin:faults`。构建静态资源后用 `npm run test:joplin:desktop` 检查独立入口。非提权 Windows 会话中可用 `npm run test:joplin:drive` 只为临时目录创建并撤销测试盘符。需要实际挂载时，经用户确认后执行 `npm run test:joplin:volume`，只允许 Hyper-V 辅助脚本对它新建的临时 VHDX 提权，应用仍使用普通权限。串行运行 `npm run test:joplin:privacy` 或 `npm run test:joplin:manual`，后者需要人工取消、输错再输入弹窗给出的一次性虚构值。只核对剪贴板序号，不读取或替换剪贴板。测试不接受个人资料目录、真实凭据或远端。不要手动执行子脚本、在命令行传密码或提交交换副本。

## 实现边界

以下约定用于首个原型。若原型证明某项不可行，在路线图中写明复现步骤、受影响数据和备选方案。

- **编辑器**负责输入、选区、撤销和预览。通过适配层隔离 Vditor 的初始化、取值、切换模式与销毁。模式切换和初始化回调不能单独触发写盘。避免编辑器缓存跨笔记恢复旧内容。
- **桌面命令**只暴露完成操作所需的权限。在 Rust 侧核验笔记库和目标路径，覆盖绝对路径、`..`、符号链接及 Windows 目录联接。新建文件需验证已存在的父目录。
- **存储层**以磁盘上的 Markdown 和附件为准。区分原始字节、编辑缓冲和已保存版本。索引、预览 HTML、缓存和同步状态应能与正文分离。
- **同步层**处理已保存的快照，复用同一套变更与冲突规则。WebDAV、Git 和 S3 分别实现远端操作，每个笔记库同时只启用一个后端。切换后端时先核对基线。

## 数据与安全约定

- 未编辑时跳过写入。保留原有换行、BOM 和尾换行。无法安全解码时提供只读或另存选项，避免有损覆盖。
- 保存前检查外部变更。先写同目录临时文件并完成刷盘，再安全替换。失败时保留原文件和未保存缓冲，向用户说明如何恢复。
- 远端删除、部分上传、并发写入和重试都需要单独处理。没有共同基线时先比较双方内容。删除与修改冲突时保留修改，禁止用时间戳直接选出胜者。
- 把本地和同步来的 Markdown 都视为不可信输入。限制脚本、外链、远程图片及本地资源访问。渲染所需脚本、样式和字体优先随包提供。
- 凭据交给系统凭据服务或经验证的凭据助手。禁止将令牌、私钥、认证 URL、真实笔记及未脱敏日志写入仓库、截图或测试夹具。
- 使用临时笔记库、隔离的测试远端和虚构数据。禁止用真实笔记库做故障注入，禁止对用户仓库执行强推、硬重置或清理未跟踪文件。

## 按变更内容验证

| 改动 | 最少验证 | 应保留的证据 |
| --- | --- | --- |
| 文档 | 检查相对链接与大小写、表格、代码围栏、命令前提和版本状态 | 变更清单和检查结果 |
| 编辑与渲染 | 在 Windows 中文输入法下测试组合输入、取消、撤销、重做和三种模式切换，断网重开含公式与图表的样例 | 系统、WebView、输入法版本和保存前后差异 |
| 文件与附件 | 验证无修改保存、单行修改、中文路径、重名图片、外部修改、拒绝写入与目录越界 | 原始副本、字节比较和失败后的可恢复性 |
| 同步 | 两份独立副本连接同一测试远端，演练并发修改、删除对修改、断网重试和再次同步 | 双端文件清单、冲突副本及第二次同步结果 |
| 打包 | 在干净环境安装、离线启动、升级、卸载并恢复备份 | 对应提交、平台、产物摘要和实测结果 |

在工程建立后，从实际清单和持续集成配置读取格式化、静态检查、测试与构建命令。Rust 优先为存储和同步规则编写可重复的临时目录测试，界面交互保留人工验证步骤。未能运行的检查应说明原因及剩余风险。

## 提交前

```sh
git status --short
git diff --check
git diff --cached --check
git diff
git diff --cached
```

`git diff` 默认不含未跟踪文件，逐个检查新增文件。确认 Markdown 链接大小写与 Git 中的实际路径一致，尤其注意 Windows 上的大小写差异。

- 用户可见的行为或运行方式改变时更新 [README.md](../README.md)。开发流程改变时同步更新本指南。
- 仅在验收证据齐全后更新 [RoadMap.md](RoadMap.md) 的状态。已合入且影响用户的变更写入 [Release.md](Release.md) 的未发布区。
- 交付说明应写清改动范围、验证结果和未解决问题。创建标签、推送远端或公开发布需要明确授权。
