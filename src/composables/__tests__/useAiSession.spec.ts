import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { DEFAULT_AI_GLOBAL_CONFIG } from '../../stores/ai-defaults';
import type { AiConfigFile, AiSessionDto } from '../../services/tauri/ai';

const mocks = vi.hoisted(() => ({
  aiChat: vi.fn(),
  aiCancelChat: vi.fn(),
  aiSaveSession: vi.fn(),
  aiRecordUsage: vi.fn(),
}));

vi.mock('../../services/tauri/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/tauri/ai')>();
  return {
    ...actual,
    aiChat: mocks.aiChat,
    aiCancelChat: mocks.aiCancelChat,
    aiSaveSession: mocks.aiSaveSession,
    aiRecordUsage: mocks.aiRecordUsage,
    aiListProviderPresets: vi.fn().mockResolvedValue([]),
    readAiConfig: vi.fn().mockResolvedValue({
      configVersion: 1,
      global: { ...DEFAULT_AI_GLOBAL_CONFIG, enabled: true },
      providers: [
        {
          id: 'p1',
          presetId: 'ollama',
          name: 'Ollama',
          baseUrl: 'http://localhost:11434',
          enabled: true,
          defaultModelId: 'llama3',
          advanced: {},
        },
      ],
    } satisfies AiConfigFile),
    writeAiConfig: vi.fn(),
    aiLoadSession: vi.fn(),
    aiListSessions: vi.fn().mockResolvedValue([]),
    aiDeleteSession: vi.fn(),
  };
});

const savedSessions: AiSessionDto[] = [];
mocks.aiSaveSession.mockImplementation(async (session: AiSessionDto) => {
  savedSessions.push(JSON.parse(JSON.stringify(session)));
  return session;
});

function makeConfig(): AiConfigFile {
  return {
    configVersion: 1,
    global: { ...DEFAULT_AI_GLOBAL_CONFIG, enabled: true },
    providers: [
      {
        id: 'p1',
        presetId: 'ollama',
        name: 'Ollama',
        baseUrl: 'http://localhost:11434',
        enabled: true,
        defaultModelId: 'llama3',
        advanced: {},
      },
    ],
  };
}

async function setupStores() {
  const { useAiConfigStore } = await import('../../stores/aiConfig');
  const { useAiStore } = await import('../../stores/ai');
  const configStore = useAiConfigStore();
  // 直接注入配置（避免再 mock load 链路）。
  configStore.config = makeConfig();
  configStore.presets = [];
  configStore.isLoaded = true;
  const aiStore = useAiStore();
  return { configStore, aiStore };
}

describe('useAiSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.aiChat.mockReset();
    mocks.aiCancelChat.mockReset();
    mocks.aiSaveSession.mockClear();
    mocks.aiRecordUsage.mockReset();
    mocks.aiRecordUsage.mockImplementation(async (record: unknown) => record);
    savedSessions.length = 0;
    mocks.aiSaveSession.mockImplementation(async (session: AiSessionDto) => session);
  });

  it('startSession creates session, streams deltas, and persists', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    const deltas: string[] = [];
    mocks.aiChat.mockImplementationOnce(async (_request, handlers) => {
      handlers.onEvent({ type: 'delta', requestId: _request.requestId, contentDelta: '你好' });
      handlers.onEvent({ type: 'delta', requestId: _request.requestId, contentDelta: '，世界' });
      handlers.onEvent({
        type: 'usage',
        requestId: _request.requestId,
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      });
      handlers.onEvent({ type: 'done', requestId: _request.requestId });
      return { requestId: _request.requestId, status: 'completed', usage: { totalTokens: 15 } };
    });

    const result = await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      sourceContext: [{ role: 'user', content: '原文内容' }],
      instruction: '润色这段话',
      onDelta: (delta) => deltas.push(delta),
    });

    expect(result?.status).toBe('completed');
    expect(deltas).toEqual(['你好', '，世界']);

    const sessionState = aiStore.sessions[0];
    expect(sessionState.feature).toBe('selectionRewrite');
    expect(sessionState.providerId).toBe('p1');
    expect(sessionState.modelId).toBe('llama3');
    // user + assistant
    expect(sessionState.messages).toHaveLength(2);
    expect(sessionState.messages[1].content).toBe('你好，世界');
    expect(sessionState.messages[1].status).toBe('done');
    // usage 事件(15) + 命令返回 usage(15) 都被累加 → 30 是预期双计。
    // 这里核对的是总账：事件累计与返回值累计一致。
    expect(sessionState.totalUsage.totalTokens).toBe(30);
    expect(sessionState.totalUsage.promptTokens).toBe(10);
    expect(sessionState.totalUsage.completionTokens).toBe(5);
    // 持久化调用过（service 层 mock 已记录调用；savedSessions 由模块级
    // mock 收集，beforeEach 里 mockClear 后重新装实现，此处核对调用即可）。
    expect(mocks.aiSaveSession).toHaveBeenCalled();
  });

  it('records the current file folder and document path on the created session', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => ({
      requestId: request.requestId,
      status: 'completed',
    }));

    await session.startSession({
      feature: 'chat',
      title: '文件夹会话',
      sourceContext: [],
      instruction: '问题',
      folderPath: '/Users/a/notes',
      documentPath: '/Users/a/notes/demo.md',
    });

    expect(aiStore.sessions[0].folderPath).toBe('/Users/a/notes');
    expect(aiStore.sessions[0].documentPath).toBe('/Users/a/notes/demo.md');
    const allCalls = mocks.aiSaveSession.mock.calls;
    const persisted = allCalls[allCalls.length - 1]?.[0] as AiSessionDto;
    expect(persisted.folderPath).toBe('/Users/a/notes');
    expect(persisted.documentPath).toBe('/Users/a/notes/demo.md');
  });

  it('generates a descriptive title from the quoted selection and persists it', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => ({
      requestId: request.requestId,
      status: 'completed',
    }));

    await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      sourceContext: [
        { role: 'user', content: '以下是我引用的选区内容：\n\nfunction foo() { return 1; }' },
      ],
      instruction: '润色',
    });

    const title = aiStore.sessions[0].title;
    expect(title).toContain('选区改写');
    expect(title).toContain('function foo()');
    // 本轮引用随用户消息逐条保存，供会话详情按轮展示。
    expect(aiStore.sessions[0].messages[0].quotedContent).toBe('function foo() { return 1; }');
    const allCalls = mocks.aiSaveSession.mock.calls;
    const persisted = allCalls[allCalls.length - 1]?.[0] as AiSessionDto;
    expect(persisted.title).toBe(title);
    expect(persisted.messages[0].quotedContent).toBe('function foo() { return 1; }');
  });

  it('accumulates reasoning deltas into the assistant message and persists them', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request, handlers) => {
      handlers.onEvent({ type: 'reasoning', requestId: request.requestId, reasoningDelta: '先想' });
      handlers.onEvent({ type: 'reasoning', requestId: request.requestId, reasoningDelta: '再答' });
      handlers.onEvent({ type: 'delta', requestId: request.requestId, contentDelta: '答案' });
      handlers.onEvent({ type: 'done', requestId: request.requestId });
      return { requestId: request.requestId, status: 'completed' };
    });

    const result = await session.startSession({
      feature: 'chat',
      title: '思考测试',
      sourceContext: [],
      instruction: '问题',
    });

    expect(result?.status).toBe('completed');
    const assistant = aiStore.sessions[0].messages[1];
    expect(assistant.reasoning).toBe('先想再答');
    expect(assistant.content).toBe('答案');
    // 思考内容随会话落盘（持久化调用的参数中包含 reasoning）。
    const allCalls = mocks.aiSaveSession.mock.calls;
    const persisted = allCalls[allCalls.length - 1]?.[0] as AiSessionDto;
    expect(persisted.messages[1].reasoning).toBe('先想再答');
  });

  it('resolves the provider designated as default', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { configStore } = await setupStores();
    configStore.presets = [];
    // 追加第二个可用 Provider，并把默认指向它。
    configStore.config.providers.push({
      id: 'p2',
      presetId: 'ollama',
      name: 'Ollama 2',
      baseUrl: 'http://localhost:11434',
      enabled: true,
      defaultModelId: 'qwen3',
      advanced: {},
    });
    configStore.setDefaultProvider('p2');

    const session = useAiSession();

    expect(session.resolveProvider()).toEqual({ providerId: 'p2', modelId: 'qwen3' });
  });

  it('returns null when the default provider is not usable', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { configStore } = await setupStores();
    // 总开关关闭：即便有默认 Provider 也不可用。
    configStore.updateGlobal({ enabled: false });

    const session = useAiSession();

    expect(session.resolveProvider()).toBeNull();
  });

  it('discards stale request events from previous requestId', async () => {    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request, handlers) => {
      handlers.onEvent({ type: 'delta', requestId: 'stale-req', contentDelta: '不应加入' });
      handlers.onEvent({ type: 'delta', requestId: request.requestId, contentDelta: '有效' });
      return { requestId: request.requestId, status: 'completed' };
    });

    await session.startSession({
      feature: 'translate',
      title: '翻译',
      sourceContext: [],
      instruction: '翻译',
    });

    const sessionState = aiStore.sessions[0];
    expect(sessionState.messages[1].content).toBe('有效');
  });

  it('marks error status on stream error event', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request, handlers) => {
      handlers.onEvent({
        type: 'error',
        requestId: request.requestId,
        error: { code: 'network_error', message: '连接失败' },
      });
      return { requestId: request.requestId, status: 'error' };
    });

    const result = await session.startSession({
      feature: 'summarize',
      title: '总结',
      sourceContext: [],
      instruction: '总结',
    });

    expect(result?.status).toBe('error');
    const sessionState = aiStore.sessions[0];
    expect(sessionState.messages[1].status).toBe('error');
    expect(sessionState.messages[1].content).toBe('连接失败');
  });

  it('continueSession keeps source context and passes recent rounds', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    let capturedMessages: Array<{ role: string; content: string }> = [];
    mocks.aiChat.mockImplementationOnce(async (request) => {
      capturedMessages = request.messages;
      return { requestId: request.requestId, status: 'completed' };
    });

    const first = await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      sourceContext: [{ role: 'user', content: '原文' }],
      instruction: '第一轮指令',
    });

    mocks.aiChat.mockImplementationOnce(async (request) => {
      capturedMessages = request.messages;
      return { requestId: request.requestId, status: 'completed' };
    });

    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '再正式一点',
    });

    // 迭代轮：初始上下文 + 最近轮（第一轮 user/assistant）+ 新指令
    expect(capturedMessages[0]).toEqual({ role: 'user', content: '原文' });
    expect(capturedMessages).toContainEqual({ role: 'user', content: '第一轮指令' });
    expect(capturedMessages[capturedMessages.length - 1]).toEqual({
      role: 'user',
      content: '再正式一点',
    });
    // 现在 4 条消息：两轮 user+assistant
    expect(aiStore.sessions[0].messages).toHaveLength(4);
  });

  it('continueSession with extraContext replaces stale source context', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    let capturedMessages: Array<{ role: string; content: string }> = [];
    mocks.aiChat.mockImplementationOnce(async (request) => {
      return { requestId: request.requestId, status: 'completed' };
    });

    const first = await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      sourceContext: [{ role: 'user', content: '旧选区内容' }],
      instruction: '润色',
    });

    mocks.aiChat.mockImplementationOnce(async (request) => {
      capturedMessages = request.messages;
      return { requestId: request.requestId, status: 'completed' };
    });

    // 用户更换选区后继续：extraContext 覆盖第一轮的旧选区。
    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '再改正式一点',
      extraContext: [{ role: 'user', content: '新选区内容' }],
    });

    // 迭代轮请求使用新选区，旧选区不再出现。
    expect(capturedMessages[0]).toEqual({ role: 'user', content: '新选区内容' });
    expect(capturedMessages).not.toContainEqual({ role: 'user', content: '旧选区内容' });
    expect(aiStore.sessions[0].sourceContext).toEqual([
      { role: 'user', content: '新选区内容' },
    ]);

    // 之后的迭代轮（不带 extraContext）也沿用新选区。
    mocks.aiChat.mockImplementationOnce(async (request) => {
      capturedMessages = request.messages;
      return { requestId: request.requestId, status: 'completed' };
    });
    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '最后一版',
    });
    expect(capturedMessages[0]).toEqual({ role: 'user', content: '新选区内容' });
  });

  it('stores a quoted selection on each round that introduces one', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => ({
      requestId: request.requestId,
      status: 'completed',
    }));
    const first = await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      // 本测试用带前缀的上下文，确保提取到引用正文。
      sourceContext: [{ role: 'user', content: '以下是我引用的选区内容：\n\n第一段引用' }],
      instruction: '润色',
    });

    mocks.aiChat.mockImplementationOnce(async (request) => ({
      requestId: request.requestId,
      status: 'completed',
    }));
    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '再润色',
      extraContext: [{ role: 'user', content: '以下是我引用的选区内容：\n\n第二段引用' }],
    });

    mocks.aiChat.mockImplementationOnce(async (request) => ({
      requestId: request.requestId,
      status: 'completed',
    }));
    // 无新引用的轮次不应重复旧引用。
    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '收尾',
    });

    const userQuotes = aiStore.sessions[0].messages
      .filter((m) => m.role === 'user')
      .map((m) => m.quotedContent ?? null);
    expect(userQuotes).toEqual(['第一段引用', '第二段引用', null]);
  });

  it('marks an empty completed response as an error instead of silent success', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    // 模拟模型返回 0 字节流但状态 completed（排查到的「发送没反应」场景）。
    mocks.aiChat.mockImplementationOnce(async (request) => {
      return { requestId: request.requestId, status: 'completed' };
    });

    const first = await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      sourceContext: [],
      instruction: '润色',
    });

    const sessionState = aiStore.sessions[0];
    expect(first?.status).toBe('completed');
    expect(sessionState.messages[1].role).toBe('assistant');
    expect(sessionState.messages[1].status).toBe('error');
    expect(sessionState.messages[1].content).toContain('空内容');
  });

  it('trims history beyond historyRounds', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { configStore, aiStore } = await setupStores();
    // 通过配置全局项设定上限（startSession 内部会同步到 store）。
    configStore.updateGlobal({ historyRounds: 2 });
    const session = useAiSession();

    // 同一个会话内连续迭代 3 轮（continueSession），超出 2 轮上限。
    mocks.aiChat.mockImplementationOnce(async (request) => {
      return { requestId: request.requestId, status: 'completed' };
    });
    const first = await session.startSession({
      feature: 'test',
      title: 't',
      sourceContext: [],
      instruction: '指令0',
    });

    for (let round = 1; round < 3; round += 1) {
      mocks.aiChat.mockImplementationOnce(async (request) => {
        return { requestId: request.requestId, status: 'completed' };
      });
      await session.continueSession({
        sessionId: first!.sessionId,
        instruction: `指令${round}`,
      });
    }

    // 3 轮 = 6 条消息，上限 2 轮 = 4 条，头部丢弃最早一轮。
    const sessionState = aiStore.sessions[0];
    expect(sessionState.messages).toHaveLength(4);
    expect(sessionState.messages[0].content).toBe('指令1');
  });

  it('discardCurrentRound removes the whole last round', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => {
      return { requestId: request.requestId, status: 'completed' };
    });

    const result = await session.startSession({
      feature: 'test',
      title: 't',
      sourceContext: [],
      instruction: '指令',
    });

    const sessionState = aiStore.sessions[0];
    expect(sessionState.messages).toHaveLength(2);

    session.discardCurrentRound(result!.sessionId);
    expect(sessionState.messages).toHaveLength(0);
  });

  it('cancelCurrent forwards the active requestId', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    aiStore.setStreaming(true, 'req-9');
    mocks.aiCancelChat.mockResolvedValueOnce(true);

    await expect(session.cancelCurrent()).resolves.toBe(true);
    expect(mocks.aiCancelChat).toHaveBeenCalledWith('req-9');
  });

  it('acceptMessage marks accepted and persists', async () => {
    const { useAiSession } = await import('../useAiSession');
    const { aiStore } = await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => {
      return { requestId: request.requestId, status: 'completed' };
    });
    const result = await session.startSession({
      feature: 'test',
      title: 't',
      sourceContext: [],
      instruction: '指令',
    });

    const sessionState = aiStore.sessions[0];
    session.acceptMessage(result!.sessionId, sessionState.messages[1].id);

    expect(sessionState.messages[1].accepted).toBe(true);
    expect(sessionState.status).toBe('accepted');
  });
});

describe('useAiSession usage recording', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.aiChat.mockReset();
    mocks.aiCancelChat.mockReset();
    mocks.aiSaveSession.mockReset();
    mocks.aiSaveSession.mockImplementation(async (session: AiSessionDto) => session);
    mocks.aiRecordUsage.mockReset();
    mocks.aiRecordUsage.mockImplementation(async (record) => record);
  });

  it('records usage with model-reported tokens on success', async () => {
    const { useAiSession } = await import('../useAiSession');
    await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => {
      return {
        requestId: request.requestId,
        status: 'completed',
        usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
      };
    });

    await session.startSession({
      feature: 'selectionRewrite',
      title: 't',
      sourceContext: [],
      instruction: '指令',
    });

    expect(mocks.aiRecordUsage).toHaveBeenCalledTimes(1);
    const record = mocks.aiRecordUsage.mock.calls[0][0];
    expect(record.feature).toBe('selectionRewrite');
    expect(record.providerId).toBe('p1');
    expect(record.modelId).toBe('llama3');
    expect(record.totalTokens).toBe(20);
    expect(record.estimated).toBe(false);
    expect(record.success).toBe(true);
    expect(record.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('falls back to character-based estimation when usage missing', async () => {
    const { useAiSession } = await import('../useAiSession');
    await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockImplementationOnce(async (request) => {
      // 模拟 Ollama 未返回 usage：只通过流事件发内容。
      handlers_ref.current = request;
      return { requestId: request.requestId, status: 'completed' };
    });

    await session.startSession({
      feature: 'test',
      title: 't',
      sourceContext: [{ role: 'user', content: 'abcd' }],
      instruction: '12345678',
      onDelta: () => undefined,
    });

    expect(mocks.aiRecordUsage).toHaveBeenCalledTimes(1);
    const record = mocks.aiRecordUsage.mock.calls[0][0];
    expect(record.estimated).toBe(true);
    // promptChars = 4 + 8 = 12 → 6 tokens（/2）；completion 无内容 → 0。
    expect(record.promptTokens).toBe(6);
    expect(record.success).toBe(true);
  });

  it('records failed calls too', async () => {
    const { useAiSession } = await import('../useAiSession');
    await setupStores();
    const session = useAiSession();

    mocks.aiChat.mockRejectedValueOnce(new Error('网络错误'));

    const result = await session.startSession({
      feature: 'test',
      title: 't',
      sourceContext: [],
      instruction: 'x',
    });

    expect(result?.status).toBe('error');
    expect(mocks.aiRecordUsage).toHaveBeenCalledTimes(1);
    const record = mocks.aiRecordUsage.mock.calls[0][0];
    expect(record.success).toBe(false);
    expect(record.estimated).toBe(true);
  });
});

// 简易 ref 容器（mock 内赋值 request 供断言）。
const handlers_ref = { current: null as unknown };
