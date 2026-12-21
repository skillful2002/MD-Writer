# MD Writer — 分支准备 + AI 能力完整实施方案

> 状态说明（2026-12-21）：本文为历史实施方案，文中“AI 主体尚未开工”等状态已过时。
> 当前 AI 能力状态以 `docs/ROADMAP.md` 与 `docs/AI-AUTOCOMPLETE-PLAN.md` 为准。

> 版本：v2.1 · 日期：2026-11-29
> 范围：markdown-ed（MD Writer）项目
> 文档性质：实施方案与逐步骤执行计划（逐步确认制）
> 本版性质：在 v2.0 基础上按用户决策修订配置存储方案（所有配置统一 `~/.md-writer/`，主设置与 AI 配置分文件）

## 执行状态速览

| 项 | 状态 |
| --- | --- |
| 方案定稿 | ✅ v2.1（用户已确认：全部配置入 `~/.md-writer/`，分 `settings.json` + `ai-config.json` 两文件） |
| 阶段零：建 `release/v1.2.0` 存档分支并切回 main | ✅ 已完成（2026-11-24） |
| 存档分支推送 Gitee / GitHub | ✅ 已完成（2026-11-25），两端均指向 `e8a7f31bbbd…` |
| P0 / P1 / P2 AI 主体实施 | ⏭️ 未开工，等待用户逐步确认 |
| 下一步 | P0 步骤 1 — 配置目录迁移与主设置域重建（`~/.md-writer/` + Rust config.rs） |

执行方式：**一次只执行一步，每步完成后停下展示结果，等待用户明确确认后再进行下一步。**

每步完成定义（DoD，全程一致）：

1. `bun run test` 通过，且包含本步触发的规范 §8 要求的测试类型
2. `bun run lint` 通过
3. 不绕过 `src/services/tauri/`、command registry、Markdown plugin registry
4. 涉及领域能力或权限边界变化时，同步 ARCHITECTURE / ENGINEERING_STANDARDS（§7 文档原则）

---

## 变更记录（v1.6 → v2.1）

| # | 变更 | 类型 | 理由 |
| --- | --- | --- | --- |
| C1 | 流式回复改用 Tauri 2 IPC `Channel<AiStreamEvent>`，不新增领域事件；`ai_chat` 自 P0 起即为流式签名 + `ai_cancel_chat` 取消 | 架构定型 | 工程标准 §5：新事件须论证必要性；Channel 是命令返回通道，无需新事件名；先非流式后补流式会返工 |
| C2 | **（v2.1 按用户决策定稿）** 所有配置统一 `~/.md-writer/`：主设置 `settings.json`（含 focusMode）与 AI 配置 `ai-config.json` **分文件保存**；主设置持久化由 plugin-store 切换为 Rust 领域命令 `commands/config.rs`，一次性迁移、旧文件保留备份 | 决策修订（用户已确认） | 满足「全部配置入 `~/.md-writer/`」；plugin-store 路径锚定 `app_data_dir/`，无法表达该目录，属「插件不能表达业务语义」的例外（标准 §1 允许）；Rust 端 `menu.rs` 已直接读设置文件，持久化收敛 Rust 后读写同源 |
| C3 | 新增 composable 层：`useAiSession` / `useAiDock` / `useAiUsage`；App.vue 仅组合 | 规范对齐 | 工程标准 §3：复杂行为下沉 composable，App.vue 只做组合面 |
| C4 | `ai-usage.json` / `sessions/` / `settings.json` 写路径收敛到 Rust 单一 writer（`state.rs` Mutex） | 规范对齐 | 项目支持多窗口，各窗口并发写必须 Rust 端串行化 |
| C5 | 代码补全（ghost text）从 P1 功能命令批次中拆出，独立为 P2 步骤 | 排期优化 | inline ghost text 涉及 TipTap 插件级实现，与其余 4 个对话型功能不同量级 |
| C6 | CSV 导出路径明确：`plugin-dialog`（已有 `dialog.ts`）选路径 + Rust 命令落盘 | 规范对齐 | ARCHITECTURE：导出文件写入走 Rust 落盘 |
| C7 | 每步统一 DoD（见上） | 流程 | 原计划无逐步验收标准 |

未修订的 v1.6 定稿决策（2–14 条）全部保留，含义不变。

---

## 阶段零：分支准备 ✅

已完成并核对（2026-11-29 复核）：

- `release/v1.2.0` 本地存在，`gitee/release/v1.2.0` 与 `github/release/v1.2.0` 均指向 `e8a7f31bbbdcdeacc3907211b59c23bb2a67a87a`
- `main` 同指向 `e8a7f31`，工作区干净（仅本文档未跟踪）
- AI 实施的所有改动只进 `main`；v1.2.0 代码基线由存档分支保留

---

## 一、目标与现状

`markdown-ed` 是 local-first 编辑器（README：nothing is uploaded to the cloud）。当前无 AI SDK，但 `src-tauri/Cargo.toml:30` 已有 `reqwest 0.12`（`json` feature，P0 需补 `stream`）；`tokio`（`macros` + `rt-multi-thread`）已具备。

**现状核对（与持久化相关，2026-11-29）**：

- 主设置由前端 `src/services/tauri/store.ts` 经 `tauri-plugin-store` 的 `LazyStore('settings.json')` 写入 `app_data_dir/settings.json`，两个 key：`settings` 与 `focusMode`
- Rust 侧 `src-tauri/src/menu.rs:326`（`read_recent_menu_limit`）直接读 `app_data_dir/settings.json` 取 `recentFoldersInMenu`
- 结论：配置目录迁移是**持久化域切换**（plugin-store → Rust 领域命令），不是简单改路径；`menu.rs` 必须同步改读新位置

**目标**：保持本地优先，加入可配置的多模型能力、右下角 AI 对话面板（AI Dock）、可迭代且持久化的会话、Token 统计与按日/月报表，以及本地数据管理。

## 二、已定稿决策

> 标注「v2.1」的条目为本版新增/修订，其余为 v1.6 原定稿决策。

1. **（v2.1 修订，用户已确认）** 所有配置与数据统一放在用户目录 `~/.md-writer/`：应用主设置存 `settings.json`（含 focusMode），AI 配置存 `ai-config.json`，**两个文件分开保存**；主设置持久化由 plugin-store 切换为 Rust `commands/config.rs`，一次性迁移，旧文件保留备份。
2. 默认关闭、显式开启、本地优先、结果可确认、不自动落盘。
3. 会话持久化到本地，跨重启恢复；缺省保留 30 天，可修改。
4. 单个会话内历史轮次缺省保留 10 次，可修改。
5. 本地模型支持 token 估算；只统计 token 用量，不计算价格。估算先用字符近似（按语言系数），不引入 tokenizer 重依赖，接口预留替换点。
6. API Key 通过系统钥匙串（`keyring` crate）在 macOS/Windows/Linux 三平台保存。
7. AI Dock 默认收起，暂不支持拖拽。
8. 模型列表缓存采用 stale-while-revalidate；配置期拉取的列表写入 `model-cache.json` 作为初值。
9. `ai-usage.json` 统计数据长期保存；CSV 只导出 token 使用情况。
10. 不需要语音与附件输入；Claude 原生协议适配器不纳入。
11. Provider 配置期主动拉取一次模型列表并展示，用户选择缺省模型（`defaultModelId`）；运行时可在 Dock 切换默认 Provider 与默认模型（写回配置，对之后的新会话生效）。
12. 内置常见 Provider 预设，baseUrl/name/参数均为默认值、均可修改；`custom` 的 baseUrl 必填。
12.1 **（默认 Provider）** 任一 Provider 可「设为默认」（`global.defaultProviderId`）；未设置、或所指 Provider 被删除/停用/未选模型时，回退到第一个可用 Provider。
12.2 **（总开关默认关闭）** 首次运行（无 `ai-config.json`）`global.enabled` 为 `false`，设置面板只展示总开关、其余配置项收起；旧配置缺该字段时仍按启用处理。
13. 单轮触发、多轮可迭代：任何功能发起后建立会话，满意后再接受。
14. 分支策略：AI 在 main 开发；存档分支 `release/v1.2.0`。
15. **（v2.0 新增）** 流式回复走 Tauri IPC `Channel`，不新增领域事件；若未来确需广播型事件，先按工程标准 §5 论证再进 `event-names.ts` / `events.rs`。
16. **（v2.0 新增，v2.1 扩展）** `~/.md-writer/` 下所有文件（含 `settings.json`）的写操作只发生在 Rust 端，前端只读 DTO / 发命令。
17. **（v2.1 新增）** 主设置迁移完成后，移除 `tauri-plugin-store` 依赖及对应 capability 权限（capability 最小权限原则）；`store.ts` 替换为 `config.ts`（业务语义命名）。

## 三、总体架构原则

**大模型负责文本理解与生成；智能体负责多步骤编排；确定性能力留在 Rust/TipTap。**

- 配置与使用分离：配置期设 Provider、拉取模型列表并选缺省模型；运行时用缺省模型建会话、可临时切换。
- 多步骤任务用智能体；文件保存、冲突检测、命令注册、Markdown 解析/序列化不交给 AI。
- 最小上下文：首轮只发选区/代码块/当前文件；迭代轮只发「上一轮结果 + 修改指令」。
- AI 输出作为建议，确认后走编辑器 transaction 插入，正常进入脏状态与保存流程（`markUserEdit()` 语义不变）。

```mermaid
flowchart LR
    UI[编辑区入口 / AI Dock] --> Comp[useAiDock / useAiSession / useAiUsage]
    Comp --> Svc[src/services/tauri/ai.ts]
    Svc --> Config[stores/aiConfig.ts: Provider + 预设 + baseUrl + 缺省模型]
    Svc --> Session[stores/ai.ts + useAiSession: 会话 + 迭代上下文]
    Svc --> Rust[commands/ai.rs + ai_usage.rs + config.rs]
    Rust --> Channel[Channel<AiStreamEvent> 流式返回 + ai_cancel_chat]
    Rust --> Store[~/.md-writer/ settings/ai-config/usage/model-cache/sessions]
    Rust --> Writer[单一 writer: Mutex 串行化写盘]
    Rust --> Keyring[macOS/Windows/Linux 系统钥匙串]
    Rust --> Endpoint[可配置 baseUrl: 官方/网关/代理/本地]
    Endpoint --> Provider[Ollama / OpenAI-compatible]
    Provider --> Dock[流式回复 + 过程时间线 + Token 徽标]
    Dock --> Editor[PM transaction]
    Editor --> FileStore[fileStore.markUserEdit]
```

分层规则（沿用现有工程规范，逐条对应）：

- 前端不直接 `invoke` / `listen`：所有 AI 原生交互经 `src/services/tauri/ai.ts`，命令名进 `command-names.ts`（标准 §1）。
- 设置持久化经 `src/services/tauri/config.ts`（业务语义命名，替换原 `store.ts`），标准 §1。
- Rust 命令返回 DTO + `AppError`（结构化 `code + message`），网络错误用 `AppError::Network`，超时/取消新增专用变体（标准 §2）。
- DTO 统一放 `src-tauri/src/models.rs`（或 `models/ai.rs`），不散落在命令实现里（标准 §2）。
- 新命令进 `src/commands/registry.ts`（前端命令面板域）与 Rust `generate_handler!`，菜单/快捷键/命令面板共享同一来源，并同步 registry 契约测试（标准 §4）。
- AI 结果接受走编辑器 transaction（`MarkdownEditor.vue` 已暴露 getContent/getDoc/getEditorView/getSelectionMarkdown）。
- 不新增 Markdown 语法，不触碰 plugin registry；AI 插入内容以 round-trip 测试兜底（标准 §6）。

## 四、数据目录结构（v2.1）

```
~/.md-writer/                      # 全部应用配置与 AI 数据；写操作只发生在 Rust 端（决策 16）
├── settings.json                  # 应用主设置：{ configVersion, settings: {...}, focusMode }
│                                  #   迁移自 app_data_dir/settings.json（一次性，旧文件改名 .bak 保留）
├── ai-config.json                 # AI 配置：{ configVersion, global: {...}, providers: [...] }
│                                  #   global: 自动触发/historyRounds/sessionRetentionDays/tokenBudget 等
├── ai-usage.json                  # Token 使用记录（长期保存，只记 token；Rust 端追加写）
├── model-cache.json               # 模型列表缓存（配置期写入初值 + 缓存优先 + 后台更新）
└── sessions/
    └── <session-id>.json          # 持久化会话（缺省保留 30 天）
```

- **主设置迁移（C2 核心）**：`commands/config.rs` 提供 `read_app_settings` / `write_app_settings`；启动时检测 `app_data_dir/settings.json` 存在且 `~/.md-writer/settings.json` 不存在 → 整体迁入（含 focusMode key），旧文件重命名为 `settings.json.bak`，不删除。存储位置迁移与 configVersion 无关，不抬版本号，避免触发全量 normalize 副作用。
- `menu.rs` 的 `read_recent_menu_limit` 改读 `~/.md-writer/settings.json`；迁移窗口内（旧文件存在但新文件不存在时）兼容读旧位置。
- 迁移完成后移除 `tauri-plugin-store` 依赖与 capability 权限（决策 17）。
- API Key 不写入该目录，只存钥匙串引用键名。
- 会话文件按 `updatedAt` 判断保留期；清理只作用于 `sessions/`。
- 所有写入经 Rust 单一 writer（C4）：`state.rs` 持有 `Mutex<AiStoreWriter>`，settings、ai-config、usage 追加、会话落盘、缓存更新全部串行化。

## 五、功能场景矩阵

（与 v1.6 一致）

| 场景 | 模型/智能体 | 能完成的事情 | 边界 |
| --- | --- | --- | --- |
| 选区改写 | 单轮大模型 | 润色、缩写、扩写、改语气、纠错、转正式/口语 | 只处理选区，替换需确认 |
| 全文理解 | 单轮大模型 | 摘要、标题、大纲、标签、待办提取 | 用户主动触发 |
| 翻译 | 单轮大模型 | 中英互译、保持 Markdown 结构、术语统一 | 不破坏结构 |
| 技术文档辅助 | 单轮大模型 | 解释代码、补注释、生成 Mermaid、转表格 | 需预览 |
| 写作陪伴 | 单轮/多轮 | 续写、列大纲、会议纪要模板、连续追问 | 不自动插入 |
| 代码补全 | 单轮大模型 | 代码块/源码文件内按上下文补全 | 手动优先，Tab 接受 / Esc 放弃（P2，C5） |
| 工作区整理 | 智能体 | 找重复、断链、缺失图片、术语不一致 | 只读工具优先 |
| 批量编辑 | 智能体 | 统一标题层级、术语、链接格式，逐文件建议 | 逐个接受，不静默改 |
| 本地隐私 | Ollama | 敏感内容不出本机、离线写作 | 能力取决于本地模型 |

## 六、可迭代会话机制

（与 v1.6 一致，补充实现归属）

- 每次功能触发创建 `AiSession`，固定保存初始 `sourceContext`；后续轮次基于「初始上下文 + 上一轮结果 + 新指令」生成新版本。
- 会话记录 `providerId` / `modelId`：新建会话时 `modelId` 取 `defaultModelId`，Dock 临时切换仅对该会话生效。
- 持久化到 `~/.md-writer/sessions/<id>.json`，应用启动加载最近会话，跨重启恢复；读写全部经 `useAiSession` → service → Rust。
- 两级保留：单会话内 `historyRounds`（缺省 10）；会话文件整体 `sessionRetentionDays`（缺省 30）。
- 每轮结果可独立「采纳此版」插入文档；接受后仍可继续迭代。
- `Esc` 放弃当前轮，会话回到上一版本，文档不变。

## 七、AiProvider 配置管理

### 7.1 内置预设（同 v1.6）

| 预设 ID | 显示名称 | 协议 | 默认 Base URL |
| --- | --- | --- | --- |
| `ollama` | Ollama（本地） | Ollama 原生 | `http://localhost:11434` |
| `openai` | OpenAI | OpenAI-compatible | `https://api.openai.com/v1` |
| `deepseek` | DeepSeek | OpenAI-compatible | `https://api.deepseek.com/v1` |
| `qwen` | 通义千问 | OpenAI-compatible | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `glm` | 智谱 GLM | OpenAI-compatible | `https://open.bigmodel.cn/api/paas/v4` |
| `moonshot` | Moonshot（Kimi） | OpenAI-compatible | `https://api.moonshot.cn/v1` |
| `gemini` | Google Gemini | OpenAI-compatible | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `custom` | 自定义 | OpenAI-compatible | 空（必须手填） |

> Claude 原生协议适配器不纳入。

### 7.2 模型发现（同 v1.6 策略）

**配置期**：选预设 → 自动填充（均可改）→ 填 API Key（远程）→ 「获取模型列表」按 `baseUrl` 调 `ai_list_models`（Ollama `GET /api/tags`，OpenAI-compatible `GET /v1/models`）→ 展示列表并写 `model-cache.json` → 选定 `defaultModelId` → 失败保留旧缓存、未成功过则提示手动输入模型 ID。

**缓存键约定**：`ai_list_models` 的 `providerId` 是 **Provider 实例 id**（`providers[].id`），同时作为 `model-cache.json` 的键；协议与默认地址由独立的 `presetId` 决定（缺省回退到 `providerId`，兼容旧调用）。运行时 `ai_get_cached_models` 用同一 `providerId` 读回，配置期与运行时的列表因此互通。

**运行时**：切换 Provider 立即显示缓存列表，后台异步拉取更新（stale-while-revalidate）；刷新失败保留旧缓存并轻量提示，不阻塞使用。

### 7.3 数据结构

```ts
type AiProviderPresetId =
  | 'ollama' | 'openai' | 'deepseek' | 'qwen'
  | 'glm' | 'moonshot' | 'gemini' | 'custom';

type AiAdvancedParams = {
  temperature?: number;        // 默认 0.7
  topP?: number;               // 默认 1.0
  maxTokens?: number;          // 默认 2048
  frequencyPenalty?: number;
  presencePenalty?: number;
  timeoutMs?: number;          // 默认 30000
  contextWindow?: number;
  headers?: Record<string, string>;
};

type AiProviderConfig = {
  id: string;
  presetId: AiProviderPresetId;
  name: string;
  baseUrl: string;
  apiKeyRef?: string;          // 钥匙串引用，Ollama 不需要
  enabled: boolean;
  defaultModelId?: string;
  advanced: AiAdvancedParams;
};
```

### 7.4 流式契约（v2.0 新增，C1）

```ts
// 命令：ai_chat(request: AiChatRequest, onEvent: Channel<AiStreamEvent>) -> AiChatResult
// 命令：ai_cancel_chat(requestId: string) -> void
type AiStreamEvent =
  | { type: 'delta'; requestId: string; contentDelta: string }
  | { type: 'usage'; requestId: string; usage: AiUsage }
  | { type: 'step'; requestId: string; step: AiStep }        // P2 智能体过程时间线复用
  | { type: 'done'; requestId: string }
  | { type: 'error'; requestId: string; error: AiErrorPayload };
```

- `Channel` 是命令返回通道，**不进入 `event-names.ts`**；前端在 `services/tauri/ai.ts` 内消费并回调给 composable。
- 取消以 `requestId` 为键，Rust 端 `state.rs` 维护活跃请求表；前端「停止」按钮调 `ai_cancel_chat`，被取消轮次标记 `cancelled` 并照常记 token。
- `reqwest` 增加 `stream` feature；SSE 解析在 Rust 端完成，前端只见 `AiStreamEvent`。

## 八、UI/UX 设计

### 8.1 设置面板 AI 配置块（四分区，同 v1.6）

- **总开关（置顶）**：「启用 AI 功能」。首次运行默认关闭，关闭时下方 A/B/C/D 全部收起（不渲染，避免无效配置干扰）；开启后立即落盘并展开其余分区。关闭不清理任何 Provider 配置。
- **A Provider 配置**：卡片列表；选预设自动填充；baseUrl 可编辑（附「重置为默认」）；API Key、高级参数折叠面板；「获取模型列表」→ 展示列表、点选缺省、支持重拉与手动输入模型 ID；展示拉取时间。卡片悬停/聚焦时右侧浮出「设为默认」「删除」两个等宽按钮（浮在卡片上、收在边框内、上下均匀排列），已是默认时前者置灰为「当前默认」；删除需二次确认，删掉默认项会自动清空 `defaultProviderId`。
- **B 默认参数**：自动触发开关；历史轮次保留数；会话保留天数；token 预算阈值（存于 `ai-config.json` 的 `global` 段）。
- **C Token 统计**：日视图柱状图/热力图、月视图汇总、分组明细表；CSV 导出（仅 token 字段，经 plugin-dialog 选路径 + Rust 落盘，C6）。
- **D 数据管理**：会话空间统计；按日期清理（30/90 天/自定义），清理前预览并二次确认；`ai-usage.json` 不清理。

### 8.2 AI Dock（同 v1.6）

固定右下角、默认收起为胶囊 + token 徽标；展开宽 360–420px、高 ≤70vh、不可拖拽；标题栏下方一行「Provider / 模型」切换条（切换即写回默认配置；模型下拉列出 Provider 提供的**全部**模型，先命中 `model-cache` 立即渲染、再后台同步，仅在列表变化时更新，`↻` 强制重同步）；上下文 chip（含预估 token）；流式回复 + 过程时间线；每轮底部 `采纳此版` / `继续修改` / `对比上一版` / `放弃`；历史轮次折叠、两轮 Diff；输入区快捷命令 + 发送 + 停止；底部会话累计 token 条。

### 8.3 各功能入口与结果

| 功能 | 入口 | 结果呈现 |
| --- | --- | --- |
| 选区改写 | 气泡菜单、`/润色` | 候选卡片 + Diff，采纳/插入/放弃 |
| 全文理解 | 命令面板、Dock | 摘要卡片、大纲树、标签列表 |
| 翻译 | 选区气泡、Dock | 双栏对照，替换或插入 |
| 技术文档 | 代码块选中 | 代码说明、Mermaid 预览、表格 |
| 写作陪伴 | Dock 对话 | 流式回复，可追问，不自动插入 |
| 代码补全 | 代码块按钮、快捷键 | inline ghost text + 候选列表（P2） |
| 整理/批量 | Dock 智能体模式 | 问题清单、逐文件 Diff 逐个确认 |

入口接线方式：BubbleMenu / SlashMenu / 命令面板全部走 `registry.ts` + `useCommandDispatcher`，不在组件内散落触发逻辑；Slash 菜单沿用 `slash-commands.ts` 现有注册结构。

## 九、Token 统计（同 v1.6，补实现归属）

- 每次调用由 Rust 在 `ai_chat` 结束（含失败/取消）时写 `AiUsageRecord` 到 `ai-usage.json`（经单一 writer）；本地未返回 usage 时用字符近似估算并标 `estimated: true`，界面显示 `~`。
- 显示三层：单条消息 token 行；Dock 底部会话累计；状态栏全局徽标（经 `useAiUsage`）。
- 报表：日/月视图、按 Provider/Model/功能/会话分组，不显示费用。
- CSV 导出：只导出 token 字段；经 `dialog.ts`（plugin-dialog）选路径 + `ai_usage.rs` 落盘（C6）。

## 十、安全与隐私

（同 v1.6）默认关闭；本地优先；密钥经 `keyring` crate 存三平台系统钥匙串，配置目录只存引用键名；远程发送前展示实际目标域名；工具白名单（只读优先）；写操作二次确认；统计纯本地不上传；会话清理二次确认且仅作用于 `sessions/`；模型列表拉取为只读请求，不发送文档内容。

## 十一、核心数据模型

（同 v1.6：`AiConfig` / `AiSession` / `AiMessage` / `AiState` / `AiUsage`；Rust 侧 DTO 镜像定义于 `models.rs`，字段命名遵循现有 DTO 风格）

## 十二、关键文件清单（v2.1 修订）

**新增（Rust）**

- `src-tauri/src/commands/config.rs` — `read_app_settings` / `write_app_settings` + 一次性迁移逻辑（旧 `app_data_dir/settings.json` → `~/.md-writer/settings.json`，旧文件 .bak）
- `src-tauri/src/commands/ai.rs` — `ai_chat`（Channel 流式）/ `ai_cancel_chat` / `ai_check_config` / `ai_list_models`
- `src-tauri/src/commands/ai_usage.rs` — 统计读写 / 会话清理 / 空间统计 / CSV 落盘
- `src-tauri/src/models.rs`（或 `models/ai.rs`）— AI DTO 与 `AiStreamEvent` payload
- `src-tauri/src/error.rs` — 新增超时 / 取消错误变体（保持结构化 `code + message`）
- `src-tauri/src/state.rs` — 活跃请求表（取消）+ `Mutex<AiStoreWriter>`（单一写盘）
- `src-tauri/src/lib.rs` — `generate_handler!` 注册新命令
- `Cargo.toml` — `reqwest` 加 `stream` feature；新增 `keyring`；迁移完成后移除 `tauri-plugin-store`

**新增（前端）**

- `src/services/tauri/config.ts` — 替换 `store.ts`：read/write app settings + focusMode（业务语义命名 + 契约测试）
- `src/services/tauri/ai.ts` — 唯一 invoke/Channel 消费点 + 结构化错误映射
- `src/services/tauri/command-names.ts` — 新命令名
- `src/stores/aiConfig.ts`、`src/stores/ai.ts`、`src/stores/aiUsage.ts` — 跨组件共享状态
- `src/composables/useAiSession.ts` — 会话生命周期、迭代上下文、持久化触发
- `src/composables/useAiDock.ts` — Dock 开合、流式消费、轮次 UI 状态
- `src/composables/useAiUsage.ts` — 统计查询、徽标、报表数据
- `src/components/AI/`：AiDock.vue、AiMessage.vue、AiUsageBadge.vue、AiContextChip.vue、AiDiffPreview.vue、AiUsageChart.vue、AiUsageTable.vue
- `src/components/Settings/AiSettingsPanel.vue`

**修改（前端 / 配置）**

- `src/services/tauri/store.ts` — 迁移后删除，职责由 `config.ts` 接管；`window-store.spec.ts` 相应改为 `config.spec.ts`
- `src/stores/settings.ts` — 读写切换到 `config.ts`；configVersion 迁移链保留（本次不抬版本）
- `src/components/Settings/SettingsSidebarNav.vue`、`SettingsModal.vue` — AI 分页
- `src/commands/registry.ts` — `ai.*` 命令 + registry 契约测试同步
- `src/composables/useCommandDispatcher.ts` — AI 命令回调
- `src/components/Editor/MarkdownEditor.vue` — 暴露上下文/插入方法（沿用现有 exposed API）
- `src/components/Editor/views/BubbleMenu.vue`、`SlashMenu.vue`、`tiptap/extensions/slash-commands.ts`、`tiptap/extensions/code-block.ts`、`SourceEditorView.vue` — 入口
- `src/App.vue` — 仅组合：挂 `useAiDock` / `useAiUsage`，状态栏徽标插槽（C3，不堆业务副作用）
- `src-tauri/capabilities/*` — 移除 store 权限，按需申请 AI 命令所需最小权限

**修改（Rust）**

- `src-tauri/src/menu.rs` — `read_recent_menu_limit` 改读 `~/.md-writer/settings.json`（迁移窗口内兼容旧位置）

**文档同步**（标准 §7，含边界变化）

- `docs/ARCHITECTURE.md` — §4 Settings（“设置持久化走 plugin-store” 必须改写为 config.rs 命令）、AI 领域、数据目录、流式契约
- `docs/ENGINEERING_STANDARDS.md`（事件/错误变体扩充、配置域例外说明）
- `docs/ROADMAP.md`（新增 AI 阶段）、`README.md`

## 十三、分阶段实施步骤（21 步，v2.1）

### P0：基础设施与最小闭环

1. **配置目录迁移与主设置域重建（C2）**：`~/.md-writer/` 初始化；`commands/config.rs`（`read_app_settings` / `write_app_settings` + 一次性迁移，旧文件 `.bak`）；`menu.rs` 改读新路径（兼容旧位置）；前端 `config.ts` 替换 `store.ts`、`settings.ts` 切换读写来源、`window-store.spec.ts` → `config.spec.ts`；capability 移除 store 权限（plugin-store 依赖暂留，全链路验证后再移除）。**DoD**：迁移测试（旧文件存在→新目录写入、旧文件 .bak、focusMode 迁移、菜单上限读取）+ service 契约测试。先做本步的原因：后续所有 AI 数据（ai-config/usage/model-cache/sessions）都落在这个目录与单一 writer 上，先立好存储域，AI 骨架直接挂上去。
2. **Rust AI 领域骨架**：`commands/ai.rs` 定义 `ai_chat`（Channel 流式签名）+ `ai_cancel_chat` + `ai_check_config` + `ai_list_models` 接口与 DTO（`models.rs`）；`error.rs` 增超时/取消变体；`state.rs` 请求表 + 接入步骤 1 的单一 writer；`lib.rs` 注册。`ai_chat` 先返回 mock 流验证通道。**DoD**：DTO/错误测试（标准 §8 第 1 类）。
3. **前端 AI service 层**：`services/tauri/ai.ts`（invoke + Channel 消费 + 错误映射）、`command-names.ts`、`AiStreamEvent` 类型。**DoD**：service 契约测试——结构化错误映射 + 流事件消费（标准 §8）。
4. **AI Provider 存储与预设**：`ai-config.json` 读写（`global` 段 + `providers`，经单一 writer）；Ollama 预设（baseUrl 预填可改）、name 缺省可改、高级参数。**DoD**：读写与分支测试。
5. **ai_list_models 实现**：Ollama `/api/tags` + OpenAI-compatible `/v1/models` 解析、超时、失败保留旧缓存、写 `model-cache.json`。**DoD**：两种响应解析 + 错误映射测试。
6. **Provider 配置 UI 最小版**：`AiSettingsPanel.vue` 基础分区——预设选择、baseUrl 编辑/重置、「获取模型列表 → 展示 → 选缺省模型」、手动输入模型 ID。**DoD**：组件测试。
7. **会话状态与持久化**：`stores/ai.ts` + `useAiSession`；`sessions/<id>.json` 读写（Rust）；`historyRounds=10`、`sessionRetentionDays=30`；启动恢复最近会话。**DoD**：持久化测试——写入/加载/跨重启恢复/超轮丢弃。
8. **AI Dock 最小版 + 首个功能**：`AiDock.vue` + `useAiDock`（默认收起、不可拖拽、Provider/Model 下拉）；选区改写（支持迭代、采纳走 transaction → `markUserEdit()`、Esc 回退、停止按钮调 `ai_cancel_chat`）。**DoD**：交互测试 + round-trip（AI 插入不破坏语法）。
9. **Token 记录**：Rust 在 `ai_chat` 结束（含失败/取消）写 `ai-usage.json`（单一 writer 追加）；本地字符近似估算 + `estimated` 标记。**DoD**：聚合与失败记录测试。

### P1：远程模型与配置完善

10. **远程预设 + 钥匙串**：其余 7 个预设；`keyring` crate 三平台存取；`apiKeyRef` 引用，密钥不落 `~/.md-writer/`。**DoD**：密钥路径测试（配置目录无明文）。
11. **运行时模型发现**：stale-while-revalidate——切 Provider 即显缓存、后台刷新、失败轻提示。**DoD**：缓存优先与后台刷新测试。
12. **设置四分区完整版**：B 默认参数 / C Token 统计 / D 数据管理分区 UI。**DoD**：组件与持久化用例。
13. **功能命令（对话型 4 个）**：summarize / translate / outline / continue，全部建会话；registry + dispatcher + 快捷键归属，命令拆 13a/13b 两批验收。**DoD**：registry 契约测试（唯一性、快捷键、菜单归属）。
14. **迭代 UI 完善**：继续修改内联输入、版本 Diff 对比、历史折叠。**DoD**：多轮迭代上下文传递测试。
15. **上下文窗口管理**：最近 N 轮 + 压缩策略。**DoD**：压缩与 token 累加测试。
16. **Token 报表**：日/月视图、分组明细、CSV 导出（plugin-dialog + Rust 落盘）。**DoD**：聚合准确性测试。
17. **状态栏全局徽标**：`useAiUsage` + App.vue 插槽。**DoD**：徽标数据源测试。

### P2：补全、智能体与数据管理

18. **代码补全（ghost text）**：TipTap 插件级 inline suggestion，Tab 接受 / Esc 放弃；代码块入口 + 快捷键。**DoD**：交互测试 + round-trip（`language` 属性保持）。
19. **智能体工具白名单**：只读工具授权机制 + `AiStep` 过程时间线展开。**DoD**：工具白名单与步骤 payload 测试。
20. **工作区整理与批量确认流**：逐文件 Diff、Accept/Reject、不静默应用。**DoD**：批量分支测试。
21. **数据管理完整版**：会话空间统计、按 30/90 天/自定义清理（预览 + 二次确认，仅 `sessions/`）、CSV 导出校验；确认无回归后移除 `tauri-plugin-store` 依赖（决策 17 收尾）。**DoD**：空间统计准确性 + 清理边界测试。

**收尾**：全量文档同步（ARCHITECTURE / ENGINEERING_STANDARDS / ROADMAP / README）+ 全量回归（round-trip + registry + settings/config + AI 全套）。

## 十四、测试与验收

（在 v1.6 基础上按标准 §8 明确类型归属）

- `registry.spec.ts`：命令唯一性、快捷键、菜单归属（标准 §4 强制）。
- `config.spec.ts`（新，接替 `window-store.spec.ts`）：迁移用例——旧文件存在 → 新目录写入、旧文件改名 .bak、focusMode 一并迁移、旧文件缺失时直接新建、菜单上限读取新路径（含迁移窗口兼容读）、结构化错误映射。
- `settings.spec.ts`：configVersion 迁移链（本次不抬版本）、预设自动填充、baseUrl 重置、模型列表拉取与 `defaultModelId` 持久化、拉取失败手动输入、两级保留、密钥不落盘。
- `ai.spec.ts` / `ai_usage.spec.ts`（service 契约层）：结构化错误映射、超时、取消、流事件消费、`ai_list_models` 两种响应解析、缓存优先与后台刷新、按日/月/会话/模型聚合、失败记录。
- Rust DTO/错误测试（标准 §8 第 1 类）：`AiStreamEvent` payload、AppError 变体、单一 writer 串行化。
- `useAiSession.spec.ts` / `useAiDock` 相关：多轮迭代上下文传递、压缩、token 累加、本地估算标记、过期请求丢弃、新建会话默认缺省模型、运行时切换仅影响当前会话。
- 持久化测试：会话写入/加载、跨重启恢复、超 10 轮丢弃、保留 30 天。
- 数据管理测试：空间统计准确、按期清理正确、二次确认、`ai-usage.json` 不被清理。
- 交互测试：配置期选缺省模型；切 Provider 即显缓存后台刷新；自定义网关可用；采纳结果文档一致；Esc 后文档不变；多窗口并发下 usage 记录无丢失。
- Markdown round-trip：AI 输出插入不破坏语法，代码块 `language` 属性保持。
- 手工验收：本地 Ollama 可用并显示模型列表；远程默认关闭；Dock 默认收起不可拖拽；接受后正常保存；流式停止立即生效；迁移后旧目录设置不再被读取、菜单历史条数正常。

## 十五、状态与执行方式

方案 v2.1 定稿：所有配置统一 `~/.md-writer/`、主设置与 AI 配置分文件（用户已确认，2026-11-29）。

执行方式：逐步确认制——一次只执行一步；每步完成展示结果与 DoD 核对依据，停下等待明确确认；未确认不推进、不批量执行。

**步骤顺序**：阶段零（✅）→ P0 步骤 1–9 → P1 步骤 10–17 → P2 步骤 18–21 → 收尾。

**当前进度**：阶段零与分支推送已完成；AI 主体尚未开工。等待用户确认后从 P0 步骤 1 开始。
