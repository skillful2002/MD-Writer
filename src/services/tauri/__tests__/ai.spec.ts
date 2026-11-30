import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TAURI_COMMANDS } from '../command-names';
import type { AiStreamEvent } from '../ai';

const mocks = vi.hoisted(() => {
  return {
    invokeCommand: vi.fn(),
    // 模拟真实 Channel 的消息分发入口（transformCallback 注册的 raw 回调）。
    // 真实 Channel 会把消息按 index 排序后调用用户 onmessage；
    // 测试里简化为直接转发到 latest 实例的 onmessage。
    dispatchMessage: null as ((raw: unknown) => void) | null,
    channelInstance: null as unknown,
  };
});

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tauri-apps/api/core')>();
  return {
    ...actual,
    Channel: class {
      #handler: ((response: unknown) => void) | null = null;
      id = 42;
      constructor(onmessage?: (response: unknown) => void) {
        this.#handler = onmessage ?? null;
        // 模拟真实 Channel：构造时向 transformCallback 注册原始消息回调。
        mocks.dispatchMessage = (raw: unknown) => {
          const message = (raw as { message?: unknown }).message ?? raw;
          this.#handler?.(message);
        };
        mocks.channelInstance = this;
      }
      set onmessage(handler: (response: unknown) => void) {
        this.#handler = handler;
      }
      get onmessage(): ((response: unknown) => void) | null {
        return this.#handler;
      }
    },
  };
});

vi.mock('../client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../client')>();
  return {
    ...actual,
    invokeCommand: mocks.invokeCommand,
  };
});

describe('tauri ai service', () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
    mocks.dispatchMessage = null;
    mocks.channelInstance = null;
  });

  it('sends ai_chat with a channel and returns the result', async () => {
    const result = {
      requestId: 'req-1',
      status: 'completed',
      usage: { totalTokens: 42 },
    };
    mocks.invokeCommand.mockResolvedValueOnce(result);

    const { aiChat } = await import('../ai');
    const events: AiStreamEvent[] = [];
    const request = {
      requestId: 'req-1',
      providerId: 'ollama',
      modelId: 'llama3',
      feature: 'selectionRewrite',
      messages: [{ role: 'user', content: '润色这段话' }],
    };

    await expect(aiChat(request, { onEvent: (event) => events.push(event) })).resolves.toBe(
      result,
    );

    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.aiChat, {
      request,
      onEvent: mocks.channelInstance,
    });
    // Channel 未收到任何事件时回调列表为空（回调接线由 onmessage 赋值完成）。
    expect(events).toEqual([]);
  });

  it('routes stream events through the channel onmessage handler', async () => {
    mocks.invokeCommand.mockResolvedValueOnce({ requestId: 'req-2', status: 'completed' });

    const { aiChat } = await import('../ai');
    const events: AiStreamEvent[] = [];
    const promise = aiChat(
      {
        requestId: 'req-2',
        providerId: 'ollama',
        modelId: 'llama3',
        feature: 'translate',
        messages: [],
      },
      { onEvent: (event) => events.push(event) },
    );

    const delta: AiStreamEvent = { type: 'delta', requestId: 'req-2', contentDelta: '你好' };
    const usage: AiStreamEvent = {
      type: 'usage',
      requestId: 'req-2',
      usage: { totalTokens: 10, estimated: true },
    };
    const done: AiStreamEvent = { type: 'done', requestId: 'req-2' };

    // 模拟 Rust 端逐条推送（真实 Channel 按 index 排序后分发 message）。
    mocks.dispatchMessage?.({ index: 0, message: delta });
    mocks.dispatchMessage?.({ index: 1, message: usage });
    mocks.dispatchMessage?.({ index: 2, message: done });

    await promise;
    expect(events).toEqual([delta, usage, done]);
  });

  it('propagates structured command-level errors', async () => {
    const error = { code: 'validation_error', message: 'requestId 不能为空' };
    mocks.invokeCommand.mockRejectedValueOnce(error);

    const { aiChat } = await import('../ai');

    await expect(
      aiChat(
        {
          requestId: '',
          providerId: 'ollama',
          modelId: 'llama3',
          feature: 'rewrite',
          messages: [],
        },
        { onEvent: () => undefined },
      ),
    ).rejects.toEqual(error);
  });

  it('cancels a chat through ai_cancel_chat', async () => {
    mocks.invokeCommand.mockResolvedValueOnce(true);

    const { aiCancelChat } = await import('../ai');

    await expect(aiCancelChat('req-3')).resolves.toBe(true);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.aiCancelChat, {
      requestId: 'req-3',
    });
  });

  it('checks config through ai_check_config', async () => {
    const check = { ok: false, message: '配置目录尚未初始化' };
    mocks.invokeCommand.mockResolvedValueOnce(check);

    const { aiCheckConfig } = await import('../ai');

    await expect(aiCheckConfig()).resolves.toBe(check);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.aiCheckConfig);
  });

  it('lists models through ai_list_models', async () => {
    const models = [{ id: 'llama3', displayName: 'Llama 3' }];
    mocks.invokeCommand.mockResolvedValueOnce(models);

    const { aiListModels } = await import('../ai');

    await expect(aiListModels('ollama', 'http://localhost:11434')).resolves.toBe(models);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.aiListModels, {
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434',
    });
  });
});
