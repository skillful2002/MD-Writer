# 标题栏拖拽与标准窗口行为修复计划

## 1. 问题现象与检查结论

现象：拖动标题栏时窗口没有反应；标题栏上的操作应支持标准窗口行为（拖拽移动、双击最大化、菜单与按钮正常交互）。

检查范围：`src/components/Layout/TitleBar.vue`、`src/components/Layout/PanelToggleButtons.vue`、`src/assets/styles/main.css`、`App.vue`、`src-tauri/tauri.conf.json`、`src-tauri/src/lib.rs`、`src-tauri/src/commands/window.rs`、`src-tauri/capabilities/*.json`、`src-tauri/gen/schemas/acl-manifests.json` 与已编译产物 `src-tauri/target/debug/markdown-ed`。

### 根因一：拖拽 IPC 权限未声明（主因，全平台）

Tauri 2.11.2 的 `crates/tauri/src/window/plugin.rs` 在启动时注入 `drag.js`，`mousedown` 命中拖拽区后调用 `window.__TAURI_INTERNALS__.invoke('plugin:window|start_dragging')`（双击调用 `internal_toggle_maximize`）。

`src-tauri/capabilities/main-window.json` 与 `secondary-window.json` 均逐条列出权限，没有 `core:window:allow-start-dragging`；`tauri.conf.json` 也未声明 `core:default` 或 `core:window:default`。已编译二进制中的允许命令清单为：

```
plugin:window|destroy, is_fullscreen, minimize, set_fullscreen,
set_theme, set_title, toggle_maximize
```

不含 `plugin:window|start_dragging`，因此 `drag.js` 的 invoke 被 ACL 静默拒绝，拖拽完全无反应。`internal_toggle_maximize` 属于 `core:window:default`（在 `acl-manifests.json` 中确认），双击最大化同样因缺失默认权限而不生效。

### 根因二：拖拽区覆盖不到标题栏可见空白（Win/Linux 尤其明显）

`TitleBar.vue:10` 使用裸属性 `data-tauri-drag-region`。Tauri 2.11.2 `drag.js` 的 `isDragRegion()` 语义为：

- 裸值 / `""` / `"true"`：仅当 `composedPath[0] === 元素本身` 才触发拖拽，子元素点击不算；
- `"deep"`：子树内任意点击都算，但 `A/BUTTON/INPUT/SELECT/TEXTAREA/LABEL/SUMMARY` 及 `role=button` 等可交互元素会阻断；
- `"false"`：显式阻断该元素及其祖先的拖拽；
- **`data-tauri-no-drag` 对 `drag.js` 无效**，它只是本项目 CSS 里的 `-webkit-app-region: no-drag` 钩子。

标题栏是 `h-9` flex 容器，三个 `h-full` / `flex-1` 子元素几乎铺满整行，且中/右子元素带 `data-tauri-no-drag`。裸属性的实际可拖像素只剩左右 8px padding（`pl-2` / `pr-2`）与 flex 间隙；logo 与菜单左侧空白都不可拖。macOS 因 `pl-20` 有约 80px 红绿灯留白，尚可拖动，其余区域同样不可拖。

### 附带发现

1. `src/assets/styles/main.css:240-253` 的 `-webkit-app-region: drag/no-drag` 在 Tauri 2 的 WKWebView 上不起作用（Electron 专有），且 `[data-tauri-drag-region]` 选择器会误匹配未来的 `data-tauri-drag-region="false"`。
2. 主窗口配置 `titleBarStyle: "Overlay"` + `decorations: true` + `hiddenTitle: false`，而 `App.vue:662-668` 已自绘居中文件名；`useAppWindowSession.ts:147` 又持续调用 `setCurrentWindowTitle(title)`。Overlay 下 `hiddenTitle: false` 可能让原生标题文字与自绘文件名重叠，需在 macOS 实机验收确认是否改 `hiddenTitle: true`。
3. 新开窗口 `src-tauri/src/commands/window.rs:92-99` 在 macOS 用 `TitleBarStyle::Transparent`（主窗口是 `Overlay`），且 Win/Linux 同样 `decorations(false)`，但 `secondary-window` capability 也缺拖拽权限。
4. 窗口失焦时 macOS 首次点击不拖动窗口，这是 AppKit / Tauri 的系统行为（tauri#4316），不做 hack，仅纳入验收说明。

## 2. 目标行为（标准窗口行为验收标准）

| 行为 | macOS | Windows / Linux |
| --- | --- | --- |
| 左键拖动标题栏空白区 / 文件名区移动窗口 | ✅（红绿灯区留给系统） | ✅ |
| 双击标题栏拖拽区最大化 / 还原 | ✅ | ✅ |
| HTML 菜单（文件/编辑/视图/格式/表格/帮助）悬停切换、点击派发、点击外部关闭 | 不适用（系统原生菜单） | ✅ 不与拖拽冲突 |
| 面板切换按钮、更新提示、最小化/最大化/关闭按钮点击 | ✅ | ✅ 不触发拖拽 |
| 菜单下拉项（含置灰项）可点击 / 正确置灰 | 不适用 | ✅ |
| 新建窗口同样具备以上行为 | ✅ | ✅ |

## 3. 开发计划

### 阶段 1：打通拖拽权限（P0，最小修复）

- `src-tauri/capabilities/main-window.json`、`secondary-window.json`：在 `permissions` 中新增
  - `core:window:allow-start-dragging`
  - `core:window:allow-internal-toggle-maximize`（不依赖 `core:default` 的显式声明，避免隐式继承）
- 不改动 `tauri.conf.json` 的窗口装饰与 `titleBarStyle`，保持 macOS 红绿灯与 Win/Linux 自绘标题栏现状。
- 验证方式：重新构建后用 `strings src-tauri/target/debug/markdown-ed` 检查允许命令清单已包含 `plugin:window|start_dragging` 与 `plugin:window|internal_toggle_maximize`；`cargo check` 通过。

### 阶段 2：修正拖拽区域与交互元素边界（P0）

`src/components/Layout/TitleBar.vue`：

- 根元素改为 `data-tauri-drag-region="deep"`，使标题栏空白、logo、菜单项间距、文件名区域都成为可拖区。
- 将所有「不可拖」分支从 `data-tauri-no-drag` 改为 `data-tauri-drag-region="false"`（与 `drag.js` 协议一致）：
  - 左侧 HTML 菜单容器（`:16`）及每个顶级菜单项（`:17-24`）、下拉浮层（`:27-35`）
  - 中间文件名区（`:74`）—— 让文件名本身可拖，而不是阻断；若保留文字不选中，用已有 `select-none` 即可
  - 右侧控制区（`:79`）：更新提示、PanelToggleButtons、三个窗口控制按钮
- 窗口控制按钮当前是 `<div>`，不受 `drag.js` 的 `CLICKABLE_TAGS` 保护；必须靠父级 `data-tauri-drag-region="false"` 阻断，或改为 `<button type="button">` 并加 `aria-label`（顺带补可访问性）。推荐两者都做。
- 菜单项 `@mousedown.stop="toggleMenu(menu.id)"` 保留；下拉菜单内部 `@mousedown.stop` 保留，避免点菜单时被 `document` 监听关闭。

`src/assets/styles/main.css:235-253`：

- 移除或收敛无效的 `-webkit-app-region` 规则；若保留兼容性，选择器改为
  `[data-tauri-drag-region]:not([data-tauri-drag-region='false'])`，并把
  `[data-tauri-drag-region='false'], [data-tauri-drag-region='false'] *` 加入 `no-drag` 列表。
- 删除无引用的 `.custom-titlebar-drag-area`（先 grep 确认无引用）。
- 保留 `data-tauri-no-drag` CSS 钩子给 `EditorToolbar.vue` / `MarkdownEditor.vue` / `App.vue` 的其他位置，避免影响非标题栏区域。

`src/components/Layout/PanelToggleButtons.vue`：按钮已是 `<button>`，可被 `drag.js` 自动识别为不可拖；保留 `data-tauri-no-drag` 供 CSS 使用即可，无需改动（若统一协议可保留双属性）。

### 阶段 3：对齐多窗口配置与 macOS 标题显示（P1）

- `src-tauri/src/commands/window.rs:92-99`：新窗口 macOS 侧改 `TitleBarStyle::Overlay` + `hiddenTitle(true)`，与主窗口一致（主窗口 `tauri.conf.json` 同步评估 `hiddenTitle: true`，避免与自绘文件名重叠）；Win/Linux 保持 `decorations(false)`。
- 复核 `tauri-plugin-window-state` 对 `main-*` 映射为 `secondary` 的恢复行为，确认改 `titleBarStyle` 不影响尺寸/位置恢复。
- `src-tauri/src/lib.rs:340-345` 注释同步更新（当前描述与真实配置一致，若 `hiddenTitle` 变化需补充）。

### 阶段 4：自动化测试与手工验收（P1）

自动化（沿用 `vitest` happy-dom 模式，参考 `src/components/Layout/__tests__/titlebar-menu.dom.spec.ts`）：

- 新增 `src/components/Layout/__tests__/titlebar-drag.dom.spec.ts`：
  - 根节点具备 `data-tauri-drag-region="deep"`；
  - 顶部菜单容器、下拉浮层、右侧控制区具备 `data-tauri-drag-region="false"`；
  - 文件名区不带 `false` 标记（可拖）；
  - 窗口控制按钮为可交互元素，点击仍分别调用 `minimizeCurrentWindow` / `toggleCurrentWindowMaximize` / `emitWindowCloseRequested`；
  - 菜单点击与拖拽标记互斥（打开菜单后菜单项不被拖拽吞掉）。
- 可加一条纯逻辑断言覆盖 `capabilities/*.json` 包含 `core:window:allow-start-dragging`（防止回归）。

手工验收（必须实机，至少 macOS + Windows）：

1. 标题栏左中右空白处拖动 → 窗口跟随移动；松手停止。
2. 双击标题栏空白处 → 最大化；再双击 → 还原。
3. Win/Linux：逐个打开 HTML 菜单，悬停切换、点击菜单项、点击空白关闭；菜单下拉项不被拖拽吞掉。
4. Win/Linux：最小化 / 最大化 / 关闭按钮；macOS：红绿灯不遮挡内容。
5. 面板切换按钮、更新提示按钮点击正常，不触发窗口拖动。
6. 新建窗口（`openEditorWindow`）执行 1–5。
7. 窗口失焦后首次点击标题栏拖动（macOS 受系统限制，记录预期表现）。

## 4. 风险与注意事项

- **权限是硬门槛**：只改前端 DOM/CSS 不会生效，反之只加权限但拖拽区仍只有 8px padding 也几乎不可用，两处必须一起改。
- **`data-tauri-no-drag` 不被 `drag.js` 识别**：阶段 2 不能只把 CSS 改了事，必须换成 `data-tauri-drag-region="false"`。
- **双击最大化不要自己再监听 `dblclick`**：`drag.js` 已内置 `internal_toggle_maximize`，重复监听会开关两次。
- **CSP 不受影响**：`drag.js` 由 Tauri 注入的初始化脚本，不走页面 `script-src`。
- **回归面**：`EditorToolbar.vue:178`、`MarkdownEditor.vue:12`、`App.vue:1471` 的 `data-tauri-no-drag` 保持不变，避免影响编辑器内部拖拽与工具栏交互。

## 5. 阶段交付顺序

| 阶段 | 改动文件 | 完成判据 |
| --- | --- | --- |
| 1 | `src-tauri/capabilities/main-window.json`、`secondary-window.json` | 二进制允许命令出现 `start_dragging` / `internal_toggle_maximize` |
| 2 | `TitleBar.vue`、`src/assets/styles/main.css` | 拖拽区覆盖标题栏空白与文件名；交互元素不触发拖拽 |
| 3 | `src-tauri/src/commands/window.rs`、`tauri.conf.json`（视 macOS 实机结果） | 主/次窗口标题栏行为一致 |
| 4 | `src/components/Layout/__tests__/titlebar-drag.dom.spec.ts` | `bun run test` / `lint` / `build:tauri` 全绿，实机验收通过 |

## 6. 实施状态

阶段 1–4 的代码改动已完成：

- 两份 capability 补 `core:window:allow-start-dragging` 与 `core:window:allow-internal-toggle-maximize`，已对照 `src-tauri/gen/schemas/acl-manifests.json` 核验权限标识符有效。
- `TitleBar.vue` 根改 `data-tauri-drag-region="deep"`，菜单容器 / 下拉浮层 / 右侧控制区改 `data-tauri-drag-region="false"`，文件名区放开可拖，三个窗口控制 `<div>` 改为带 `aria-label` 的 `<button>`。
- `main.css` 收敛 `-webkit-app-region` 选择器，排除 `data-tauri-drag-region="false"` 分支并移除无引用的 `.custom-titlebar-drag-area`。
- 主窗口 `tauri.conf.json` 与新窗口 `commands/window.rs` 统一 `Overlay` + `hiddenTitle: true`。
- 新增 `src/components/Layout/__tests__/titlebar-drag.dom.spec.ts`（3 用例）。

验证结果：`npm run test` 129 文件 / 1242 用例全绿；`npm run lint`、`npm run build`、`npx prettier --check` 通过。

待用户侧完成：因当前执行环境无 Rust/Cargo 工具链，`cargo check` / `npm run build:tauri` 未执行，需在本机跑一次 Tauri 构建并在 macOS / Windows 实机完成第 4 节手工验收清单。
