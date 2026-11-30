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

/** 取消进行中的流式请求（幂等：不存在的 requestId 返回 false）。 */
export async function aiCancelChat(requestId: string): Promise<boolean> {
  return invokeCommand<boolean>(TAURI_COMMANDS.aiCancelChat, { requestId });
}

/** 配置自检（目录可达性；后续步骤加入 Provider 配置校验）。 */
export async function aiCheckConfig(): Promise<AiConfigCheckResult> {
  return invokeCommand<AiConfigCheckResult>(TAURI_COMMANDS.aiCheckConfig);
}

/** 模型发现（P0 占位：返回空列表；步骤 5 实现两种协议解析）。 */
export async function aiListModels(
  providerId: string,
  baseUrl?: string,
): Promise<AiModelInfo[]> {
  return invokeCommand<AiModelInfo[]>(TAURI_COMMANDS.aiListModels, {
    providerId,
    baseUrl,
  });
}

/** 供调用方判断命令级错误的类型守卫（re-export 保持 service 层自洽）。 */
export type { TauriAppError };
export { isTauriErrorCode } from './client';
