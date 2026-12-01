import { defineStore } from 'pinia';
import {
  aiSaveSession,
  type AiChatMessage,
  type AiMessageDto,
  type AiSessionDto,
  type AiUsage,
} from '../services/tauri/ai';

/** AI 会话 store：管理当前活跃会话与历史轮次裁剪。
 *  持久化经 Rust 命令写 ~/.md-writer/sessions/<id>.json；
 *  historyRounds 上限由调用方（useAiSession）传入。 */
export const useAiStore = defineStore('ai', {
  state: () => ({
    sessions: [] as AiSessionDto[],
    activeSessionId: null as string | null,
    streaming: false,
    /** 进行中请求的 requestId（供取消）。 */
    requestId: null as string | null,
    /** 会话内历史轮次保留上限（从 aiConfig.global.historyRounds 同步）。 */
    historyRounds: 10,
  }),

  getters: {
    activeSession: (state): AiSessionDto | null =>
      state.sessions.find((s) => s.id === state.activeSessionId) ?? null,
  },

  actions: {
    /** 创建新会话并设为活跃。 */
    createSession(params: {
      id: string;
      feature: string;
      title: string;
      providerId: string;
      modelId: string;
      sourceContext: AiChatMessage[];
      /** 创建会话时当前编辑文件所在文件夹（按文件夹过滤历史用）。 */
      folderPath?: string | null;
      /** 创建会话时正在编辑的文档完整路径。 */
      documentPath?: string | null;
    }): AiSessionDto {
      const now = Date.now();
      const session: AiSessionDto = {
        ...params,
        folderPath: params.folderPath ?? null,
        documentPath: params.documentPath ?? null,
        sourceContext: [...params.sourceContext],
        messages: [],
        status: 'active',
        totalUsage: {},
        createdAtMs: now,
        updatedAtMs: now,
      };
      this.sessions.push(session);
      this.activeSessionId = session.id;
      return session;
    },

    /** 替换会话的初始上下文（迭代轮用户更换选区时，以最新选区覆盖旧选区）。 */
    replaceSourceContext(sessionId: string, context: AiChatMessage[]) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session) {
        return;
      }
      session.sourceContext = [...context];
      session.updatedAtMs = Date.now();
    },

    /** 追加消息（轮次结果）。 */
    appendMessage(sessionId: string, message: AiMessageDto) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session) {
        return;
      }
      session.messages.push(message);
      session.updatedAtMs = Date.now();
    },

    /** 更新指定消息（流式完成/取消/采纳）。 */
    updateMessage(sessionId: string, messageId: string, patch: Partial<AiMessageDto>) {
      const session = this.sessions.find((s) => s.id === sessionId);
      const message = session?.messages.find((m) => m.id === messageId);
      if (session && message) {
        Object.assign(message, patch);
        session.updatedAtMs = Date.now();
      }
    },

    /** 累加会话 token 用量。 */
    addUsage(sessionId: string, usage: AiUsage) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session) {
        return;
      }
      session.totalUsage = {
        promptTokens: (session.totalUsage.promptTokens ?? 0) + (usage.promptTokens ?? 0),
        completionTokens:
          (session.totalUsage.completionTokens ?? 0) + (usage.completionTokens ?? 0),
        totalTokens: (session.totalUsage.totalTokens ?? 0) + (usage.totalTokens ?? 0),
        estimated:
          (session.totalUsage.estimated ?? false) || (usage.estimated ?? false)
            ? true
            : undefined,
      };
    },

    /** 超出 historyRounds 的旧轮次（user+assistant 对）从头部丢弃，
     *  并把被丢弃轮次的内容压缩为一段摘要存入 session.contextSummary，
     *  供后续轮次作为前情注入（步骤 15 压缩策略）。 */
    trimHistory(sessionId: string) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session) {
        return;
      }
      const maxMessages = this.historyRounds * 2;
      if (session.messages.length <= maxMessages) {
        return;
      }
      const overflowCount = session.messages.length - maxMessages;
      const dropped = session.messages.slice(0, overflowCount);
      session.messages = session.messages.slice(overflowCount);

      // 压缩：每轮截取前 120 字符，按「用户: … / 助手: …」行拼接。
      const summaryLines = dropped.map((message) => {
        const preview =
          message.content.length > 120
            ? `${message.content.slice(0, 120)}…`
            : message.content;
        return `${message.role === 'user' ? '用户' : '助手'}: ${preview}`;
      });
      const droppedSummary = summaryLines.join('\n');
      session.contextSummary = session.contextSummary
        ? `${session.contextSummary}\n${droppedSummary}`
        : droppedSummary;
    },

    /** 放弃当前轮：移除最后一条未采纳的 assistant 消息及其后指令。 */
    discardLastRound(sessionId: string) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session || session.messages.length === 0) {
        return;
      }
      // 从尾部移除直到移除掉一条 user 消息（即一整轮）。
      while (session.messages.length > 0) {
        const last = session.messages.pop();
        if (last && last.role === 'user') {
          break;
        }
      }
      session.updatedAtMs = Date.now();
    },

    setSessionStatus(sessionId: string, status: AiSessionDto['status']) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (session) {
        session.status = status;
        session.updatedAtMs = Date.now();
      }
    },

    /** 持久化指定会话（整体覆盖写）。 */
    async persistSession(sessionId: string): Promise<void> {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session) {
        return;
      }
      session.updatedAtMs = Date.now();
      await aiSaveSession(session);
    },

    setActiveSession(id: string | null) {
      this.activeSessionId = id;
    },

    /** 把「当前会话已使用的 Provider / 模型」同步为默认，
     *  用于会话界面切换 Provider 后，后续新会话（以及续聊轮次）都走新选择。 */
    switchSessionProvider(sessionId: string, providerId: string, modelId: string) {
      const session = this.sessions.find((s) => s.id === sessionId);
      if (!session) {
        return;
      }
      session.providerId = providerId;
      session.modelId = modelId;
      session.updatedAtMs = Date.now();
    },

    setStreaming(streaming: boolean, requestId: string | null = null) {
      this.streaming = streaming;
      this.requestId = requestId;
    },

    /** 已持久化会话载入内存（应用启动恢复 / 历史会话详情加载）。
     *  已存在同 id 会话时整体替换，确保从磁盘读到的是最新内容。 */
    loadSessionIntoMemory(session: AiSessionDto) {
      const index = this.sessions.findIndex((s) => s.id === session.id);
      if (index >= 0) {
        this.sessions[index] = session;
      } else {
        this.sessions.push(session);
      }
    },
  },
});
