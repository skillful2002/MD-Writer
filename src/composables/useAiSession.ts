import { useAiStore } from '../stores/ai';
import { useAiConfigStore } from '../stores/aiConfig';
import { buildSessionTitle, extractQuotedContent } from '../utils/ai-session-meta';
import {
  aiCancelChat,
  aiChat,
  aiRecordUsage,
  type AiChatMessage,
  type AiStreamEvent,
} from '../services/tauri/ai';

/** 生成会话/消息 id（时间戳 + 随机段）。 */
export function generateAiId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

/** AI 会话编排 composable：创建会话 → 发起流式对话 → 消费事件 → 持久化。
 *  业务组件只依赖本 composable，不直接触达 service。 */
export function useAiSession() {
  const aiStore = useAiStore();
  const aiConfigStore = useAiConfigStore();

  /** 当前生效的轮次上限（配置加载后同步到 store）。 */
  function syncHistoryRounds() {
    if (aiConfigStore.config.global.historyRounds > 0) {
      aiStore.historyRounds = aiConfigStore.config.global.historyRounds;
    }
  }

  /** 选择当前生效的 Provider（用户「设为默认」的那个；未设置时回退到第一个
   *  已启用且配置了默认模型的 Provider）。
   *  返回 null 表示 AI 不可用（总开关关闭、无已启用 Provider 或未选默认模型）。 */
  function resolveProvider(): { providerId: string; modelId: string } | null {
    if (aiConfigStore.config.global?.enabled === false) {
      return null;
    }
    const provider = aiConfigStore.activeProvider;
    if (!provider) {
      return null;
    }
    return {
      providerId: provider.id,
      modelId: provider.defaultModelId?.trim() ?? '',
    };
  }

  /** 写一条用量记录（失败也记录，不抛错影响主流程）。
   *  usage 缺失时按字符近似估算（约 2 字符/token 的保守估计）。 */
  function recordUsage(params: {
    feature: string;
    sessionId: string;
    providerId: string;
    modelId: string;
    usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; estimated?: boolean };
    promptChars?: number;
    completionChars?: number;
    latencyMs: number;
    success: boolean;
  }) {
    let promptTokens = params.usage?.promptTokens;
    let completionTokens = params.usage?.completionTokens;
    let totalTokens = params.usage?.totalTokens;
    let estimated = params.usage?.estimated ?? false;

    if (totalTokens === undefined || totalTokens === 0) {
      // 字符近似估算：模型未返回 usage（本地 Ollama 部分模型）。
      promptTokens =
        promptTokens ??
        Math.ceil((params.promptChars ?? 0) / 2);
      completionTokens =
        completionTokens ??
        Math.ceil(
          (params.completionChars ?? 0) / 2,
        );
      totalTokens = (promptTokens ?? 0) + (completionTokens ?? 0);
      estimated = true;
    }

    void aiRecordUsage({
      feature: params.feature,
      sessionId: params.sessionId,
      providerId: params.providerId,
      modelId: params.modelId,
      promptTokens,
      completionTokens,
      totalTokens,
      estimated,
      latencyMs: params.latencyMs,
      success: params.success,
    }).catch((error) => {
      console.error('[AiSession] 记录 token 用量失败:', error);
    });
  }

  /** 空响应兜底：部分模型（如思考型模型仅在服务端排队/未就绪时）会返回
   *  0 字节流且状态 completed，界面表现为「发了没反应」。此处将其标记为
   *  错误并给出可读提示，避免静默失败。 */
  function markEmptyResponseAsError(sessionId: string, messageId: string) {
    const message = aiStore.sessions
      .find((s) => s.id === sessionId)
      ?.messages.find((m) => m.id === messageId);
    if (message && !(message.content ?? '').trim()) {
      aiStore.updateMessage(sessionId, messageId, {
        status: 'error',
        content: '模型返回了空内容（模型可能未就绪或服务排队中），请重试或更换模型。',
      });
    }
  }

  /** 发起会话：创建会话 → 组装最小上下文 → 流式请求。
   *  onDelta 供 UI 实时渲染增量；Promise 在命令结束时 resolve 结束态。 */
  async function startSession(params: {
    feature: string;
    title: string;
    sourceContext: AiChatMessage[];
    instruction: string;
    /** 创建时当前编辑文件所在文件夹（历史记录按文件夹过滤用）。 */
    folderPath?: string | null;
    /** 创建时正在编辑的文档完整路径（历史列表展示用）。 */
    documentPath?: string | null;
    onDelta?: (delta: string, sessionId: string, messageId: string) => void;
  }): Promise<{ sessionId: string; status: 'completed' | 'cancelled' | 'error' } | null> {
    const provider = resolveProvider();
    if (!provider) {
      return null;
    }

    syncHistoryRounds();

    const sessionId = generateAiId('session');
    const messageId = generateAiId('msg');
    const requestId = generateAiId('req');
    const sessionIdVar = sessionId;

    // 标题依据会话内容生成：优先选区主题，其次用户指令，最后功能名。
    const title = buildSessionTitle(
      extractQuotedContent(params.sourceContext),
      params.instruction,
      params.title,
    );
    aiStore.createSession({
      id: sessionId,
      feature: params.feature,
      title,
      providerId: provider.providerId,
      modelId: provider.modelId,
      sourceContext: params.sourceContext,
      folderPath: params.folderPath ?? null,
      documentPath: params.documentPath ?? null,
    });

    const userMessage = {
      id: generateAiId('msg'),
      role: 'user',
      content: params.instruction,
      // 逐轮保存引用的选区/文档内容，会话详情可为每一轮单独展示/收起。
      quotedContent: extractQuotedContent(params.sourceContext) || null,
    };
    aiStore.appendMessage(sessionIdVar, userMessage);

    const assistantMessage = {
      id: messageId,
      role: 'assistant',
      content: '',
      status: 'streaming' as const,
    };
    aiStore.appendMessage(sessionIdVar, assistantMessage);

    const request = {
      requestId,
      providerId: provider.providerId,
      modelId: provider.modelId,
      feature: params.feature,
      messages: [
        ...params.sourceContext,
        { role: 'user', content: params.instruction },
      ],
    };

    aiStore.setStreaming(true, requestId);
    const startedAt = Date.now();
    const streamUsages: Array<{ promptTokens?: number; completionTokens?: number; totalTokens?: number; estimated?: boolean }> = [];

    try {
      const result = await aiChat(request, {
        onEvent: (event: AiStreamEvent) => {
          if (event.requestId !== requestId) {
            return; // 过期请求事件丢弃
          }
          if (event.type === 'delta') {
            const session = aiStore.sessions.find((s) => s.id === sessionIdVar);
            const message = session?.messages.find((m) => m.id === messageId);
            if (message) {
              message.content += event.contentDelta;
            }
            params.onDelta?.(event.contentDelta, sessionIdVar, messageId);
          } else if (event.type === 'reasoning') {
            const session = aiStore.sessions.find((s) => s.id === sessionIdVar);
            const message = session?.messages.find((m) => m.id === messageId);
            if (message) {
              message.reasoning = (message.reasoning ?? '') + event.reasoningDelta;
            }
          } else if (event.type === 'usage') {
            streamUsages.push(event.usage);
            aiStore.addUsage(sessionIdVar, event.usage);
          } else if (event.type === 'error') {
            aiStore.updateMessage(sessionIdVar, messageId, {
              status: 'error',
              content: event.error.message,
            });
          }
        },
      });

      aiStore.updateMessage(sessionIdVar, messageId, {
        status: result.status === 'error' ? 'error' : 'done',
      });
      if (result.status === 'completed') {
        markEmptyResponseAsError(sessionIdVar, messageId);
      }
      if (result.usage) {
        aiStore.addUsage(sessionIdVar, result.usage);
      }
      aiStore.trimHistory(sessionIdVar);
      await aiStore.persistSession(sessionIdVar);

      // 用量记录：流内 usage / 命令返回 usage / 全缺时字符估算。
      const session = aiStore.sessions.find((s) => s.id === sessionIdVar);
      const usage =
        result.usage ?? streamUsages[streamUsages.length - 1];
      recordUsage({
        feature: params.feature,
        sessionId: sessionIdVar,
        providerId: provider.providerId,
        modelId: provider.modelId,
        usage,
        promptChars: params.instruction.length + params.sourceContext.reduce((sum, m) => sum + m.content.length, 0),
        completionChars: session?.messages.find((m) => m.id === messageId)?.content.length ?? 0,
        latencyMs: Date.now() - startedAt,
        success: result.status === 'completed',
      });
      return { sessionId: sessionIdVar, status: result.status };
    } catch (error) {
      aiStore.updateMessage(sessionIdVar, messageId, {
        status: 'error',
        content: error instanceof Error ? error.message : String(error),
      });
      await aiStore.persistSession(sessionIdVar);
      recordUsage({
        feature: params.feature,
        sessionId: sessionIdVar,
        providerId: provider.providerId,
        modelId: provider.modelId,
        promptChars: params.instruction.length,
        latencyMs: Date.now() - startedAt,
        success: false,
      });
      return { sessionId: sessionIdVar, status: 'error' };
    } finally {
      aiStore.setStreaming(false, null);
    }
  }

  /** 取消当前流式请求。 */
  async function cancelCurrent(): Promise<boolean> {
    if (aiStore.requestId) {
      return aiCancelChat(aiStore.requestId);
    }
    return false;
  }

  /** 放弃当前轮（Esc）：文档不变，会话回退到上一版本。 */
  function discardCurrentRound(sessionId: string) {
    aiStore.discardLastRound(sessionId);
    void aiStore.persistSession(sessionId);
  }

  /** 采纳某轮结果（标记 accepted + 会话状态 accepted）。 */
  function acceptMessage(sessionId: string, messageId: string) {
    aiStore.updateMessage(sessionId, messageId, { accepted: true });
    aiStore.setSessionStatus(sessionId, 'accepted');
    void aiStore.persistSession(sessionId);
  }

  /** 基于上一轮继续迭代（下一轮指令）。extraContext 用于更新会话初始上下文，
   *  例如用户更换选区后，以最新选区覆盖第一轮的旧选区。 */
  async function continueSession(params: {
    sessionId: string;
    instruction: string;
    /** 新的初始上下文（如最新选区）；提供时覆盖会话的 sourceContext。 */
    extraContext?: AiChatMessage[];
    onDelta?: (delta: string, sessionId: string, messageId: string) => void;
  }) {
    const session = aiStore.sessions.find((s) => s.id === params.sessionId);
    if (!session) {
      return null;
    }
    syncHistoryRounds();

    // 用户更换了选区 → 覆盖会话初始上下文，后续轮次使用最新选区。
    if (params.extraContext) {
      aiStore.replaceSourceContext(params.sessionId, params.extraContext);
    }

    const messageId = generateAiId('msg');
    const requestId = generateAiId('req');
    // 只记录本轮新产生的引用（extraContext），避免无新选区时每轮重复旧引用。
    const quotedThisRound = extractQuotedContent(params.extraContext) || null;
    const userMessage = {
      id: generateAiId('msg'),
      role: 'user',
      content: params.instruction,
      quotedContent: quotedThisRound,
    };
    // 迭代轮上下文：初始上下文 + 压缩摘要（前情）+ 最近 N 轮 + 新指令。
    // 先在「追加前的消息快照」上切片，避免把刚追加的新指令重复计入历史。
    const historySnapshot = session.messages.slice();
    const maxMessages = aiStore.historyRounds * 2;
    const recentMessages = historySnapshot.slice(-maxMessages);

    aiStore.appendMessage(params.sessionId, userMessage);
    aiStore.appendMessage(params.sessionId, {
      id: messageId,
      role: 'assistant',
      content: '',
      status: 'streaming',
    });

    const contextPrefix: AiChatMessage[] = session.contextSummary
      ? [
          {
            role: 'user',
            content: `[前情摘要——更早轮次的概要]\n${session.contextSummary}`,
          },
          { role: 'assistant', content: '好的，我已了解前情。' },
        ]
      : [];

    const request = {
      requestId,
      providerId: session.providerId,
      modelId: session.modelId,
      feature: session.feature,
      messages: [
        ...session.sourceContext,
        ...contextPrefix,
        ...recentMessages.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: params.instruction },
      ],
    };

    aiStore.setStreaming(true, requestId);

    try {
      const result = await aiChat(request, {
        onEvent: (event: AiStreamEvent) => {
          if (event.requestId !== requestId) {
            return;
          }
          if (event.type === 'delta') {
            const message = session.messages.find((m) => m.id === messageId);
            if (message) {
              message.content += event.contentDelta;
            }
            params.onDelta?.(event.contentDelta, params.sessionId, messageId);
          } else if (event.type === 'reasoning') {
            const message = session.messages.find((m) => m.id === messageId);
            if (message) {
              message.reasoning = (message.reasoning ?? '') + event.reasoningDelta;
            }
          } else if (event.type === 'usage') {
            aiStore.addUsage(params.sessionId, event.usage);
          } else if (event.type === 'error') {
            aiStore.updateMessage(params.sessionId, messageId, {
              status: 'error',
              content: event.error.message,
            });
          }
        },
      });

      aiStore.updateMessage(params.sessionId, messageId, {
        status: result.status === 'error' ? 'error' : 'done',
      });
      if (result.status === 'completed') {
        markEmptyResponseAsError(params.sessionId, messageId);
      }
      if (result.usage) {
        aiStore.addUsage(params.sessionId, result.usage);
      }
      aiStore.trimHistory(params.sessionId);
      await aiStore.persistSession(params.sessionId);
      return { sessionId: params.sessionId, status: result.status };
    } catch (error) {
      aiStore.updateMessage(params.sessionId, messageId, {
        status: 'error',
        content: error instanceof Error ? error.message : String(error),
      });
      await aiStore.persistSession(params.sessionId);
      return { sessionId: params.sessionId, status: 'error' };
    } finally {
      aiStore.setStreaming(false, null);
    }
  }

  return {
    startSession,
    continueSession,
    cancelCurrent,
    discardCurrentRound,
    acceptMessage,
    resolveProvider,
  };
}
