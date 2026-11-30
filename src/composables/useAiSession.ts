import { useAiStore } from '../stores/ai';
import { useAiConfigStore } from '../stores/aiConfig';
import { aiCancelChat, aiChat, type AiChatMessage, type AiStreamEvent } from '../services/tauri/ai';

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

  /** 选择启用的 Provider（优先 enabled 列表第一个）。
   *  返回 null 表示无可用的已启用 Provider。 */
  function resolveProvider(): { providerId: string; modelId: string } | null {
    const provider = aiConfigStore.enabledProviders[0];
    if (!provider) {
      return null;
    }
    return {
      providerId: provider.id,
      modelId: provider.defaultModelId ?? '',
    };
  }

  /** 发起会话：创建会话 → 组装最小上下文 → 流式请求。
   *  onDelta 供 UI 实时渲染增量；Promise 在命令结束时 resolve 结束态。 */
  async function startSession(params: {
    feature: string;
    title: string;
    sourceContext: AiChatMessage[];
    instruction: string;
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

    aiStore.createSession({
      id: sessionId,
      feature: params.feature,
      title: params.title,
      providerId: provider.providerId,
      modelId: provider.modelId,
      sourceContext: params.sourceContext,
    });

    const userMessage = {
      id: generateAiId('msg'),
      role: 'user',
      content: params.instruction,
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
          } else if (event.type === 'usage') {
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
      if (result.usage) {
        aiStore.addUsage(sessionIdVar, result.usage);
      }
      aiStore.trimHistory(sessionIdVar);
      await aiStore.persistSession(sessionIdVar);
      return { sessionId: sessionIdVar, status: result.status };
    } catch (error) {
      aiStore.updateMessage(sessionIdVar, messageId, {
        status: 'error',
        content: error instanceof Error ? error.message : String(error),
      });
      await aiStore.persistSession(sessionIdVar);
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

  /** 基于上一轮继续迭代（下一轮指令）。 */
  async function continueSession(params: {
    sessionId: string;
    instruction: string;
    onDelta?: (delta: string, sessionId: string, messageId: string) => void;
  }) {
    const session = aiStore.sessions.find((s) => s.id === params.sessionId);
    if (!session) {
      return null;
    }
    syncHistoryRounds();

    const messageId = generateAiId('msg');
    const requestId = generateAiId('req');
    const userMessage = {
      id: generateAiId('msg'),
      role: 'user',
      content: params.instruction,
    };
    aiStore.appendMessage(params.sessionId, userMessage);
    aiStore.appendMessage(params.sessionId, {
      id: messageId,
      role: 'assistant',
      content: '',
      status: 'streaming',
    });

    // 迭代轮上下文：初始上下文 + 最近 N 轮（含上一轮结果 + 新指令）。
    const maxMessages = aiStore.historyRounds * 2;
    const recentMessages = session.messages.slice(-maxMessages - 1, -1);

    const request = {
      requestId,
      providerId: session.providerId,
      modelId: session.modelId,
      feature: session.feature,
      messages: [
        ...session.sourceContext,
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
