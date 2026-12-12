# MD Writer Roadmap

更新时间：2026-12-12（对应版本 v2.3.0；多标签页、全文搜索、文件树拖动等已完成但尚未发布）

## 项目定位

MD Writer 是一款跨平台 Markdown 编辑器，目标是用桌面原生边界和结构化编辑器内核，提供稳定、快速、可扩展的本地优先写作体验。

## 已完成阶段

### P0：架构基线重建 ✅

- [x] Rust 领域内核边界明确为 document / workspace / window
- [x] 统一 `AppError`、DTO、运行时 state 和事件模型
- [x] `App.vue` 降级为组合面，文档/工作区/窗口逻辑下沉为 session composable
- [x] README / ARCHITECTURE / 工程标准文档同步收敛

### P1：核心编辑器能力 ✅

- [x] TipTap 编辑器框架搭建
- [x] Markdown 解析与序列化
- [x] 标题、列表、引用、任务列表、表格、代码块、图片
- [x] 搜索替换、命令面板、快捷键、大纲、侧边栏
- [x] 文件脏状态与规范化基线

### P2：高级块与写作增强 ✅

- [x] KaTeX 数学公式
- [x] Mermaid 图表
- [x] Callout
- [x] Frontmatter
- [x] Wikilink
- [x] 上标 / 下标
- [x] Slash 命令
- [x] 块级拖拽

### P3：桌面运行时收敛 ✅

- [x] 工作区 watcher 聚合和统一 payload
- [x] 文档保存冲突检测移入 Rust
- [x] 启动打开 / 系统打开 / 新窗口待处理打开请求统一
- [x] 多窗口状态持久化
- [x] 目录树过滤规则固定在 Rust

### P5：AI 能力集成 ✅（2026-11-30 完成）

- [x] 多模型 Provider 配置（8 预设，本地 Ollama + OpenAI-compatible 远程）
- [x] AI Dock 对话面板（流式渲染 Markdown、迭代会话、版本 Diff）
- [x] 功能命令（总结/翻译/大纲/改写）+ 命令面板入口
- [x] AI 代码补全 ghost text（代码块内，Tab 接受 / Esc 放弃）
- [x] 智能体只读工具白名单（列表/统计/读头/工作区整理扫描）
- [x] Token 用量统计与按日/模型报表 + CSV 导出 + 状态栏徽标
- [x] 数据管理（会话空间统计、按期清理、二次确认）
- [x] 配置统一 `~/.md-writer/`（主设置/历史/AI 配置分文件，Rust 管理）
- [x] 选区悬浮菜单「AI 解析」下拉（复用理解选区/改写/翻译）；
      新增 `global.enabled` AI 总开关，未启用或未配置模型时 AI 入口禁用

### P5.5：编辑手感（v2.1.0 补齐）✅

- [x] 查找替换增强：正则模式、大小写敏感、结果计数、上一个/下一个、面板可拖动定位
- [x] 阅读模式三档宽度（窄 60vw / 中 75vw / 宽 95vw）与当前行聚焦
- [x] 代码块行号显示与一键复制
- [x] Tab 键缩进语义修复
- [x] 选区悬浮菜单剪切 / 复制
- [x] 选区整行背景高亮、代码块当前行高亮（fixed 定位，跟随滚动）
- [x] 状态栏：行/列、选区字数、总字数、预计阅读时长、保存状态、AI token、新版本徽标
- [x] 更新检查（GitHub / Gitee 版本比对，24h 间隔，可忽略版本、可关闭自动检查）

## 进行中

### P4：产品完善（v2.1.0 后原地复活，重新定级）

原 P4 的五项在 v2.0 / v2.1 期间已被部分消化，逐项重估后不再是同一优先级：

- [x] 快捷键自定义体验 — 已具备冲突检测（`useShortcutSettings.ts` `conflictWarning`）、
      单项 / 全部重置、录制态高亮；`src/commands/registry.ts` 已注册 66 个命令
  - [x] 快捷键面板搜索过滤、分组折叠、配置导入 / 导出（2026-12-12 完成）
      搜索命中描述 / 标题 / 命令 id，空分组整组隐藏，搜索期间强制展开；
      分组头点击折叠（▸/▾ + 计数徽标）；导入走「解析校验 → 冲突检测 → 整体取消或合并」
      （`utils/shortcut-io.ts` 纯逻辑 + 单测），导出为带版本号的 JSON 文件，
      读写经 Rust 新增 `read_text_file` / `write_text_file` 命令
- [ ] 导出能力增强（Word / 模板化导出）→ 移入 P8
- [x] 流程图或可视块级编辑 — Mermaid 已支持双击进入源码编辑（`mermaid-block.ts` textarea 编辑区）
  - [ ] 剩余：图形化拖拽式节点编辑（低优先级，投入产出比差）
- [x] 更完整的工作区行为测试与 Rust 单元测试 — Rust 侧 105 个 `#[test]`（10 个模块），
      前端 81 个 spec（813 个用例）
  - [x] `workspace.rs` 端到端场景（2026-12-12 完成）：创建 → 列举 → 重命名 → 列举
      全生命周期链、创建 / 重命名撞名与非法名称错误路径、watch / unwatch 注册幂等、
      真实 notify watcher 事件聚合（macOS 符号链接路径已 canonicalize 统一口径）、
      `read_text_file` / `write_text_file` 往返；trash 依赖桌面环境标 `#[ignore]`
- [x] 更细粒度的 capability 收敛与原生能力审计 — 已收敛为 `main-window` / `secondary-window`
      两份 capability，权限按需裁剪

## 后续规划（v2.2 起）

排序原则：先修「成本极低但明显硌手」的缺口，再补「每天都要用一次」的结构性能力，
最后才做内容形态与导出这类锦上添花项。

### P6：编辑体验补齐（低成本、高确定）✅ 全部完成

- [x] 拼写检查真正接线（2026-12-09 完成，批次 0）
      `src/components/Editor/tiptap/editor-spellcheck.ts` 统一「设置 → `spellcheck` 属性」映射，
      编辑器创建时写入 `editorProps.attributes`，运行期切换由 `MarkdownEditor.vue` 的 watch
      直接改 `view.dom`（`attributes` 只在创建时生效），源码模式 textarea 同步绑定
- [x] 编辑器内链接可直接打开（2026-12-09 完成，批次 0）
      `src/components/Editor/tiptap/editor-link-click.ts`：⌘/Ctrl+单击经
      `services/tauri/opener.ts` 交给系统浏览器；仅放行 `http(s)`/`mailto`，锚点与相对路径不拦截。
      普通单击仍留给光标定位——本应用的阅读模式只是放宽留白，编辑器始终可编辑
- [x] 定义列表接入（2026-12-10 完成）：`markdown-it-deflist` 按
      `markdown/plugins/deflist.ts` 插件模式接入（dl/dt/dd 三个节点 + 6 个 token handler
      + 3 个序列化器），`compat-schema.ts` 与真实 Editor 扩展
      `extensions/definition-list.ts` 同步注册；支持一术语多定义（平级 dd）、dd 内块级
      缩进续行、行内标记与完整往返。同日补输入期实时转换：`markdown-input.ts` 新增
      pending definition list 编排，`: ` 段落先保留字面前缀并用 CSS 装饰模拟外观，
      前缀后有内容且输入稳定时才一次 replaceWith 重建 dl > dt + dd；复用同一份
      composition 状态机（composing / suppressUntil 闸门 + compositionend 的
      forceCheck 兜底），组合输入期间不建任何空 dt/dd。Enter 续行 / 空 dd 跳出留待后续
  - [x] 缩写接入（2026-12-11 完成）：`markdown-it-abbr` 按
        `markdown/plugins/abbr.ts` 插件模式接入（preprocessor 摘除定义行 + 占位注释对、
        inline interceptor 整词包 abbr mark、token interceptor 占位段落建 abbreviationBlock、
        nodeSerializer 序列化定义行与缩进续行），`compat-schema.ts` 与真实 Editor 扩展
        `extensions/abbreviation.ts` 同步注册；支持多定义首个生效、围栏内定义按代码、
        CJK 紧邻不匹配、空全称不识别，往返保真。
        输入链路复用 pending 机制（`markdown-input.ts`），敲入 `*[label]: ` 后继续输入
        全称即整体转成 abbreviationBlock，组合输入期间不建空块。斜杠命令「缩写」可插入
        定义行。导出链（model / build-export-tree / html / wechat / utils）同步适配。
        同日修复「保存重开后全部变正文」：定义行兼容 `*[x]:全称`（无空格）与
        `*[x]：全称`（全角冒号）、CRLF 换行；块尾 Enter 跳出定义块（此前正文会被
        吞进全称）；连续定义转换后把选区搬进新块（此前只剩首字母）；正文引用改为
        编辑期实时 mark 化（`applyAbbrMarks` 挂在 `MarkdownInput` 的 appendTransaction
        上，复用 IME 闸门）；整词匹配抽为 `markdown/abbr-match.ts` 供解析与编辑共用，
        紧邻标签（`HTML,CSS`）不再漏标。
- [x] 转到行（Ctrl/Cmd+G）— 编辑 / 阅读 / 源码三模式共用 `GotoLineDialog.vue`，
      TipTap 与 textarea 分别把目标行滚到视口约 40% 处
- [x] 打字机滚动（2026-12-11 完成）：光标所在行始终停在编辑区垂直中线，编辑模式
      （TipTap）与源码模式（textarea）同时生效。几何换算抽为 `typewriter-scroll.ts`
      纯函数（`centeredScrollTop` / `centeredScrollTopForLine`），调度 / 抑制 / 指针让位
      统一收在 `use-typewriter-scroll.ts`，两种模式共用同一套编排。
      触发点只有「光标真的动了」：选区变化、文档更新、编辑器获得焦点，**不监听 scroll**
      —— 用户滚动浏览时不会被强行拉回，下一次按键才重新居中。以下场景主动让位：
      程序化跳转（大纲定位 / 跳转到行 / 查找跳转，时间窗抑制 320–420ms）、鼠标按下期间
      （拖选松开后补一次居中；拖滚动条不改选区，完全不动）。
      文档末尾渲染半屏高的尾部留白（按容器 `clientHeight` 实测，ResizeObserver 跟随），
      否则最后几行永远到不了中线；源码模式给 textarea / 行号栏 / 高亮镜像层同步补同样的
      下内边距，避免三者 scrollHeight 不一致导致行号错位。设置项 `typewriterScroll`
      默认关闭（configVersion 8→9），「设置 → 编辑器」可开启。
      修复过程中发现并修正一处坐标口径错误：行号推算的是内容坐标，不能当视口坐标喂给
      `centeredScrollTop`，否则 scrollTop 非 0 时会反复滚动。
- [x] 自动配对括号 / 引号（2026-12-11 完成）：`extensions/auto-pair.ts` 接管
      `()` `[]` `{}` 与 `"` `'` 的输入——左半自动补右半、光标居中，右半遇已存在则跳过，
      Backspace 在空对中间一次删两半，选区上输入左括号则整体包裹并保持选中。
      刻意排除 Markdown 行内定界符（`` ` `` `*` `_` `~` `^` `=` `|`），避免抢在
      markdown-input / input rules 之前吞掉闭合符；代码块 / Mermaid / 数学块 / Frontmatter
      / 行内 code mark 内一律不配对；IME 组合期间不介入。设置项 `autoPair` 默认关闭
      （开启后链接 / wikilink 等「敲入闭合符即时转换」的语法可能需重开文档才成型）。
- [x] 纯文本粘贴（Ctrl/Cmd+Shift+V）— 默认快捷键走原生 paste 事件读取 `text/plain`，
      自定义快捷键 / 菜单 / 命令面板走 dispatcher 异步读取剪贴板；源码模式沿用 textarea 原生粘贴，
      编辑 / 阅读模式复用 `insertMarkdown` 按 Markdown 结构插入

### P6.5：数据安全（保存前快照 / 文档历史）

背景：`src-tauri/src/commands/document.rs:188` 的 `atomic_write` 已是「临时文件 + `sync_all` +
`rename`」，macOS / Linux 上不会写出半截文件，但**覆盖即销毁**旧内容——没有 `.bak`、没有快照、
没有恢复入口。`autoSave` 默认关闭、间隔 30 秒（`src/stores/settings.ts:64`），一旦开启，误改会在
30 秒内被写盘固化。另外 Windows 分支是 `remove_file` 后再 `rename`，两步之间留有非原子窗口期。
结论：自动备份与 P9 原「文档历史版本」是同一件事，合并为这一项，优先级提到多标签页之前。

- [ ] S1 保存前快照 + 历史列表 + 另存为（先落地，够用）
  - 存储：文档同目录 `.md-writer-history/<文件名>.<YYYYMMDD-HHmmss>.md`；隐藏目录，后续可配全局目录
  - 触发：`save_document` 内、`atomic_write` 之前快照**磁盘上的旧内容**（不是内存新内容）；
    新旧内容相同则跳过；自动保存按「距上次快照 ≥ 5 分钟」节流，手动保存可强制快照
  - 命令：`list_document_history` / `read_document_history` / `restore_document_history` /
    `clear_document_history`；`restore` 默认另存为（`<名>.restored.md`），不直接覆盖当前文档
  - 前端：菜单「文件 → 历史版本…」+ `src/components/History/HistoryPanel.vue`
    （列表按时间倒序、只读预览、另存为、单份删除、空态提示）
  - 设置：`保留历史版本` 开关 + 保留份数（默认 30）+ 保留天数（默认 7）+ 备份位置（同目录 / 全局）
  - 清理：保存时按份数 / 天数清理旧快照；清理失败只记日志，不阻断保存
  - 配套必做：`workspace.rs` 的 `list_directory` 过滤以 `.` 开头的隐藏目录（否则 `.md-writer-history`
    会出现在文件树里）；文件 watcher 忽略该目录，避免快照写入触发树刷新抖动
- [ ] S2 增强：历史版本 Diff 视图（复用 AI Dock 已有版本对比）、全局备份目录索引、保留策略设置页
- [ ] 顺手修 Windows `atomic_write` 窗口期：`rename` 失败再 `remove` 重试，或改用 `ReplaceFileW`
- [ ] 测试：Rust 侧快照生成 / 内容去重 / 节流 / 保留清理（含只读磁盘旧内容的断言）；
      前端 `HistoryPanel` 渲染、另存为调用、空态

### P7：文档组织（当前与 Typora 差距最大的一块）✅ 基本完成（剩尾项）

- [x] 多标签页（2026-12-12 完成，代码完成、待手工验收）：`src/stores/tabs.ts` 落为唯一真相源
      （`tabs[] + activeTabId`），`src/stores/file.ts` 降级为「活动标签投影层」，
      保留 `currentFile` / `hasUserEdit` 等旧 API 不动。标签栏 `TabBar.vue` 支持拖拽排序、
      中键关闭、未保存标记、`+` 新建与溢出横向滚动。编辑器改为**每个标签一个常驻实例**
      （`v-for` 面板 + `visibility:hidden` + `inert`），切标签不销毁实例，撤销栈/光标/滚动
      随标签保留（`display:none` 会让 ProseMirror 测量失效，故不用）。关闭标签、关闭其他、
      全部保存走统一的三按钮确认；关闭文件夹 = 关闭全部标签；图片打开为独立图片标签。
      窗口会话持久化到 `~/.md-writer/sessions/<window label>.json`（Rust `session.rs` 原子写，
      读到损坏 JSON 按空会话启动），重启恢复标签顺序、活动项、光标与未保存内容。
      命令与菜单新增 `file.closeTab`(⌘W) / `file.closeOtherTabs` / `file.saveAll`(⌘⌥S) /
      `tab.next`(⌘⇧]) / `tab.previous`(⌘⇧[) 与 `tab.jump1..9`（默认无快捷键：
      ⌘数字撞标题命令，⌥数字在 macOS 被 Option 改写成特殊字符）。
- [x] 跨文件全文搜索（2026-12-12 完成）：Rust 新增 `search_workspace` /
      `cancel_search`（`commands/search.rs`，14 个测试，含 CJK 列号口径、GBK 编码文件可搜、
      二进制 / 大文件跳过与结果上限）；前端服务层 + `stores/search.ts` 状态管理
      （防抖 300ms、少于 2 字符不搜、扁平化命中与上下导航）；`WorkspaceSearchPanel.vue`
      按文件分组、显示行列号、命中统计（文件数 / 命中数 / 耗时 / 上限提示），
      侧栏入口接线，点击命中按行列定位并选中内容。
      已知边界：命中上下文片段预览未做。
- [x] 标题折叠（2026-12-11 完成）：`extensions/heading-fold.ts` 在标题左侧 gutter
      渲染折叠按钮（默认「▾ H1」，折叠后「▸ H1」），点击折叠该标题「管辖区间」内的
      全部块（到下一个同级或更高级标题为止），只保留标题。几何计算抽为 `fold-model.ts`
      纯函数（章节切分 / 稳定 key / 隐藏区间合并 / 可见性 / 修剪）并配 16 个单测。
      隐藏用 Decoration + `display:none`，不改文档、不影响序列化；嵌套折叠合并为连续
      区间，被外层覆盖的标题按钮随内容隐藏；折叠时若光标落在隐藏区，选区收回到标题。
      折叠状态按「层级+文本+同名序号」的稳定 key 保存，增删其它段落不漂移；
      按文件路径持久化到 `~/.md-writer/history.json` 的 `foldedHeadings` 字段
      （`AppHistoryContainer` 新增该字段，serde default 兼容旧文件）。
      大纲面板标题栏提供「收起正文 / 展开正文」按钮（与大纲树的层级展开/收起区分，
      中间以分隔线隔开），命令 `editor.foldAll` / `editor.unfoldAll` 进入视图菜单与
      命令面板（快捷键 `Mod-Alt-[` / `Mod-Alt-]`）。点击大纲条目时，若目标标题被自身或
      祖先折叠覆盖，先自动展开使其可见（`expandHeadingForPos`），再滚动定位，光标落在
      该标题行末尾。
      大纲点击光标定位修复：`scrollToPosition` 改为「先聚焦再设选区」并下一帧兜底，
      解决失焦态下 `setTextSelection` 不写 DOM、`focus()` 恢复旧光标的问题（`scrollToLine` /
      `gotoLine` 同修）；深色模式下当前行高亮 `html.dark .mk-line-focus` 提亮到 0.22 透明度。
- [x] 大纲反向高亮（2026-12-10 完成）：编辑器滚动容器 rAF 节流采样各标题 DOM 顶部，
      取判定线（容器顶下方约 4 行）之上最近的标题作为 active；选区变化（点击标题 / 移动光标）
      另按「光标所在或之前最近的标题」上报，两条路径共用缓存、后发生者生效。
      经 `useAppEditorState` 上报；`SidebarOutlinePanel.vue` 加 active 高亮、自动展开激活项祖先
      并把它滚到面板可视区。判定与祖先展开抽为 `outline-active.ts` 纯函数并配 16 个单测
- [x] 文件树拖到编辑区插入引用（2026-12-12 完成）：拖拽源只写一种 MIME
      （`application/x-markdowned-tree-entry`，载荷 `{path, kind}`），语义由**落点**决定；
      非图片节点拖入生成 `[[<相对文档目录的路径>|<去扩展名文件名>]]`（同目录强制带 `./`，
      否则会被 resolver 当 basename 查索引）；图片仍走原有相对路径插图；目录与「当前文档自己」
      在 dragover 阶段给禁止光标、drop 只吃掉默认行为。配套：`resolveFrom()` 把相对 target
      拼成绝对路径，`wikilinkResolver.resolve(target, baseDir)` 与点击链路同步传入文档目录。
- [x] 文件树拖到目录节点移动（2026-12-12 完成）：`move_workspace_entry(source, target_dir)`
      （同目录幂等返回、撞名报错、目录防拖进自身子树、跨卷 EXDEV 走 copy+remove）；
      拖拽落点判定 `canMoveInto()` 在 dragover 阶段给合法/禁止光标与整行高亮，
      **文件行也是落点（落到该文件所在文件夹）**，避免只能瞄准目录行；
      标签路径与标题折叠记录按前缀整棵迁移。
- [x] 文件树内拖动移动（剩余部分，2026-12-12 完成）：
      **拖到列表空白区域 = 移回工作区根目录**（节点行吃掉自己的拖拽事件，含非法落点，
      所以冒泡到面板的一定是空白处；搜索结果是扁平视图不接拖放）；
      **移动后自动重写正文相对引用**：`services/reference-rewriter.ts` 纯函数，
      同时处理「文档自己换目录」与「别的文档指向被移动文件」两种失效，
      跳过代码块 / 行内代码 / 锚点 / 外链 / 绝对路径 / basename 型 wikilink。
      已打开文档改内存缓冲并标脏（可复核、可撤销）；未打开的 Markdown 就地重写
      （`services/reference-rewriter-io.ts`，隐藏目录跳过、单次上限 600 个文件、
      读不出就跳过不回写）。仍不处理：`.txt` / 代码文件里的路径。

### P8：内容形态与导出

- [ ] `[TOC]` 支持 + 导出 HTML 标题锚点 id（`export/renderers/html.ts` 现无 id）
- [ ] Word（docx）导出：建议前端生成，复用 HTML 渲染器产出的 AST
- [ ] 长图导出：截阅读视图输出单张 PNG
- [ ] 导出模板化（自定义 HTML 模板 + 主题变量注入）
- [ ] 表格增强：列宽可拖拽（现 `resizable: false`）、合并单元格（标准 Markdown 无对应语法，
      实现会破坏往返保真，需先定方案）
  - [x] 列对齐（2026-12-10 完成）：单元格 `align` 属性 + 解析/序列化 `:---` / `:---:` / `---:`，
        悬浮表格工具条加左齐 / 中齐 / 右齐 / 清齐四个按钮，命令按整列同步更新所有行
- [ ] Emoji 短码（`:smile:` 输入即渲染）

### P9：长期方向

- [ ] 图床上传（PicGo 协议），解决「必须先保存文档才能插图」的限制
- 文档历史版本 → 已并入 P6.5（保存前快照 / 文档历史），不再单列
- [ ] 更强的插件化或扩展点设计
- [ ] 更稳定的多窗口协同体验
- [ ] 更完整的文档资源管理能力
