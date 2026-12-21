import { Channel } from '@tauri-apps/api/core';
import { TAURI_COMMANDS } from './command-names';
import { invokeCommand, type TauriAppError } from './client';

/**
 * AI 领域 service：唯一的 AI invoke / Channel 消费点。
 * 结构化错误统一由 client.ts 的 invokeCommand 映射（TauriAppError）。
 * 流式事件契约与 Rust `models.rs` 的 `AiStreamEvent` 一一对应（camelCase）。
 */

/** 单次 AI 调用的 token 用量（`estimated` 表示本地估算，界面显示 `~`）。 */
export interface AiUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimated?: boolean;
}

export interface AiChatMessage {
  role: string;
  content: string;
}

export interface AiChatRequest {
  requestId: string;
  providerId: string;
  modelId: string;
  feature: string;
  messages: AiChatMessage[];
}

/** 流式事件：与 Rust `AiStreamEvent` 一一对应。 */
export type AiStreamEvent =
  | { type: 'delta'; requestId: string; contentDelta: string }
  | { type: 'reasoning'; requestId: string; reasoningDelta: string }
  | { type: 'usage'; requestId: string; usage: AiUsage }
  | { type: 'step'; requestId: string; stepId: string; title: string }
  | { type: 'done'; requestId: string }
  | { type: 'error'; requestId: string; error: AiErrorPayload };

export interface AiErrorPayload {
  code: string;
  message: string;
}

export type AiChatStatus = 'completed' | 'cancelled' | 'error';

export interface AiChatResult {
  requestId: string;
  status: AiChatStatus;
  usage?: AiUsage;
}

export interface AiConfigCheckResult {
  ok: boolean;
  message?: string;
}

export interface AiModelInfo {
  id: string;
  displayName: string;
}

/** Provider 协议类型。 */
export type AiProviderProtocol = 'ollama' | 'openAiCompatible';

/** 内置 Provider 预设（与 Rust AiProviderPreset 对应）。 */
export interface AiProviderPreset {
  presetId: string;
  displayName: string;
  protocol: AiProviderProtocol;
  /** 空字符串表示无默认地址（custom，必须手填）。 */
  defaultBaseUrl: string;
  requiresApiKey: boolean;
}

/** HTTP 附加头（有序键值对）。 */
export interface AiHeaderEntry {
  name: string;
  value: string;
}

/** Provider 高级参数（均可缺省）。 */
export interface AiAdvancedParams {
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  timeoutMs?: number;
  contextWindow?: number;
  headers?: AiHeaderEntry[];
}

/** 单个 Provider 配置（与 Rust AiProviderConfig 对应）。 */
export interface AiProviderConfig {
  id: string;
  presetId: string;
  name: string;
  baseUrl: string;
  /** API Key（按用户决策直接保存；字段名沿用 apiKeyRef 保持兼容）。 */
  apiKeyRef?: string;
  enabled: boolean;
  defaultModelId?: string;
  advanced: AiAdvancedParams;
}

/** 自动补全范围：代码块 / Markdown 正文 / 两者。 */
export type AiCompletionScope = 'code' | 'markdown' | 'both';
/** 自动补全触发方式：手动 / 停顿后自动 / 关闭。 */
export type AiCompletionTrigger = 'manual' | 'auto' | 'off';

/** AI 自动补全配置（ai-config.json 的 global.completion 段）。 */
export interface AiCompletionConfig {
  /** 自动补全总开关（独立于 AI 总开关）。 */
  enabled: boolean;
  scope: AiCompletionScope;
  trigger: AiCompletionTrigger;
  debounceMs: number;
  contextChars: number;
  timeoutMs: number;
}

/** AI 全局参数（ai-config.json 的 global 段）。 */
export interface AiGlobalConfig {
  /** AI 功能总开关（关闭后所有 AI 入口禁用）。 */
  enabled: boolean;
  /** 用户显式选定的默认 Provider id（缺省则取第一个可用 Provider）。 */
  defaultProviderId?: string;
  autoTrigger: boolean;
  historyRounds: number;
  sessionRetentionDays: number;
  perRequestTokenBudget: number;
  dailyWarningTokenBudget: number;
  monthlyWarningTokenBudget: number;
  completion: AiCompletionConfig;
}

/** ~/.md-writer/ai-config.json 顶层结构（与 Rust AiConfigFile 对应）。 */
export interface AiConfigFile {
  configVersion: number;
  global: AiGlobalConfig;
  providers: AiProviderConfig[];
}

export interface AiChatStreamHandlers {
  onEvent: (event: AiStreamEvent) => void;
}

/**
 * 发起流式 AI 对话。
 * - 事件经 `Channel` 逐条回调 `onEvent`
 * - 命令级失败（流未建立）reject `TauriAppError`
 * - 流内失败经 `error` 事件回调（对齐 requestId）
 * - 结束态以 Promise 返回值的 `status` 区分：completed / cancelled / error
 */
export async function aiChat(
  request: AiChatRequest,
  handlers: AiChatStreamHandlers,
): Promise<AiChatResult> {
  const channel = new Channel<AiStreamEvent>();
  channel.onmessage = handlers.onEvent;
  return invokeCommand<AiChatResult>(TAURI_COMMANDS.aiChat, {
    request,
    onEvent: channel,
  });
}

/** 代码补全（非流式，一次返回补全文本；供 ghost text 使用）。 */
export async function aiComplete(request: AiChatRequest): Promise<string> {
  return invokeCommand<string>(TAURI_COMMANDS.aiComplete, { request });
}

/** 工具执行结果（Rust AiToolResult 对应）。 */
export interface AiToolResult {
  tool: string;
  ok: boolean;
  payload?: unknown;
  error?: string;
}

/** 工具调用请求（白名单只读工具）。 */
export interface AiToolInvocation {
  tool: string;
  args: Record<string, unknown>;
}

/** 执行白名单内的只读工具（非白名单工具直接拒绝）。 */
export async function aiRunTool(invocation: AiToolInvocation): Promise<AiToolResult> {
  return invokeCommand<AiToolResult>(TAURI_COMMANDS.aiRunTool, { invocation });
}

/** 会话空间统计（Rust AiSessionsStats 对应）。 */
export interface AiSessionsStats {
  fileCount: number;
  totalBytes: number;
  oldestUpdatedAtMs: number;
  olderThan30d: number;
  olderThan90d: number;
}

/** 会话空间统计（文件数、总大小、时间分布）。 */
export async function aiGetSessionsStats(): Promise<AiSessionsStats> {
  return invokeCommand<AiSessionsStats>(TAURI_COMMANDS.aiGetSessionsStats);
}

/** 按保留天数清理会话（仅 updatedAt 早于天数的会话；返回删除数）。 */
export async function aiCleanupSessions(olderThanDays: number): Promise<number> {
  return invokeCommand<number>(TAURI_COMMANDS.aiCleanupSessions, { olderThanDays });
}

/** 取消进行中的流式请求（幂等：不存在的 requestId 返回 false）。 */
export async function aiCancelChat(requestId: string): Promise<boolean> {
  return invokeCommand<boolean>(TAURI_COMMANDS.aiCancelChat, { requestId });
}

/** 配置自检（目录可达性；后续步骤加入 Provider 配置校验）。 */
export async function aiCheckConfig(): Promise<AiConfigCheckResult> {
  return invokeCommand<AiConfigCheckResult>(TAURI_COMMANDS.aiCheckConfig);
}

/** 模型发现（远程 Provider 需传 API Key，否则远端返回 401）。
 *  `providerId` 是 Provider 实例 id（配置里的 providers[].id），
 *  同时作为 model-cache 的缓存键；`presetId` 决定协议与默认地址。 */
export async function aiListModels(
  providerId: string,
  presetId?: string,
  baseUrl?: string,
  apiKey?: string,
): Promise<AiModelInfo[]> {
  return invokeCommand<AiModelInfo[]>(TAURI_COMMANDS.aiListModels, {
    providerId,
    presetId,
    baseUrl,
    apiKey,
  });
}

/** 读取 AI 配置（文件缺失返回默认值）。 */
export async function readAiConfig(): Promise<AiConfigFile> {
  return invokeCommand<AiConfigFile>(TAURI_COMMANDS.readAiConfig);
}

/** 写入 AI 配置（Rust 端先整体校验再原子写）。 */
export async function writeAiConfig(config: AiConfigFile): Promise<AiConfigFile> {
  return invokeCommand<AiConfigFile>(TAURI_COMMANDS.writeAiConfig, { config });
}

/** 返回内置 Provider 预设列表（单一来源在 Rust）。 */
export async function aiListProviderPresets(): Promise<AiProviderPreset[]> {
  return invokeCommand<AiProviderPreset[]>(TAURI_COMMANDS.aiListProviderPresets);
}

/** 会话内一条消息（与 Rust AiMessageDto 对应）。 */
export interface AiMessageDto {
  id: string;
  role: string;
  content: string;
  /** 模型思考过程（思考型模型返回；普通模型为空）。 */
  reasoning?: string;
  /** 本轮引用的编辑区选区/文档内容（逐轮保存，支持多次引用）。 */
  quotedContent?: string | null;
  status?: 'streaming' | 'done' | 'cancelled' | 'error';
  usage?: AiUsage;
  accepted?: boolean;
}

/** 持久化会话（与 Rust AiSessionDto 对应）。 */
export interface AiSessionDto {
  id: string;
  feature: string;
  title: string;
  /** 创建会话时当前编辑文件所在文件夹；旧会话或新建文档可能为 null。 */
  folderPath?: string | null;
  /** 创建会话时正在编辑的文档完整路径。 */
  documentPath?: string | null;
  providerId: string;
  modelId: string;
  sourceContext: AiChatMessage[];
  messages: AiMessageDto[];
  status: 'active' | 'accepted' | 'discarded';
  totalUsage: AiUsage;
  createdAtMs: number;
  updatedAtMs: number;
  /** 被裁剪轮次的压缩摘要（步骤 15；随会话持久化）。 */
  contextSummary?: string;
}

/** 会话摘要（列表展示，不含消息体）。 */
export interface AiSessionSummary {
  id: string;
  feature: string;
  title: string;
  /** 会话关联的文件夹（按文件夹过滤历史用）。 */
  folderPath?: string | null;
  /** 会话引用的选区/文档内容预览（历史列表折叠展示用）。 */
  selectionPreview?: string | null;
  /** 会话引用的选区/文档完整内容（历史列表展开展示用）。 */
  quotedContent?: string | null;
  /** 会话所在文档完整路径（历史列表展示用）。 */
  documentPath?: string | null;
  status: string;
  updatedAtMs: number;
}

/** 保存会话（新建或整体覆盖）。 */
export async function aiSaveSession(session: AiSessionDto): Promise<AiSessionDto> {
  return invokeCommand<AiSessionDto>(TAURI_COMMANDS.aiSaveSession, { session });
}

/** 加载单个会话。 */
export async function aiLoadSession(sessionId: string): Promise<AiSessionDto> {
  return invokeCommand<AiSessionDto>(TAURI_COMMANDS.aiLoadSession, { sessionId });
}

/** 列出全部会话摘要（按 updatedAt 降序）。 */
export async function aiListSessions(): Promise<AiSessionSummary[]> {
  return invokeCommand<AiSessionSummary[]>(TAURI_COMMANDS.aiListSessions);
}

/** 删除会话文件。 */
export async function aiDeleteSession(sessionId: string): Promise<boolean> {
  return invokeCommand<boolean>(TAURI_COMMANDS.aiDeleteSession, { sessionId });
}

/** 单次 AI 调用统计记录（与 Rust AiUsageRecord 对应）。 */
export interface AiUsageRecord {
  /** Unix 毫秒（0 = Rust 端自动填充当前时间）。 */
  timestampMs?: number;
  /** 本地日期 YYYY-MM-DD（空 = Rust 端自动填充）。 */
  date?: string;
  feature: string;
  sessionId?: string;
  providerId: string;
  modelId: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimated: boolean;
  latencyMs: number;
  success: boolean;
}

/** 用量文件顶层结构。 */
export interface AiUsageFile {
  records: AiUsageRecord[];
}

/** 追加一条用量记录（失败/取消也记录，长期保存）。 */
export async function aiRecordUsage(record: AiUsageRecord): Promise<AiUsageRecord> {
  return invokeCommand<AiUsageRecord>(TAURI_COMMANDS.aiRecordUsage, { record });
}

/** 读取全部用量记录。 */
export async function aiGetUsage(): Promise<AiUsageFile> {
  return invokeCommand<AiUsageFile>(TAURI_COMMANDS.aiGetUsage);
}

/** 读取某 Provider 的缓存模型列表（立即显示旧缓存，stale-while-revalidate）。 */
export async function aiGetCachedModels(providerId: string): Promise<AiModelInfo[]> {
  return invokeCommand<AiModelInfo[]>(TAURI_COMMANDS.aiGetCachedModels, { providerId });
}

/** 读取某 Provider 缓存的拉取时间（Unix 毫秒；无缓存返回 0）。 */
export async function aiGetCachedModelsFetchedAt(providerId: string): Promise<number> {
  return invokeCommand<number>(TAURI_COMMANDS.aiGetCachedModelsFetchedAt, { providerId });
}

/** 按日聚合的统计行。 */
export interface AiUsageDailyRow {
  date: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  failures: number;
}

/** 按维度（provider/model/feature）聚合的统计行。 */
export interface AiUsageGroupRow {
  key: string;
  calls: number;
  totalTokens: number;
}

/** 用量汇总（报表 + 徽标共用）。 */
export interface AiUsageSummary {
  daily: AiUsageDailyRow[];
  byProvider: AiUsageGroupRow[];
  byModel: AiUsageGroupRow[];
  byFeature: AiUsageGroupRow[];
  totalCalls: number;
  totalTokens: number;
  /** 今日 token 总量（状态栏徽标）。 */
  todayTokens: number;
}

/** 用量汇总。 */
export async function aiGetUsageSummary(): Promise<AiUsageSummary> {
  return invokeCommand<AiUsageSummary>(TAURI_COMMANDS.aiGetUsageSummary);
}

/** 导出 token 用量 CSV 到指定路径（返回行数）。 */
export async function aiExportUsageCsv(path: string): Promise<number> {
  return invokeCommand<number>(TAURI_COMMANDS.aiExportUsageCsv, { path });
}

/** 供调用方判断命令级错误的类型守卫（re-export 保持 service 层自洽）。 */
export type { TauriAppError };
export { isTauriErrorCode } from './client';
