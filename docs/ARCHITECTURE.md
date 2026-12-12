# MD Writer Architecture

更新时间：2026-12-01

## 1. 系统目标与设计原则

MD Writer 是一个本地优先的 Markdown 编辑器桌面应用。系统目标不是把 Web 应用“塞进壳里”，而是围绕桌面编辑器的核心语义建立明确分层：

- Rust 负责领域状态、一致性、原生能力编排和跨窗口运行时。
- Tauri 负责插件、权限边界、窗口与事件通道。
- Vue 负责视图、交互编排、命令分发和编辑器体验。
- 通用桌面能力优先使用官方插件，业务语义优先收敛到 Rust 领域内核。

核心原则：

- 领域优先：命令和事件使用文档、工作区、窗口等产品语义，不使用“通用文件工具”命名。
- 单向边界：前端不直接越权访问原生能力，所有业务入口收敛到 `src/services/tauri/`。
- 结构化契约：Rust 命令返回 DTO，Rust 错误返回结构化错误对象，事件使用固定 payload。
- 命令单源：菜单、快捷键、命令面板和编辑器动作共享 `src/commands/registry.ts`。
- 根组件降级：`App.vue` 只做组合面，不承载大块领域副作用。

## 2. 运行时拓扑

```text
Vue UI
  ├─ App shell / layout / command routing
  ├─ focused editor / settings / theme components
  ├─ TipTap editor / Markdown plugins / export rendering
  └─ Pinia stores
        │
        ▼
Tauri Shell
  ├─ service-wrapped command invoke bridge
  ├─ service-wrapped event bridge
  ├─ capabilities / permissions
  └─ official plugins
        │
        ▼
Rust Domain Kernel
  ├─ document domain
  ├─ workspace domain
  ├─ window runtime
  ├─ watcher / startup / pending-open state
  └─ structured errors + DTOs
        │
        ▼
Native Plugins / OS APIs
  ├─ plugin-window-state
  ├─ plugin-dialog
  ├─ plugin-opener
  └─ notify / printing / window APIs
```

## 3. 边界定义

### 前端属于什么

- 编辑器渲染、命令分发、工具栏、命令面板和侧边栏交互
- TipTap 文档编辑、导出 UI、主题切换
- 对 Rust DTO 和事件 payload 的消费
- 应用级 UI 状态，例如侧边栏开关、命令面板、源码模式、图片预览
- Markdown parser/serializer 插件调度和 round-trip fidelity 测试

### Rust 属于什么

- 打开/保存文档与冲突检测
- 工作区目录过滤、创建、重命名、回收站删除
- 目录监听、事件聚合和跨窗口运行时状态
- 启动打开文件、多窗口待处理打开请求、原生窗口关闭拦截
- 结构化错误、事件 payload、命令返回 DTO

### 官方插件优先级

以下能力优先走插件，不在业务层重复实现：

- 窗口状态：`plugin-window-state`
- 对话框：`plugin-dialog`
- Reveal / 外链：`plugin-opener`
- CLI 参数：`plugin-cli`

> 设置/历史持久化不走插件：需落盘到用户目录 `~/.md-writer/`（plugin-store
> 路径锚定应用数据目录无法表达），属「插件不能表达业务语义」的例外，
> 由 Rust `commands/config.rs` 领域命令承担。

只有当插件不能表达编辑器业务语义时，才在 Rust 领域层补充逻辑。

## 4. 领域模型

### Document

- `open_document(path)` -> `{ path, content, lastModifiedMs }`
- `save_document(path, content, expectedLastModifiedMs, force)` -> `{ path, lastModifiedMs }`
- `import_document_image(sourcePath, documentPath)` -> `{ relativePath }`
- `resolve_document_image_path(documentPath, relativePath)` -> `{ absolutePath }`

`save_document` 在 Rust 内统一做冲突检测；冲突时返回结构化错误 `code = "document_conflict"`。

### Tabs（多标签）

- 真相源是 `src/stores/tabs.ts` 的 `tabs: TabState[]` + `activeTabId`；`src/stores/file.ts`
  降级为「活动标签投影层」，保留 `currentFile` / `hasUserEdit` 等旧 API 供编辑器、AI、
  导出等既有调用点继续使用，写操作全部落到活动标签
- `TabState` 持有 `content` / `baseline` / `isDirty` / `hasUserEdit` / `cursor` / `scrollTop` /
  `outline` / `wordCount` / `view`（源码模式、图片预览、搜索状态）/ `fileDeleted`
- 脏判定固定为 `hasUserEdit && normalize(content) !== normalize(baseline)`：
  编辑器挂载时会把序列化结果写回 `baseline`（消除 parser/serializer 归一化差异），
  只看内容比较会让刚恢复的脏标签瞬间变干净
- 每条路径只允许一个文档标签（`openOrActivate` 去重）；空白未命名标签会被打开的文件顶替
- 上限 `MAX_OPEN_TABS = 30`，超出时提示先关标签，不做静默驱逐（驱逐会丢未保存内容）
- 关闭协议（`useDocumentSession.requestCloseTab`）有两道防重：
  1. **按标签的重入锁**：同一标签的并发关闭请求复用第一个确认流程，不重复弹框
     （macOS 菜单 `⌘W` accelerator 与前端 keydown 可能同时到达）；
  2. **取消冷却（1s，滑动）**：用户点「取消」后窗口内的重复请求直接按取消处理，
     每次被忽略都把窗口往后推——按住 `⌘W` 或模态框关闭后系统投递积压按键时，
     不会「关掉一个确认框又冒一个」。`closeAllTabs` / `closeOtherTabs` 显式遍历
     传 `ignoreCooldown`，整批关闭不受冷却影响。
  关闭标签后 `⌘W` 语义：仅当只剩一个空白未命名标签时命令返回 false，按键回退给
  原生窗口关闭；用户取消或保存失败时返回 true 吃掉按键，否则会继续触发窗口关闭确认。

### Session（窗口会话）

- 命令：`read_session(label)` -> `payload`、`write_session(label, payload)`、`clear_session(label)`
- 位置 `~/.md-writer/sessions/<label>.json`，`label` 来自窗口，非法字符替换为 `_`
- Rust 侧用 `serde_json::Value` 承载 payload（加字段不必改 Rust），原子写 + 读到损坏 JSON
  返回 `Null`（会话是尽力而为，坏文件不能阻塞启动）
- 前端 `services/tauri/session.ts` 做防御式解析（`parseSession`），
  `composables/useTabsSession.ts` 负责恢复与防抖写入（500ms + 15s 保底 + 关窗口前 flush）
- 会话只存结构、未保存内容与光标/滚动，不存 asset URL 与撤销栈

### Workspace

- `list_workspace_entries(rootPath)` -> `WorkspaceEntry[]`
- `create_workspace_entry(parentPath, kind, name)` -> `{ path, kind }`
- `rename_workspace_entry(path, newName)` -> `{ path }`
- `trash_workspace_entry(path)` -> `void`
- `watch_workspace(rootPath)` / `unwatch_workspace(rootPath)`

目录过滤规则固定在 Rust：

- 目录
- Markdown：`md` / `markdown`
- 文本：`txt`
- 图片：`png` / `jpg` / `jpeg` / `gif` / `webp` / `svg`

### Window

- `open_editor_window(path?)`
- `consume_window_open_request()`
- `consume_startup_open_request()`
- `refresh_native_menu_shortcuts(shortcuts)`
- `print_document`
- `reveal_in_finder`
- `set_window_background_color`

### Events

固定事件集合：

- `menu-event`
- `window-close-requested`
- `app-open-paths` -> `{ paths, source }`
- `workspace-changed` -> `{ rootPath, kind, paths }`

### Settings

- 设置持久化走 Rust `commands/config.rs`（`read_app_settings_command` /
  `write_app_settings_command`），存储于 `~/.md-writer/settings.json`；
  打开历史存储于 `~/.md-writer/history.json`（`read/write_app_history_command`）
- 旧 `app_data_dir` 下设置/历史文件在首次读取时自动迁移（旧文件改名 .bak 保留）
- `settings` store 只管理 UI 配置和主题，不管理文档/工作区/窗口运行时
- AI 域配置独立存储：`~/.md-writer/ai-config.json`（Provider/预设/全局参数）、
  `ai-usage.json`（token 统计）、`model-cache.json`（模型列表缓存）、
  `sessions/`（持久化会话）——均由 Rust 命令管理，前端不直接写盘
- AI 可用性由 `aiConfig` store 统一判定（`isAiUsable`）：`global.enabled`
  总开关打开 **且** 存在「已启用并配置了默认模型」的 Provider。
  悬浮菜单、命令面板与 AI Dock 共用该判定，未满足时 AI 入口禁用而非报错

### 编辑器悬浮菜单（BubbleMenu）

- 选中文本后弹出，普通格式命令直接走 `runBubbleMenuAction`
- 末尾的「AI」下拉列出选区类 AI 命令（清单在
  `tiptap/editor-commands.ts` 的 `BUBBLE_MENU_AI_COMMANDS`），
  点击后 `MarkdownEditor` 只 emit `ai-command`，由 `App.vue`
  经 `executeCommand(id, 'ui')` 转发到 AI 编排——编辑器不直接调 AI 服务
- `ai.*` 命令虽然多数注册为 `editor` 作用域，但由 `useCommandDispatcher`
  以 `isAiCommand()` 提前分流到 AI 编排，不进入编辑器命令链

### 设置面板样式

- 设置页各面板的通用外观（卡片、分组标题、设置项标题与说明文字）统一定义在
  `src/assets/styles/settings.css`，由 `main.ts` 全局导入
- 面板组件只写自己特有的样式；共享类名（`settings-section-card` /
  `settings-row` / `settings-row-title` / `settings-row-desc` 等）不要再在
  scoped 样式里各复制一份——scoped 作用域互不可见，漏复制就会让整块面板失去样式

### Export

- HTML / 微信导出由前端渲染器负责
- PDF 走原生打印能力
- 导出文件写入仍通过 Rust `save_document` 落盘

## 5. 核心数据流

### 打开文件

1. 前端通过 `document.ts` 调用 `open_document(path)`
2. Rust 读取文件并返回内容与 `lastModifiedMs`
3. `MarkdownEditor` 解析 Markdown 为 ProseMirror 文档
4. 编辑器在加载后立即序列化一次，建立“规范化基线”

### 保存文件

1. 前端将当前内容和 `expectedLastModifiedMs` 提交给 `save_document`
2. Rust 比较磁盘最新时间和期望值
3. 如果冲突，返回 `document_conflict`
4. 前端提示用户，必要时带 `force: true` 重试

### 打开文件夹与目录监听

1. 前端调用 `list_workspace_entries(rootPath)`
2. 前端调用 `watch_workspace(rootPath)`
3. Rust watcher 聚合 `notify` 事件并按 `rootPath + kind` 合并
4. Rust 发送 `workspace-changed`
5. 前端刷新树并决定是否重载当前文档

### 外部文件变更

- 当前文档未修改：前端可直接重新调用 `open_document`
- 当前文档已修改：前端只提示，不自动覆盖编辑状态

### 启动打开与系统打开

- 冷启动请求进入 `StartupOpenRequests`
- 新窗口待打开文件进入 `WindowOpenRequests`
- 已加载窗口在运行期通过 `app-open-paths` 事件接收路径

### 多窗口

- 每个窗口拥有自己的前端状态
- 待处理的新窗口打开请求由 Rust 按窗口 label 存储并消费一次
- 窗口状态持久化由 `plugin-window-state` 负责
- 每个窗口的标签会话按 window label 独立落盘（`sessions/<label>.json`），互不覆盖

### 标签切换与编辑器实例

- **每个访问过的标签保留一个常驻 `MarkdownEditor` 实例**（`v-for` 面板 + `Map<tabId, 实例>`），
  切标签只切可见性（`visibility: hidden` + `inert`），不销毁实例。这是「撤销栈跨标签保留」的
  唯一可行方案：重挂载必然销毁 ProseMirror，undo 历史随之丢失
- 不能用 `display: none` 隐藏：它会让 ProseMirror 的 `coordsAtPos` / `scrollHeight` 失效，
  切回来滚动位置就丢了
- 切换协议（`App.vue` 里对 `activeTabId` 的 watch）：切走前 `flushTab`（落防抖内容）并记
  `scrollTop` → 标记已激活 → 投影字数/光标/大纲 → 首次挂载 `setCursorLine` + `setScrollTop`，
  之后只 `focus()`
- 编辑回写按 `tabId` 定位（`tabs.updateContent(tabId, …)`），迟到事件按标签丢弃
- 图片打开是**独立图片标签**（`createImageTab`，同图去重），不再占用文档标签视图
- 已知限制：源码模式 ↔ 富文本模式互切需要 `setContent` 灌回，那一步会产生新事务，
  撤销不能跨过它（与多标签改造前持平）；同一视图模式内切换标签，撤销栈完整

### 会话恢复

1. `useTabsSession.restoreSession()` 在**窗口打开参数之前**执行：先恢复标签，
   再把启动参数/拖入的文件叠加打开，顺序反过来会让会话覆盖新开文件
2. 恢复期间禁止写盘（`enabled` 未置位），否则启动时的空白占位会把真实会话覆盖成空
3. 有 `path` 且干净的标签从磁盘读内容；脏标签用会话里的内容快照（盘上是旧版本）
4. 文件已丢失：保留标签、标 `fileDeleted`，启动结束后一次性汇总提示，不逐个弹框
5. 恢复期间任何一步失败只跳过该标签，不阻塞启动

## 6. 权限模型

- Capability 只声明窗口真正需要的权限
- 前端业务层禁止直接 `invoke` / `listen` / `emit`
- 原生权限必须先经过 `src/services/tauri/` 封装
- 前端不得直接访问文件系统或自行实现 watcher 语义

## 7. 前端分层

```text
App.vue
  ├─ layout / modal / view composition
  ├─ useDocumentSession()
  ├─ useWorkspaceSession()
  ├─ useAppWindowSession()
  ├─ useTabsSession()
  ├─ useCommandDispatcher()
  ├─ useAppDomEvents()
  ├─ useImagePreview()
  └─ useExportActions()

src/commands/
  └─ registry.ts   command ids, labels, default shortcuts, menu sections

src/stores/
  ├─ tabs.ts        multi-tab truth source (TabState / snapshot / restore)
  └─ file.ts        active-tab projection (kept API for legacy call sites)

src/services/tauri/
  ├─ client.ts      structured invoke + error mapping
  ├─ command-names.ts
  ├─ document.ts    document commands
  ├─ workspace.ts   workspace commands
  ├─ window.ts      window/native commands
  ├─ events.ts      typed event subscriptions
  ├─ event-names.ts
  ├─ asset.ts       convertFileSrc
  ├─ webview.ts     webview drag/drop subscriptions
  ├─ dialog.ts      plugin-dialog access
  ├─ clipboard.ts   plugin-clipboard-manager access
  ├─ opener.ts      plugin-opener access
  ├─ os.ts          plugin-os access
  ├─ window-state.ts
  ├─ session.ts     window session commands (~/.md-writer/sessions/)
  └─ config.ts       app settings/history commands (~/.md-writer/)

src/components/Editor/
  ├─ TabBar.vue     tab bar (dirty dot / middle-click close / drag sort / overflow)
  ├─ MarkdownEditor.vue
  ├─ Sidebar.vue + focused sidebar panels/dialogs/menus
  ├─ CommandPalette.vue + focused list/input views
  ├─ ImagePreviewView.vue / SourceEditorView.vue
  └─ tiptap/
      ├─ extensions/
      └─ markdown/
          ├─ parser.ts / serializer.ts
          └─ plugins/

src/components/Settings/
  ├─ SettingsModal.vue
  ├─ focused settings panels and controls
  └─ theme editor / selector components

src/components/AI/
  └─ AiDock.vue    AI 对话面板（流式渲染、迭代、工作区整理清单）

src/composables/
  ├─ useAiSession.ts   AI 会话编排（流式消费/迭代上下文/持久化）
  └─ useAiUsage.ts     AI 用量徽标
```

规则：

- `App.vue` 只做组合，不直接接触 Tauri API
- 复杂副作用进入 session 或 feature composable
- 组件通过 props / emits 通信，命令通过统一 dispatcher 执行
- 命令 id 必须来自 command registry
- 新 Markdown 语法必须通过 markdown plugin registry 接入 parser/serializer

## 8. Rust 模块分层

```text
src-tauri/src/
  lib.rs          app bootstrap only
  error.rs        AppError
  models.rs       DTO + event payloads
  state.rs        runtime state + watcher runtime + AI request registry
  events.rs       event names + emit helpers
  menu.rs         native menu definition
  commands/
    document.rs   document commands
    workspace.rs  workspace commands
    window.rs     window/native commands
    image.rs      remote image fetch
    config.rs     app settings/history (~/.md-writer/) + migration
    session.rs    window sessions (~/.md-writer/sessions/)
    ai.rs         AI commands (chat stream/complete/tools/sessions/usage)
```

规则：

- `lib.rs` 不承载业务实现
- 领域模块优先于“工具模块”
- DTO 和事件 payload 不散落在命令实现里

## 9. 维护约束

- 新增领域能力或边界变化，先更新本文件和 `ENGINEERING_STANDARDS.md`
- 新命令必须先判断是否已有官方插件可承担
- 新事件必须进入固定事件文件和类型定义
- 前后端接口变更必须同步更新测试和文档
