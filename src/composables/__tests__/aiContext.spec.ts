import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { DEFAULT_AI_GLOBAL_CONFIG } from '../../stores/ai-defaults';
import type { AiConfigFile } from '../../services/tauri/ai';

const mocks = vi.hoisted(() => ({
  aiChat: vi.fn(),
  aiRecordUsage: vi.fn(),
}));

vi.mock('../../services/tauri/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/tauri/ai')>();
  return {
    ...actual,
    aiChat: mocks.aiChat,
    aiRecordUsage: mocks.aiRecordUsage,
    aiSaveSession: vi.fn(async (session: unknown) => session),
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
    aiLoadSession: vi.fn(),
    aiListSessions: vi.fn().mockResolvedValue([]),
    aiDeleteSession: vi.fn(),
  };
});

function makeConfig(): AiConfigFile {
  return {
    configVersion: 1,
    global: { ...DEFAULT_AI_GLOBAL_CONFIG, enabled: true, historyRounds: 1 },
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

describe('context compression (step 15)', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.aiChat.mockReset();
    mocks.aiRecordUsage.mockReset();
    mocks.aiRecordUsage.mockImplementation(async (record: unknown) => record);
  });

  it('builds context summary when rounds are trimmed and injects it in next round', async () => {
    const { useAiConfigStore } = await import('../../stores/aiConfig');
    const { useAiStore } = await import('../../stores/ai');
    const configStore = useAiConfigStore();
    configStore.config = makeConfig();
    configStore.presets = [];
    configStore.isLoaded = true;
    const aiStore = useAiStore();

    const { useAiSession } = await import('../useAiSession');
    const session = useAiSession();

    const capturedRequests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    mocks.aiChat.mockImplementation(async (request) => {
      capturedRequests.push({ messages: [...request.messages] });
      return { requestId: request.requestId, status: 'completed' };
    });

    // 第 1 轮
    const first = await session.startSession({
      feature: 'test',
      title: 't',
      sourceContext: [{ role: 'user', content: '原始文档内容' }],
      instruction: '第一轮：这是很长很长的一段用户指令内容，用来做摘要。',
    });

    // 第 2 轮触发裁剪（historyRounds=1，此时 messages 有 4 条 > 2）。
    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '第二轮指令',
    });

    // 裁剪发生：session 只剩最近 1 轮（2 条），contextSummary 已生成。
    const sessionState = aiStore.sessions[0];
    expect(sessionState.messages.length).toBe(2);
    expect(sessionState.contextSummary).toBeTruthy();
    expect(sessionState.contextSummary).toContain('用户:');
    expect(sessionState.contextSummary).toContain('助手:');

    // 第 3 轮的请求应包含压缩摘要前缀。
    await session.continueSession({
      sessionId: first!.sessionId,
      instruction: '第三轮指令',
    });

    const lastRequest = capturedRequests[capturedRequests.length - 1];
    const summaryMessage = lastRequest.messages.find((m) =>
      m.content.startsWith('[前情摘要——更早轮次的概要]'),
    );
    expect(summaryMessage).toBeDefined();
    expect(lastRequest.messages[0]).toEqual({ role: 'user', content: '原始文档内容' });
    // 摘要在初始上下文之后、最近轮次之前。
    const summaryIndex = lastRequest.messages.indexOf(summaryMessage!);
    expect(summaryIndex).toBe(1);
  });
});
