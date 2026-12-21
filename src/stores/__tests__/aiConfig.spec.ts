import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { DEFAULT_AI_GLOBAL_CONFIG } from '../ai-defaults';
import type { AiConfigFile, AiProviderPreset } from '../../services/tauri/ai';

const mocks = vi.hoisted(() => ({
  readAiConfig: vi.fn(),
  writeAiConfig: vi.fn(),
  aiListProviderPresets: vi.fn(),
}));

vi.mock('../../services/tauri/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/tauri/ai')>();
  return {
    ...actual,
    readAiConfig: mocks.readAiConfig,
    writeAiConfig: mocks.writeAiConfig,
    aiListProviderPresets: mocks.aiListProviderPresets,
  };
});

const PRESETS: AiProviderPreset[] = [
  {
    presetId: 'ollama',
    displayName: 'Ollama（本地）',
    protocol: 'ollama',
    defaultBaseUrl: 'http://localhost:11434',
    requiresApiKey: false,
  },
  {
    presetId: 'custom',
    displayName: '自定义',
    protocol: 'openAiCompatible',
    defaultBaseUrl: '',
    requiresApiKey: true,
  },
];

function emptyConfig(): AiConfigFile {
  return {
    configVersion: 1,
    global: { ...DEFAULT_AI_GLOBAL_CONFIG, enabled: true },
    providers: [],
  };
}

describe('aiConfig store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.readAiConfig.mockReset();
    mocks.writeAiConfig.mockReset();
    mocks.aiListProviderPresets.mockReset();
    mocks.aiListProviderPresets.mockResolvedValue(PRESETS);
  });

  it('loads config and presets from the service', async () => {
    const config = emptyConfig();
    mocks.readAiConfig.mockResolvedValueOnce(config);

    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();

    await store.load();

    expect(store.config).toEqual(config);
    expect(store.presets).toEqual(PRESETS);
    expect(store.isLoaded).toBe(true);
    expect(store.lastError).toBeNull();
  });

  it('keeps default config when load fails', async () => {
    mocks.readAiConfig.mockRejectedValueOnce(new Error('io_error'));

    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();

    await store.load();

    expect(store.isLoaded).toBe(true);
    expect(store.lastError).toBe('io_error');
    expect(store.config.global.historyRounds).toBe(10);
  });

  it('adds provider from preset with preset defaults', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    store.presets = PRESETS;

    store.addProviderFromPreset('ollama', 'p1');

    expect(store.config.providers).toHaveLength(1);
    const provider = store.config.providers[0];
    expect(provider.id).toBe('p1');
    expect(provider.presetId).toBe('ollama');
    expect(provider.baseUrl).toBe('http://localhost:11434');
    expect(provider.name).toBe('Ollama（本地）');
    expect(provider.enabled).toBe(false);
  });

  it('updates provider fields and advanced params without clobbering', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    store.presets = PRESETS;
    store.addProviderFromPreset('ollama', 'p1');
    store.updateProvider('p1', { enabled: true, defaultModelId: 'llama3' });
    store.updateProviderAdvanced('p1', { temperature: 0.5 });

    const provider = store.config.providers[0];
    expect(provider.enabled).toBe(true);
    expect(provider.defaultModelId).toBe('llama3');
    expect(provider.advanced.temperature).toBe(0.5);
    // 未 patch 的字段保留
    expect(provider.baseUrl).toBe('http://localhost:11434');
  });

  it('removes provider by id', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    store.presets = PRESETS;
    store.addProviderFromPreset('ollama', 'p1');
    store.addProviderFromPreset('custom', 'p2');

    store.removeProvider('p1');

    expect(store.config.providers.map((p) => p.id)).toEqual(['p2']);
  });

  it('saves through service and refreshes state with validated result', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    // 初始状态即默认值（总开关关闭），与写回结果保持一致，便于整体比对。
    store.addProviderFromPreset('ollama', 'p1');
    const saved = emptyConfig();
    saved.global = { ...store.config.global };
    saved.providers = store.config.providers;
    mocks.writeAiConfig.mockResolvedValueOnce(saved);

    await store.save();

    expect(mocks.writeAiConfig).toHaveBeenCalledWith(store.config);
    expect(store.lastError).toBeNull();
    expect(store.isSaving).toBe(false);
  });

  it('records save error and rethrows', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    mocks.writeAiConfig.mockRejectedValueOnce(new Error('validation_error'));

    await expect(store.save()).rejects.toThrow('validation_error');
    expect(store.lastError).toBe('validation_error');
    expect(store.isSaving).toBe(false);
  });

  it('filters enabled providers', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    store.presets = PRESETS;
    store.addProviderFromPreset('ollama', 'p1');
    store.addProviderFromPreset('custom', 'p2');
    store.updateProvider('p2', { enabled: true });

    expect(store.enabledProviders.map((p) => p.id)).toEqual(['p2']);
  });

  it('records and clears the last completion error', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();

    store.setCompletionError('补全请求失败');
    expect(store.lastCompletionError).toBe('补全请求失败');
    store.setCompletionError(null);
    expect(store.lastCompletionError).toBeNull();
  });

  it('updates global config without losing other fields', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();

    store.updateGlobal({ historyRounds: 20 });

    expect(store.config.global.historyRounds).toBe(20);
    expect(store.config.global.sessionRetentionDays).toBe(30);
  });
});

describe('aiConfig default provider', () => {
  // 每个用例一个全新的 Pinia，避免上一个用例的 Provider 残留导致断言错位。
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  function seedTwoReady(store: ReturnType<typeof import('../aiConfig')['useAiConfigStore']>) {
    store.presets = PRESETS;
    store.addProviderFromPreset('ollama', 'p1');
    store.addProviderFromPreset('ollama', 'p2');
    store.updateProvider('p1', { enabled: true, defaultModelId: 'llama3' });
    store.updateProvider('p2', { enabled: true, defaultModelId: 'qwen3' });
  }

  it('falls back to the first ready provider when no default is set', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedTwoReady(store);

    expect(store.config.global.defaultProviderId).toBeUndefined();
    expect(store.activeProvider?.id).toBe('p1');
    expect(store.isDefaultProvider('p1')).toBe(false);
  });

  it('uses the explicitly designated default provider', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedTwoReady(store);

    store.setDefaultProvider('p2');

    expect(store.config.global.defaultProviderId).toBe('p2');
    expect(store.activeProvider?.id).toBe('p2');
    expect(store.isDefaultProvider('p2')).toBe(true);
    expect(store.isDefaultProvider('p1')).toBe(false);
  });

  it('clears the default when designating null', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedTwoReady(store);
    store.setDefaultProvider('p2');

    store.setDefaultProvider(null);

    expect(store.config.global.defaultProviderId).toBeUndefined();
    expect(store.activeProvider?.id).toBe('p1');
  });

  it('removing the default provider clears the marker and falls back', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedTwoReady(store);
    store.setDefaultProvider('p2');

    store.removeProvider('p2');

    expect(store.config.global.defaultProviderId).toBeUndefined();
    expect(store.activeProvider?.id).toBe('p1');
    expect(store.config.providers.map((p) => p.id)).toEqual(['p1']);
  });

  it('falls back when the designated provider stops being ready', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedTwoReady(store);
    store.setDefaultProvider('p2');

    // 清空默认模型 → 不再是 readyProvider，标记保留但不再生效。
    store.updateProvider('p2', { defaultModelId: '' });

    expect(store.config.global.defaultProviderId).toBe('p2');
    expect(store.activeProvider?.id).toBe('p1');
  });

  it('removing a non-default provider keeps the marker', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedTwoReady(store);
    store.setDefaultProvider('p2');

    store.removeProvider('p1');

    expect(store.config.global.defaultProviderId).toBe('p2');
    expect(store.activeProvider?.id).toBe('p2');
  });
});

describe('aiConfig availability gating', () => {
  // 独立 Pinia：嵌套的 describe 不会共享上一个 describe 的 beforeEach。
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  function seedProvider(
    store: ReturnType<typeof import('../aiConfig')['useAiConfigStore']>,
    patch: Record<string, unknown>,
  ) {
    store.presets = PRESETS;
    store.addProviderFromPreset('ollama', 'p1');
    store.updateProvider('p1', patch as never);
  }

  /** 构造一个可用的 Provider（缺省即「已启用 + 有默认模型」）。 */
  function provider(patch: Record<string, unknown> = {}) {
    return {
      id: 'p1',
      presetId: 'ollama',
      name: 'Ollama',
      baseUrl: 'http://localhost:11434',
      enabled: true,
      defaultModelId: 'llama3',
      advanced: {},
      ...patch,
    };
  }

  it('is usable only when the master switch is on and a model is configured', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();

    // 首次运行默认关闭 → 不可用。
    expect(store.config.global.enabled).toBe(false);
    expect(store.isAiUsable).toBe(false);

    store.updateGlobal({ enabled: true });

    // 已启用但没选默认模型：仍不可用（否则发起会话会拿空 modelId）。
    seedProvider(store, { enabled: true });
    expect(store.readyProviders).toHaveLength(0);
    expect(store.isAiUsable).toBe(false);
    expect(store.aiUnavailableReason).toContain('默认模型');

    // 选了默认模型 → 可用。
    store.updateProvider('p1', { defaultModelId: 'llama3' });
    expect(store.isAiUsable).toBe(true);
    expect(store.aiUnavailableReason).toBeNull();
  });

  it('is off by default on a fresh install', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();

    expect(store.config.global.enabled).toBe(false);
    expect(store.aiUnavailableReason).toContain('设置');
  });

  it('disables AI when the global switch is off even with a ready provider', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    store.updateGlobal({ enabled: true });
    seedProvider(store, { enabled: true, defaultModelId: 'llama3' });
    expect(store.isAiUsable).toBe(true);

    store.updateGlobal({ enabled: false });

    expect(store.isAiUsable).toBe(false);
    expect(store.aiUnavailableReason).toContain('设置');
    // Provider 配置本身保留，重新开启即可用。
    expect(store.readyProviders).toHaveLength(1);
    store.updateGlobal({ enabled: true });
    expect(store.isAiUsable).toBe(true);
  });

  it('treats a blank model id as not configured', async () => {
    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    seedProvider(store, { enabled: true, defaultModelId: '   ' });

    expect(store.isAiUsable).toBe(false);
  });

  it('fills completion defaults and maps legacy autoTrigger', async () => {
    const legacy = {
      configVersion: 1,
      global: {
        enabled: true,
        autoTrigger: true,
        historyRounds: 10,
        sessionRetentionDays: 30,
        perRequestTokenBudget: 8192,
        dailyWarningTokenBudget: 200000,
        monthlyWarningTokenBudget: 2000000,
      },
      providers: [provider({ enabled: true, defaultModelId: 'llama3' })],
    } as unknown as AiConfigFile;
    mocks.readAiConfig.mockResolvedValueOnce(legacy);

    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    await store.load();

    expect(store.config.global.completion).toEqual({
      enabled: false,
      scope: 'code',
      trigger: 'auto',
      debounceMs: 800,
      contextChars: 4000,
      timeoutMs: 8000,
    });
    expect(store.isCompletionUsable).toBe(false);
    store.updateGlobal({
      completion: { ...store.config.global.completion, enabled: true },
    });
    expect(store.isCompletionUsable).toBe(true);
  });

  it('treats an old config without global.enabled as enabled', async () => {
    // 回归：升级前写下的 ai-config.json 没有 enabled 字段，
    // 若不补齐会被当成「已关闭」，AI 入口整片禁用。
    const legacy = {
      configVersion: 1,
      global: {
        autoTrigger: false,
        historyRounds: 10,
        sessionRetentionDays: 30,
        perRequestTokenBudget: 8192,
        dailyWarningTokenBudget: 200000,
        monthlyWarningTokenBudget: 2000000,
      },
      providers: [provider({ enabled: true, defaultModelId: 'qwen3' })],
    } as unknown as AiConfigFile;
    mocks.readAiConfig.mockResolvedValueOnce(legacy);

    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    await store.load();

    // load 归一化后应补成 true，且入口可用。
    expect(store.config.global.enabled).toBe(true);
    expect(store.isAiUsable).toBe(true);
    expect(store.aiUnavailableReason).toBeNull();
  });

  it('keeps explicitly disabled configs disabled after load', async () => {
    const config = emptyConfig();
    config.global = { ...config.global, enabled: false };
    config.providers = [provider({ enabled: true, defaultModelId: 'llama3' })];
    mocks.readAiConfig.mockResolvedValueOnce(config);

    const { useAiConfigStore } = await import('../aiConfig');
    const store = useAiConfigStore();
    await store.load();

    expect(store.isAiUsable).toBe(false);
    expect(store.aiUnavailableReason).toContain('设置');
  });
});
