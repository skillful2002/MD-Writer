# MD Writer — 分支准备 + AI 能力完整实施方案

> 版本：v1.6 + 分支准备 · 日期：2026-11-29
> 范围：markdown-ed（MD Writer）项目
> 文档性质：实施方案与逐步骤执行计划（逐步确认制）

## 执行状态速览

| 项 | 状态 |
| --- | --- |
| 方案定稿 | ✅ v1.6（含阶段零、配置期拉取模型列表并选缺省模型） |
| 阶段零：建 `release/v1.2.0` 存档分支并切回 main | ✅ 已完成（2026-11-24） |
| 存档分支推送 Gitee / GitHub | ✅ 已完成（2026-11-25），两端均指向 `e8a7f31bbbd…` |
| P0 / P1 / P2 AI 主体实施 | ⏭️ 未开工，等待用户逐步确认 |
| 下一步 | P0 步骤 1 — Rust AI 命令骨架 `ai_chat` / `ai_check_config` / `ai_list_models`，统一 AppError |

执行方式：**一次只执行一步，每步完成后停下展示结果，等待用户明确确认后再进行下一步。**

---

## 阶段零：分支准备

**背景**：不为 AI 单独建分支，AI 功能直接在 `main` 上开发；为当前版本 v1.2.0 建一个存档分支。

**仓库现状（核对时，2026-11-24）**

- 当前分支 `main`，工作区干净（无未提交改动）
- 远程 `github/main`、`gitee/main`，均同步至 v1.2.0
- HEAD = `e8a7f31`，tag = `v1.2.0`

**git 操作**

```bash
cd /Users/liuzhengguo/work/VibeCoding/markdown-ed
git checkout -b release/v1.2.0 main     # 从 v1.2.0 位置建存档分支
git checkout main                        # 切回 main，AI 在 main 上开发
git push gitee release/v1.2.0            # 推送 Gitee（用户追加指令）
git push github release/v1.2.0           # 推送 GitHub（用户追加指令）
```

**核对结果**

- 当前分支 `main`，`release/v1.2.0` 存在且指向 `e8a7f31`，main 同指向 `e8a7f31`
- `git ls-remote --heads` 确认两端远程分支均指向 `e8a7f31bbbdcdeacc3907211b59c23bb2a67a87a`
- 存档分支保留 v1.2.0 代码基线；AI 实施的所有改动只进 `main`

---

## 一、目标与现状

`markdown-ed` 是 local-first 编辑器（`README.md:35`：nothing is uploaded to the cloud）。当前无 AI SDK（`package.json`），但 `src-tauri/Cargo.toml:30` 已有 `reqwest` 可作网络层。

**目标**：保持本地优先，加入可配置的多模型能力、右下角 AI 对话面板（AI Dock）、可迭代且持久化的会话、Token 统计与按日/月报表，以及本地数据管理。

## 二、已定稿决策（不可自行变更）

1. 所有配置与数据统一放在用户目录 `~/.md-writer/`。
2. 默认关闭、显式开启、本地优先、结果可确认、不自动落盘。
3. 会话持久化到本地，跨重启恢复；缺省保留 30 天，可修改。
4. 单个会话内历史轮次缺省保留 10 次，可修改。
5. 本地模型支持 token 估算；只统计 token 用量，不计算价格。
6. API Key 通过系统钥匙串在 macOS/Windows/Linux 三平台保存。
7. AI Dock 默认收起，暂不支持拖拽。
8. 模型列表缓存采用「切换时显示旧缓存、后台更新」策略（stale-while-revalidate）；配置期拉取的那次列表即写入 `model-cache.json` 作为缓存初值。
9. `ai-usage.json` 统计数据长期保存；CSV 只导出 token 使用情况。
10. 不需要语音与附件输入；Claude 原生协议适配器不纳入。
11. Provider 配置期主动拉取一次模型列表并展示，用户可选择一个作为缺省模型（存入 `defaultModelId`）；配置期不逐条维护模型参数，缺省模型仅作为新建会话默认值，运行时可在 Dock 临时切换到同 Provider 的其它模型。
12. 内置常见 Provider 预设，预设的 baseUrl/name/参数均为默认值、均可修改；`custom` 的 baseUrl 必填。
13. 单轮触发、多轮可迭代：任何功能发起后建立会话，可基于上一轮结果反复修改，满意后再接受。
14. 分支策略：AI 在 main 开发；v1.2.0 存档案分支 `release/v1.2.0`。

## 三、总体架构原则

**大模型负责文本理解与生成；智能体负责多步骤编排；确定性能力留在 Rust/TipTap。**

- 配置与使用分离：配置期设 Provider（含可改 baseUrl）、拉取模型列表并选缺省模型；运行时用缺省模型建会话、可临时切换。
- 多步骤任务用智能体；文件保存、冲突检测、命令注册、Markdown 解析/序列化不交给 AI。
- 最小上下文：首轮只发选区/代码块/当前文件；迭代轮只发「上一轮结果 + 修改指令」。
- AI 输出作为建议，确认后走编辑器 transaction 插入，正常进入脏状态与保存流程。

```mermaid
flowchart LR
    UI[编辑区入口 / AI Dock] --> Svc[src/services/tauri/ai.ts]
    Svc --> Config[aiConfig.ts: Provider + 预设 + baseUrl + 缺省模型 + 高级参数]
    Svc --> Discover[ai_list_models: 配置期拉取 + 缓存优先 + 后台更新]
    Svc --> Session[ai.ts: 会话 + 迭代上下文 + 持久化]
    Svc --> Rust[commands/ai.rs + ai_usage.rs]
    Rust --> Store[~/.md-writer/ 配置/统计/会话]
    Rust --> Keyring[macOS/Windows/Linux 系统钥匙串]
    Rust --> Endpoint[可配置 baseUrl: 官方/网关/代理/本地]
    Endpoint --> Provider[Ollama / OpenAI-compatible]
    Rust --> Usage[ai-usage.json 长期保存]
    Provider --> Dock[流式回复 + 过程时间线 + Token 徽标]
    Dock --> Editor[PM transaction / setRangeText]
    Editor --> FileStore[fileStore.markUserEdit]
```

分层规则（来自现有工程规范）：

- 前端不直接 `invoke`；新增能力包一层 `src/services/tauri/ai.ts`，命令名进 `command-names.ts`（`docs/ENGINEERING_STANDARDS.md:11-14`）。
- Rust 命令返回 DTO + `AppError`，不允许 `Result<T, String>`；网络错误用 `AppError::Network`（`src-tauri/src/error.rs:29-37`）。
- 新命令必须进 `src/commands/registry.ts`，菜单/快捷键/命令面板共享同一来源（`registry.ts:47`、`docs/ARCHITECTURE.md:19`）。
- AI 结果接受走编辑器 transaction（`src/components/Editor/MarkdownEditor.vue:377-404` 已暴露 getContent/getDoc/getEditorView/getSelectionMarkdown）。

## 四、数据目录结构

```
~/.md-writer/
├── settings.json          # 原有设置（迁移）+ AI 全局设置
├── ai-providers.json      # Provider 配置（presetId/name/baseUrl/apiKeyRef/defaultModelId/advanced）
├── ai-usage.json          # Token 使用记录（长期保存，只记 token）
├── model-cache.json       # 模型列表缓存（配置期写入初值 + 缓存优先 + 后台更新）
└── sessions/              # 持久化会话（缺省保留 30 天）
    └── <session-id>.json
```

- `src/services/tauri/store.ts:3` 当前指向 `settings.json`，需改为 `~/.md-writer/settings.json` 并做旧配置迁移。
- API Key 不写入该目录，只存钥匙串引用键名。
- 会话文件按 `updatedAt` 判断保留期，超过 `sessionRetentionDays` 可在设置中按日期清理。
- 模型列表只有一份存储：`model-cache.json`；Provider 配置里只存 `defaultModelId`。

## 五、功能场景矩阵

| 场景 | 模型/智能体 | 能完成的事情 | 边界 |
| --- | --- | --- | --- |
| 选区改写 | 单轮大模型 | 润色、缩写、扩写、改语气、纠错、转正式/口语 | 只处理选区，替换需确认 |
| 全文理解 | 单轮大模型 | 摘要、标题、大纲、标签、待办提取 | 用户主动触发 |
| 翻译 | 单轮大模型 | 中英互译、保持 Markdown 结构、术语统一 | 不破坏结构 |
| 技术文档辅助 | 单轮大模型 | 解释代码、补注释、生成 Mermaid、转表格 | 需预览 |
| 写作陪伴 | 单轮/多轮 | 续写、列大纲、会议纪要模板、连续追问 | 不自动插入 |
| 代码补全 | 单轮大模型 | 代码块/源码文件内按上下文补全 | 手动优先，Tab 接受 / Esc 放弃 |
| 工作区整理 | 智能体 | 找重复、断链、缺失图片、术语不一致 | 只读工具优先 |
| 批量编辑 | 智能体 | 统一标题层级、术语、链接格式，逐文件建议 | 逐个接受，不静默改 |
| 本地隐私 | Ollama | 敏感内容不出本机、离线写作 | 能力取决于本地模型 |

## 六、可迭代会话机制

- 每次功能触发创建 `AiSession`，固定保存初始 `sourceContext`；后续轮次基于「初始上下文 + 上一轮结果 + 新指令」生成新版本。
- 会话记录 `providerId` / `modelId`：新建会话时 `modelId` 取 `defaultModelId`，Dock 临时切换则记录实际值，仅对该会话生效。
- 持久化到 `~/.md-writer/sessions/<id>.json`，应用启动加载最近会话，跨重启恢复。
- 两级保留：单会话内历史轮次 `historyRounds`（缺省 10，可改）；会话文件整体 `sessionRetentionDays`（缺省 30，可改）。
- 每轮结果可独立「采纳此版」插入文档；接受后仍可继续迭代，除非关闭会话。
- `Esc` 放弃当前轮，会话回到上一版本，文档不变。

## 七、AiProvider 配置管理

### 7.1 内置预设（baseUrl 均为默认值、可改）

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

### 7.2 模型发现（配置期拉取 + 缺省模型 + 运行时缓存更新）

**配置期**：选预设 → 自动填 name/baseUrl/协议/推荐参数（均可改）→ 填 API Key（远程）→ 点「获取模型列表」按 `baseUrl` 调 `ai_list_models`（Ollama `GET /api/tags`，OpenAI-compatible `GET /v1/models`）→ 展示模型列表并写 `model-cache.json` 作为缓存初值 → 用户选一个存为 `defaultModelId`（可重拉/改选）→ 失败给结构化错误、保留旧缓存，未成功拉取过则提示手动输入模型 ID（custom 网关场景）。

**运行时**：切换 Provider 时立即显示 `model-cache.json` 已缓存列表，后台异步拉取并更新缓存（stale-while-revalidate），完成后无感替换；新建会话默认用该 Provider 的 `defaultModelId`，AI Dock 顶部下拉显示缓存列表，用户可临时切换（仅对该会话生效）；后台刷新失败保留旧缓存并显示轻量提示，不阻塞使用。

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
  contextWindow?: number;      // 上下文裁剪提示
  headers?: Record<string, string>;
};

type AiProviderConfig = {
  id: string;
  presetId: AiProviderPresetId;
  name: string;                // 缺省 = 预设显示名，可改
  baseUrl: string;             // 缺省 = 预设默认地址，可改；custom 必填
  apiKeyRef?: string;          // 钥匙串引用，Ollama 不需要
  enabled: boolean;
  defaultModelId?: string;     // 配置期拉取列表后选定的缺省模型
  advanced: AiAdvancedParams;
  // 不在此处保存模型列表；列表统一存 model-cache.json
};
```

## 八、UI/UX 设计

### 8.1 设置面板 AI 配置块（四分区）

- **A Provider 配置**：卡片列表（自定义名 + 预设名 + 类型 + 启用 + 缺省模型 + 已缓存模型数）；选预设自动填充；baseUrl 可见可编辑（附「重置为默认」）；展开填 API Key、高级参数折叠面板；「获取模型列表」→ 展示列表、点选缺省（含「设为缺省」标记）、支持重拉与手动输入模型 ID；展示拉取时间并提示后台自动更新。
- **B 默认参数**：自动触发开关；历史轮次保留数（缺省 10）；会话保留天数（缺省 30）；token 预算阈值。
- **C Token 统计**：日视图柱状图/热力图、月视图汇总、按 Provider/Model/功能/会话分组明细表；CSV 导出（仅 token 字段）。
- **D 数据管理**：会话占用空间统计（文件数、总大小、时间分布）；按日期清理会话（30 天前 / 90 天前 / 自定义），清理前预览文件数与空间并二次确认；`ai-usage.json` 不清理。

### 8.2 AI Dock（右下角统一面板）

- 固定在右下角，默认收起为胶囊 `✨ AI` + token 徽标；展开宽 360–420px，高 ≤70vh；不支持拖拽。
- 顶部：Provider + Model 运行时下拉（默认选中该 Provider 的缺省模型，可临时切换）、功能标签、轮次、本地/远程标识、token 徽标、折叠。
- 上下文区：chip 展示选区/代码块/文档/工作区，可移除，显示预估 token。
- 消息区：流式回复 + 调用过程时间线（准备上下文 → 发送请求 → 流式生成 → 后处理 → 等待确认）+ 单条 token 行。
- 每轮结果底部：`采纳此版` · `继续修改`（内联输入框）· `对比上一版` · `放弃`。
- 历史轮次默认折叠；任意两轮可 Diff 对比。
- 输入区：`/总结` `/翻译` `/润色` 等快捷命令、发送、停止。底部：会话累计 token 条。

### 8.3 各功能入口与结果

| 功能 | 入口 | 结果呈现 |
| --- | --- | --- |
| 选区改写 | 气泡菜单、`/润色` | 候选卡片 + Diff，采纳/插入/放弃 |
| 全文理解 | 命令面板、Dock | 摘要卡片、大纲树、标签列表 |
| 翻译 | 选区气泡、Dock | 双栏对照，替换或插入 |
| 技术文档 | 代码块选中 | 代码说明、Mermaid 预览、表格 |
| 写作陪伴 | Dock 对话 | 流式回复，可追问，不自动插入 |
| 代码补全 | 代码块按钮、快捷键 | inline ghost text + 候选列表 |
| 整理/批量 | Dock 智能体模式 | 问题清单、逐文件 Diff 逐个确认 |

## 九、Token 统计（只记用量，不算价格）

- 每次调用写 `AiUsageRecord`（timestamp/date/feature/sessionId/round/providerId/modelId/promptTokens/completionTokens/totalTokens/estimated/latencyMs/success）到 `~/.md-writer/ai-usage.json`，失败也记，长期保存。
- 本地估算：模型返回 usage 时用精确值；本地 Ollama 未返回时用本地 tokenizer 或字符近似估算，标记 `estimated: true`，界面显示 `~`。
- 显示三层：单条消息 `第 N 轮 · 本轮 ↑120 ↓90 · 会话累计 2.1k`；Dock 底部会话累计；状态栏全局徽标 `AI 2.1k tokens`。
- 报表：日/月视图、按 Provider/Model/功能/会话分组明细，不显示费用。
- CSV 导出：只导出 token 字段（日期、功能、Provider、Model、输入/输出/总 token、是否估算、耗时、成功与否）。

## 十、安全与隐私

默认关闭；本地优先；密钥通过 `keyring` crate 存 macOS Keychain / Windows Credential Manager / Linux Secret Service，配置目录只存引用键名；baseUrl 可改但远程发送前展示实际目标域名；工具白名单（只读优先）；写操作二次确认；统计纯本地不上传；会话清理二次确认且仅作用于 `sessions/`；配置期拉取模型列表为只读请求，不发送文档内容。

## 十一、核心数据模型

```ts
type AiConfig = {
  providers: AiProviderConfig[];
  activeProviderId: string;
  autoTrigger: boolean;
  historyRounds: number;          // 缺省 10
  sessionRetentionDays: number;   // 缺省 30
  tokenBudget: { perRequest: number; dailyWarning: number; monthlyWarning: number };
};

type AiSession = {
  id: string; feature: string; title: string;
  providerId: string; modelId: string;   // 新建取 defaultModelId，可临时切换
  sourceContext: AiContext[]; messages: AiMessage[];
  status: 'active' | 'accepted' | 'discarded';
  totalUsage: AiUsage;
  createdAt: number; updatedAt: number; persistedAt?: number;
};

type AiMessage = {
  id: string; role: 'user' | 'assistant'; content: string;
  parentId?: string; status: 'streaming' | 'done' | 'cancelled' | 'error';
  usage?: AiUsage; steps?: AiStep[]; accepted?: boolean;
};

type AiState = {
  sessions: AiSession[]; activeSessionId: string | null;
  streaming: boolean; requestId: string | null;
};

type AiUsage = {
  promptTokens?: number; completionTokens?: number;
  totalTokens?: number; estimated?: boolean;
};
```

## 十二、关键文件清单（实施时参照）

**新增（Rust）**

- `src-tauri/src/commands/ai.rs` — ai_chat / ai_check_config / ai_list_models（配置期与运行时共用，返回模型 ID + 显示名）
- `src-tauri/src/commands/ai_usage.rs` — 统计读写 / 会话清理 / 空间统计
- `src-tauri/src/lib.rs` 的 `generate_handler!`（约 335 行）注册新命令
- `src-tauri/src/models.rs`（或 models/ai.rs）— DTO（含模型列表项）；`src-tauri/src/error.rs` — AppError

**新增（前端）**

- `src/services/tauri/ai.ts`；`src/services/tauri/command-names.ts` 增加命令名（含 ai_list_models）
- `src/stores/aiConfig.ts`（含 defaultModelId 存取）、`src/stores/ai.ts`、`src/stores/aiUsage.ts`
- `src/components/AI/`：AiDock.vue、AiMessage.vue、AiUsageBadge.vue、AiContextChip.vue、AiDiffPreview.vue、AiUsageChart.vue、AiUsageTable.vue
- `src/components/Settings/AiSettingsPanel.vue` — Provider 卡片内含「获取模型列表 → 展示列表 → 选缺省模型」

**修改（前端 / 配置）**

- `src/services/tauri/store.ts:3` — 设置路径改 `~/.md-writer/settings.json`
- `src/stores/settings.ts:12-71` — configVersion 升级、全局开关/UI 偏好
- `src/components/Settings/SettingsSidebarNav.vue:2`、`SettingsModal.vue:40-61` — 增加 AI 分页
- `src/commands/registry.ts`（约 5-15、47 行）— ai.* 命令
- `src/composables/useCommandDispatcher.ts:15-42,89-179` — 命令回调
- `src/components/Editor/MarkdownEditor.vue:377-404` — 暴露上下文/插入方法
- `src/components/Editor/views/BubbleMenu.vue`、`SlashMenu.vue`、`tiptap/extensions/slash-commands.ts`、`tiptap/extensions/code-block.ts`、`SourceEditorView.vue` — 入口
- `src/App.vue:275-302,426-447` — 组合编排与状态栏徽标

**文档同步**

- `docs/ARCHITECTURE.md`、`docs/ENGINEERING_STANDARDS.md`、`docs/ROADMAP.md`、`README.md`（按 `ENGINEERING_STANDARDS.md:71-77`）

## 十三、分阶段实施步骤（19 步）

**阶段零**：✅ 已完成 — 建 `release/v1.2.0` 存档分支、切回 main，并推送 Gitee + GitHub。

### P0：基础设施与最小闭环

1. Rust AI 命令骨架 `ai_chat`/`ai_check_config`/`ai_list_models`，统一 AppError。
2. 数据目录 `~/.md-writer/` + 旧配置迁移；Ollama 预设（baseUrl 预填可改）、name 缺省可改、高级参数面板；配置期「获取模型列表 → 展示 → 选缺省模型」。
3. 前端 service 封装 `ai.ts`、`command-names.ts`（无散落 invoke）。
4. 会话状态管理与持久化；新建会话默认用 `defaultModelId`；`historyRounds`=10、`sessionRetentionDays`=30。
5. AI Dock 最小可用（默认收起、不可拖拽、Provider/Model 下拉默认选中缺省模型）。
6. 首个功能：选区改写（支持迭代）。
7. Token 记录到长期 `ai-usage.json`（本地模型估算）。

### P1：功能扩展与配置完善

8. 远程预设 + 三平台钥匙串（keyring crate），baseUrl 预填可改；远程 Provider 配置期拉取模型列表并选缺省模型。
9. 运行时模型发现：缓存优先 + 后台更新（复用配置期写入的 `model-cache.json`）。
10. 设置 AI 配置块（四分区）、configVersion 升级迁移。
11. 扩展功能命令（都创建会话）：summarize / translate / outline / continue / completeCode。
12. 迭代 UI：继续修改、采纳、版本对比、历史折叠。
13. 上下文窗口管理：最近 N 轮 + 压缩。
14. 按日/月 Token 报表（按 Provider/Model/功能/会话分组）。
15. 状态栏全局徽标。

### P2：智能体与数据管理

16. 智能体工具白名单（只用授权只读工具）。
17. 调用过程时间线（工具调用可展开看摘要）。
18. 工作区整理与批量确认流（逐文件 Accept/Reject，不静默应用）。
19. 数据管理：会话空间统计 + 按日期清理 + CSV 仅导出 token。

## 十四、测试与验收

- `registry.spec.ts`：命令唯一性、快捷键、菜单归属。
- `settings.spec.ts`：configVersion 迁移、预设自动填充、baseUrl 可编辑与重置、配置期拉取模型列表并展示、`defaultModelId` 选定与持久化、拉取失败处理与手动输入模型 ID、两级保留策略、密钥不落配置目录。
- `ai.spec.ts`/`ai_usage.spec.ts`：错误映射、超时、取消、ai_list_models 解析（Ollama/OpenAI-compatible 两种响应）、模型发现缓存优先与后台刷新、按日/月/会话/模型聚合、失败记录。
- `useAi.spec.ts`：多轮迭代上下文传递、压缩、token 累加、本地估算标记、过期请求丢弃、新建会话默认采用缺省模型、运行时切换仅影响当前会话。
- 持久化测试：会话写入/加载、跨重启恢复、超 10 轮丢弃、保留 30 天。
- 数据管理测试：空间统计准确、按 30/90 天/自定义清理正确、二次确认、`ai-usage.json` 不被清理。
- 交互测试：配置期展示模型列表并可选缺省；切换 Provider 即时显示旧缓存并后台刷新；自定义网关可用；采纳结果文档一致；Esc 后文档不变。
- Markdown round-trip：AI 输出插入不破坏语法，代码块 `language` 属性保持。
- 手工：本地 Ollama 可用并显示模型列表；远程默认关闭；Dock 默认收起不可拖拽；接受后正常保存。

## 十五、状态与执行方式

方案已定稿（v1.6 + 阶段零）。用户已下达「逐步骤执行」指令。

**执行方式：逐步确认制**

- 一次只执行一步；每步完成后展示结果并停下，等待用户明确确认后再进行下一步。
- 用户未确认前，绝不推进到下一步，也不批量执行。
- 每一步执行前先说明本步要做的事，执行后给出结果小结与核对依据。

**步骤顺序**：阶段零（✅ 完成）→ P0 步骤 1–7 → P1 步骤 8–15 → P2 步骤 16–19。

**当前进度**：阶段零与分支推送已完成；AI 主体尚未开工。等待用户确认后从 P0 步骤 1 开始。
