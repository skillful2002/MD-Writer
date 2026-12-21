# AI 自动补全功能规划

> 日期：2026-12-21  
> 状态：P0 / P1 / P2 已实施（2026-12-21），P3 待推进  
> 范围：MD Writer（markdown-ed）编辑区，TipTap 编辑模式与源码模式  
> 关联文档：`docs/ROADMAP.md`、`docs/AI-INTEGRATION.md`、`docs/AI-INTEGRATION-v2.md`

## 实施状态（2026-12-21）

- **P0 已实施**：代码块补全设置与运行期生效、多标签页隔离、`ai.complete` 命令入口、
  `ai_complete` 取消与独立超时、配置版本 1→2 兼容。
- **P1 已实施**：前后文窗口（FIM）、多行补全、结果清洗强化、失败原因在设置面板可见。
- **P2 已实施**：Markdown 正文单行续写；设置面板的正文 / 两者范围已放开。
- **P3 待评估**：状态提示、补全用量细分、源码模式补全。

> 验证：前端 125 个测试文件 / 1214 个用例通过，`vue-tsc` 与 `eslint` 通过。
> Rust 侧改动需在本机运行 `cargo check` / `cargo test` 复核（当前沙箱无 Rust 工具链）。

## 1. 结论与现状

“完全没有开发”并不准确：项目里已经有一版**代码块 ghost text 补全链路**，但它目前对用户不可用，也没有正文补全。

### 1.1 已存在的能力

- `src/components/Editor/tiptap/extensions/ai-ghost-text.ts`
  - 已实现 ProseMirror 插件：debounce 800ms、ghost decoration、Tab 接受、Esc 放弃、输入/移动光标即丢弃、过期请求丢弃。
  - 目前只识别 `codeBlock`，且只取模型返回的首行。
- `src/components/Editor/MarkdownEditor.vue:208-209`
  - `aiGhostEnabled = ref(false)` 硬编码为关闭。
- `src/components/Editor/tiptap/editor-extensions.ts:226-233`
  - 扩展只在 `aiGhostEnabled()` 为真时注入，且只在 `createEditor()` 时决定一次。
- `src/components/Editor/tiptap/extensions/tab-indent.ts`
  - Tab 缩进已为 ghost text 让位，避免补全和缩进抢键。
- `src/components/Editor/MarkdownEditor.vue:376-401`
  - 已注入 `aiComplete` 请求函数，拼接代码补全 prompt。
- `src/services/tauri/ai.ts:153-155` + `src-tauri/src/commands/ai.rs:1417`
  - 已有 `ai_complete` 非流式补全命令，复用 Provider 配置并记录 token 用量。

### 1.2 实际缺口

1. **没有设置入口**：`aiGhostEnabled` 恒为 false，用户无法开启。
2. **运行期切换无效**：扩展是否注入在创建编辑器时决定，改设置后需重建实例。
3. **只支持代码块**：Markdown 正文没有补全。
4. **补全能力弱**：只取首行、只取光标前文、没有代码后缀上下文、没有上下文长度上限。
5. **没有真正的取消**：`signal.aborted` 只是本地标记，Rust 侧 `ai_complete` 未接入 `ai_cancel_chat`，旧请求仍会占用连接和额度。
6. **没有手动触发**：只能等自动 debounce；没有命令面板入口，也没有默认快捷键。
7. **多标签页隐患**：`ai-ghost-text.ts:34` 的 `pendingTriggerFlag` 是模块级变量，多编辑器实例下可能互相触发调度。
8. **没有测试**：补全上下文提取、接受/放弃、过期请求、Markdown 往返保真均无自动化覆盖。
9. **文档状态不一致**：`docs/AI-INTEGRATION*.md` 仍写“AI 主体尚未开工”，`docs/ROADMAP.md:45-56` 已把 P5 标为完成；本规划落地后需同步修正。

### 1.3 已有配置基础

- AI 总开关：`global.enabled`（`src/stores/aiConfig.ts:89-101`）。
- Provider/模型发现/默认模型：`useAiConfigStore.activeProvider`。
- 预留开关：`global.autoTrigger`（`src/components/Settings/AiSettingsPanel.vue:563-573` 明确标注“当前版本仅预留”）。
- AI 配置持久化：`~/.md-writer/ai-config.json`，Rust 端 `read_ai_config` / `write_ai_config`。
- 当前 AI 配置 `configVersion = 1`（`src-tauri/src/models.rs`）；顶层结构带 `#[serde(default)]`，新增字段可做字段级兼容。

---

## 2. 目标与非目标

### 2.1 目标

1. 用户可在「设置 → AI」中开启/关闭自动补全，并选择补全范围（代码块 / 正文 / 两者）。
2. 代码块内提供可用的多行补全；Markdown 正文提供行内续写。
3. 同时支持**自动触发**和**手动触发**，默认策略保守，避免干扰输入。
4. 补全过程不打断输入、不自动插入文档、不破坏撤销栈与 Markdown 往返保真。
5. 请求可取消、可过期丢弃，有上下文预算和超时控制，避免长连接与额度浪费。
6. 补齐纯函数单测、Rust 配置/取消测试、Markdown 往返测试与手工验收清单。

### 2.2 非目标（本期不做）

- 多候选列表 / `↑` `↓` 切换多个建议。
- 补全结果自动整段改写已有文档，或静默执行多步编辑。
- 行内对话、选中文本解释、基于补全的 Agent 工具调用。
- 源码模式（textarea）补全放到 P3，视 P0–P2 的反馈再决定。
- 插件市场 / 第三方补全引擎接入。
- API Key 迁移到系统钥匙串：当前项目已有决策是直接存 `ai-config.json`，本次不扩大范围。

---

## 3. 设计原则

1. **本地优先**：只把光标附近的必要上下文发给用户已配置的 Provider，不上传整篇文档作默认行为。
2. **不替用户做决定**：补全只以 ghost text 展示，必须 Tab 或明确命令接受；Esc 或继续输入即丢弃。
3. **输入优先**：IME 组合中、选区非空、鼠标拖选中、编辑器失焦时不触发。
4. **失败静默，状态可见**：网络/模型失败不弹错、不打断输入；但设置面板和状态栏可显示最近失败原因。
5. **与现有编辑语义共存**：Tab 让位逻辑、撤销栈、Markdown parser/serializer 不被绕过。
6. **多标签页隔离**：每个编辑器实例独立调度、独立请求序列，不做模块级共享状态。

---

## 4. 交互设计

### 4.1 设置项

在「设置 → AI」新增「自动补全」分区，位于“默认参数”之后：

| 设置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| 启用自动补全 | 开关 | `false` | 总开关 `global.enabled` 关闭或没有可用模型时，本开关置灰 |
| 补全范围 | 单选 | `code` | `code` / `markdown` / `both` |
| 触发方式 | 单选 | `manual` | `manual`（手动）/ `auto`（停顿后自动）/ `off`；复用现有 `autoTrigger` 的语义 |
| 自动触发延迟 | 数字 | `800` ms | 范围 300–3000 |
| 上下文字符预算 | 数字 | `4000` | 范围 500–16000，控制 prompt 长度 |
| 补全超时 | 数字 | `8` s | 范围 2–30；独立于对话的 120s 超时 |

配置落在 `ai-config.json` 的 `global.completion` 段：

```ts
global.completion = {
  enabled: false,
  scope: 'code',
  trigger: 'manual',
  debounceMs: 800,
  contextChars: 4000,
  timeoutMs: 8000,
};
```

Rust 侧 `AiCompletionConfig` 用 `#[serde(default)]`，`AiConfigFile.config_version` 从 1 升到 2。旧配置无需数据迁移，缺失字段走默认值；`global.autoTrigger` 保留兼容，读取时作为 `trigger === 'auto'` 的旧表示。

### 4.2 触发规则

- **手动触发**：命令面板 `ai.complete`；默认不设快捷键（避免与系统输入法/系统快捷键冲突），用户可在快捷键设置中自行绑定。
- **自动触发**：光标停止移动、文档停止变化 `debounceMs` 后发起；每次请求带唯一 `requestId`（含 tabId + 序号）。
- **不触发条件**：
  - AI 总开关关闭、无可用 Provider/模型、补全开关关闭；
  - 选区非空、编辑器失焦、`view.composing` 为真；
  - 光标位于 Frontmatter、数学块、Mermaid、TOC、Emoji atom 等非文本补全上下文；
  - 光标所在块内容为空白（正文至少 2 个字符，代码块至少 1 个字符）；
  - 距离上次请求小于 `debounceMs`，或已有未完成请求（手动触发可抢占并取消旧请求）。

### 4.3 展示与接受

- Ghost text 使用 `Decoration.widget`，灰色、半透明、`white-space: pre-wrap`，`pointer-events: none`。
- 代码块内允许多行；Markdown 正文 v1 只接受单行续写，避免出现“插入文本但 Markdown 结构没变”的怪异结果。
- `Tab`：接受并插入；`Esc`：放弃；任意输入、删除、光标移动、切标签、失焦：丢弃。
- 插件未持有 ghost 时不拦截 Tab，继续交给 `tab-indent.ts`。
- 请求进行中显示一个很轻的“正在补全”内联提示（可选，P3）；失败则完全静默丢弃。

### 4.4 上下文构造

抽纯函数 `buildCompletionContext(state, options)`，输入 ProseMirror `EditorState` 和预算，输出：

```ts
{
  kind: 'code' | 'markdown';
  language?: string;          // 代码块语言
  blockType?: string;         // paragraph / heading / listItem / blockquote
  prefix: string;             // 光标前，受预算限制
  suffix: string;             // 光标后，受预算限制（fill-in-the-middle）
  documentPath?: string;      // 仅用于 prompt 中标注语言/文件名，不读文件内容
}
```

预算优先保留光标附近文本；代码块优先保留当前块，正文最多向前带 2 个相邻块作为语义背景。函数本身不发起请求、不依赖 Vue，方便单测。

---

## 5. 技术方案

### 5.1 分层与改动点

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 配置模型 | `src-tauri/src/models.rs` | 新增 `AiCompletionConfig`，`AiConfigFile` 版本升到 2 |
| 配置校验 | `src-tauri/src/commands/ai.rs` | 校验 `completion` 数值范围，`normalize_default_provider` 附近做字段兼容 |
| 前端配置类型 | `src/services/tauri/ai.ts`、`src/stores/ai-defaults.ts`、`src/stores/aiConfig.ts` | 类型、默认值、normalizeConfig 补齐字段 |
| 设置 UI | `src/components/Settings/AiSettingsPanel.vue` | 新增“自动补全”分区 |
| 请求服务 | `src/services/tauri/ai.ts` | `aiCompleteRequest` 支持 `feature`、`timeoutMs`、`requestId` |
| Rust 命令 | `src-tauri/src/commands/ai.rs` | `ai_complete` 接入取消注册表与短超时；prompt 按 feature 区分 |
| 命令登记 | `src/services/tauri/command-names.ts`、`src-tauri/src/lib.rs` | 若新增独立取消命令则登记；优先复用 `ai_cancel_chat` |
| 上下文纯函数 | 新增 `src/components/Editor/tiptap/ai-completion-context.ts` + `__tests__` | 预算裁剪、块类型识别、禁用上下文判定 |
| 调度 composable | 新增 `src/components/Editor/tiptap/use-ai-completion.ts` | 防抖、请求序列、取消、设置读取、错误静默 |
| 编辑器扩展 | `src/components/Editor/tiptap/extensions/ai-ghost-text.ts` | 改造为通用补全扩展；多实例隔离；多行渲染；Tab/Esc 仲裁 |
| 接线 | `src/components/Editor/MarkdownEditor.vue`、`editor-extensions.ts` | 始终注入扩展，由 `isEnabled()` 控制；传入新调度器 |
| 命令面板 | `src/commands/registry.ts` + 现有 dispatcher | 新增 `ai.complete`（`scope: 'editor'`，无默认快捷键） |
| 样式 | `src/assets/styles/main.css` | ghost text 多行显示、代码块缩进对齐、浅/深色模式对比度 |

### 5.2 关键实现决策

1. **扩展始终注入**：`createEditorExtensions()` 不再按首次开关决定是否注册，避免运行期改设置不生效；由 `isEnabled()` 在触发时判断。
2. **去掉模块级 dirty 标记**：`pendingTriggerFlag` 改为 PluginKey storage 内字段，彻底隔离多标签页。
3. **取消复用现有机制**：`ai_cancel_chat(requestId)` 已通过 `AiActiveRequests` 支持按 id 取消。`ai_complete` 需要把 requestId 注册进去，并在发送前/响应后用 `is_cancelled` 检查；Rust 侧用 `tokio::select!` 或可取消请求在超时/取消时立即退出。
4. **超时独立于对话**：补全使用 `completion.timeoutMs`（默认 8s），不复用 `CHAT_HTTP_TIMEOUT = 120s`。`advanced.timeoutMs` 继续用于高级覆盖。
5. **用量记录**：沿用 `record_usage_from_chat`，`feature` 使用 `codeCompletion` / `textCompletion`，便于现有报表按功能分组；失败/取消是否记账沿用现有对话口径，避免重复统计。
6. **Prompt 防污染**：在 prompt 中明确“只输出补全文本，不重复上下文、不加解释、不加代码围栏”；前端收到结果后做后处理：去首尾围栏、去回显前缀、裁掉超过预算的行数；为空则静默丢弃。
7. **接受插入**：代码块用 `tr.insertText()`；正文单行续写同样用 `tr.insertText()`。如果未来放开多行正文，必须改为 `insertContent` 并补 Markdown round-trip 用例，不能直接塞换行。
8. **源码模式**：复用 `buildCompletionContext` 的文本切片思路，但由 `SourceEditorView.vue` 单独实现 textarea 的 decoration/按键接受；不在 P0–P2 内。

### 5.3 与现有功能的边界

- `autoTrigger` 旧开关不再“仅预留”；作为 `completion.trigger` 的兼容别名。
- 悬浮菜单的「AI 解析」、AI Dock、功能命令都不改；补全仍走 `ai_complete`，不走 `ai_chat` 和会话历史。
- 折叠、标题引用、Emoji、Slash 菜单、MarkdownInput 的 pending 机制不改动；补全只在它们不激活的文本/代码上下文工作。
- 不绕过 `src/services/tauri/`，不新增前端直连 HTTP。

---

## 6. 分阶段实施

### P0：让现有代码块补全真正可用

**内容**

- 配置新增 `global.completion`，含 `configVersion` 1→2 与默认值兼容。
- 设置面板新增“自动补全”分区，默认关闭、手动触发。
- `MarkdownEditor.vue` 移除硬编码 `aiGhostEnabled = false`，改为读取 store。
- `editor-extensions.ts` 始终注入补全扩展。
- `ai-ghost-text.ts` 去掉模块级 dirty 标记，修多标签页串扰。
- `ai_complete` 接入 `ai_cancel_chat`，加短超时。
- 新增 `ai.complete` 命令面板入口。

**验收**

- 设置开启 + 配置模型后，代码块内停顿出现 ghost text；Tab 接受、Esc 放弃。
- 关闭设置后立即生效，无需重开文档。
- 两个标签页同时打开时，一个标签的输入不会触发另一个标签的补全。
- 光标移动或 Esc 后调用取消，Rust 端请求确实退出。
- `bun run test` / `bun run lint` / `cargo test` 通过。

### P1：增强代码补全质量

**内容**

- 抽取 `buildCompletionContext()`，加入 suffix 上下文、语言标识、字符预算。
- 支持多行 ghost text 与代码块缩进对齐。
- 手动触发可抢占旧请求；自动触发不并发。
- 补全结果后处理（去围栏、去回显、行数上限）。
- 失败静默 + 最近失败原因写入设置面板。

**验收**

- 光标在代码中间时，模型能基于前后文补全（fill-in-the-middle 场景）。
- 多行建议显示与接受后，代码块语言属性不变，保存重开一致。
- 超过上下文预算时只发送预算内文本。
- 旧请求结果不会覆盖新建议。

### P2：Markdown 正文补全

**内容**

- 允许 `paragraph` / `heading` / `listItem` / `blockquote` 内的单行续写。
- 明确排除 Frontmatter、数学、Mermaid、TOC、Emoji atom 等上下文。
- 正文 prompt 与代码 prompt 分开（`feature: textCompletion`）。
- 补 Markdown round-trip 用例，确保接受补全后解析/序列化不丢结构。

**验收**

- 中文/英文正文、列表项、引用内均可续写；接受后只改当前块文本。
- 标题内补全不会误创建标题标记；列表项内不会破坏列表结构。
- 在数学块 / Mermaid 内不触发补全。

### P3：体验与成本优化

**内容（按反馈取用）**

- 轻量“正在补全”状态提示与最近失败原因展示。
- 状态栏/设置面板显示补全请求数与 token 消耗（复用现有报表）。
- 手动触发默认快捷键评估：先不设默认；如用户要求，候选 `Mod-Alt-g` 并经冲突检测通过后加入。
- 源码模式（textarea）补全探索。
- 多候选列表（建议不做，投入产出比低）。

**验收**

- 用户可清楚知道补全是否在工作、为何不工作。
- 补全消耗能在现有 AI 用量报表中按 feature 区分。

---

## 7. 测试计划

### 7.1 自动化测试

- `src/components/Editor/tiptap/__tests__/ai-completion-context.spec.ts`
  - 代码块/正文块识别、预算裁剪、suffix 提取、禁用上下文、IME/选区状态输入。
  - 多标签页 storage 隔离：两个 state 各自触发不串。
- `src/components/Editor/tiptap/markdown/__tests__/roundtrip.spec.ts`
  - 代码块接受多行补全后 `language` 属性保持。
  - 正文、列表、引用接受单行续写后 Markdown 往返一致。
- `src/stores/__tests__/ai-config.spec.ts`（若现有测试文件命名不同则就近扩展）
  - `completion` 字段缺失时走默认值；`enabled: false` 不被覆盖；`configVersion` 1→2 升级。
  - `autoTrigger` 旧值到 `trigger` 的兼容映射。
- Rust `src-tauri/src/commands/ai.rs` 内测试
  - 配置校验拒绝非法 debounce/timeout/contextChars。
  - 取消 requestId 后 `ai_complete` 不再继续等待响应。
  - completion 用量记录 feature 正确。

### 7.2 手工验收矩阵

| 场景 | 预期 |
| --- | --- |
| AI 总开关关闭 | 补全不触发，设置项置灰 |
| 未配置 Provider/模型 | 补全不触发，提示去设置 |
| 代码块内停顿 | ghost text 出现，Tab 接受 / Esc 放弃 |
| 正文段落内停顿 | 单行续写出现，接受后文档结构不变 |
| 输入中继续打字 | ghost 立即消失，不打断输入 |
| 中文 IME 组合中 | 不触发补全 |
| 切标签 / 失焦 | 请求取消，ghost 消失 |
| 远程模型超时 | 静默失败，界面不卡死 |
| 接受后保存重开 | 内容与补全前结构一致，无重复段落 |

---

## 8. 风险与待确认决策

| 风险/决策 | 建议 | 需要用户确认吗 |
| --- | --- | --- |
| 默认触发方式 | 默认 `manual`，避免自动请求产生费用和打扰；用户可在设置改 `auto` | 是 |
| 正文补全是否默认开启 | 默认只开代码块；正文作为 P2，完成后再决定是否默认开启 | 是 |
| 多行正文补全 | v1 不做，先保证单行续写与 Markdown 保真 | 否（技术建议） |
| 默认快捷键 | 不设默认，避免系统冲突；命令面板可调用，用户自行绑定 | 是 |
| 源码模式补全 | 放 P3，先看编辑模式反馈 | 是 |
| API Key 存明文 | 沿用现有决策，本次不改 | 否 |
| 文档同步 | 实施时同步修正 `ROADMAP.md` 与 `AI-INTEGRATION*.md` 的过时状态 | 否 |

---

## 9. 里程碑与工作量估计

| 阶段 | 估计工作量 | 可独立交付 |
| --- | --- | --- |
| P0 | 1–2 天 | 是：代码块补全可用、可取消、有设置 |
| P1 | 1–2 天 | 是：补全质量与多标签页稳定性 |
| P2 | 2–3 天 | 是：正文补全 |
| P3 | 1–2 天/项 | 按反馈取舍 |

估计基于“不引入新第三方依赖、复用现有 `ai_complete` 与 Provider 配置”的前提；若决定支持多候选 UI 或源码模式，需单独估时。

---

## 10. 文档同步清单

实施完成后需同步：

- `docs/ROADMAP.md`：新增 P5.x / P10 自动补全条目，避免继续写“代码补全已完成但不可用”。
- `docs/AI-INTEGRATION.md`、`docs/AI-INTEGRATION-v2.md`：修正“AI 主体尚未开工”的过时状态，补齐补全章节。
- `docs/README.md`：如新增独立规划文档，加入索引。
- `AGENTS.md`：如新增 composable / 纯函数模块，按“What lives where”补一行说明。
- `CHANGELOG.md`：按实际发布版本记录。
