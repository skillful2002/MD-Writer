import { defineStore } from 'pinia';
import {
  aiListProviderPresets,
  readAiConfig,
  writeAiConfig,
  type AiAdvancedParams,
  type AiConfigFile,
  type AiProviderConfig,
  type AiProviderPreset,
} from '../services/tauri/ai';
import { normalizeTauriError } from '../services/tauri/client';
import { DEFAULT_AI_GLOBAL_CONFIG } from './ai-defaults';

/** 把任意错误归一化为可读文本（结构化 TauriAppError → message）。 */
function errorToText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return normalizeTauriError(error).message;
  }
  // 结构化对象 { code, message } 等：取 message 字段而不是 String(error)。
  const normalized = normalizeTauriError(error);
  return normalized.message;
}

/** AI 配置 store：跨组件共享 Provider 配置与预设。
 *  持久化走 Rust 命令（~/.md-writer/ai-config.json），本 store 不做写盘节流。 */
export const useAiConfigStore = defineStore('aiConfig', {
  state: () => ({
    config: {
      configVersion: 1,
      global: { ...DEFAULT_AI_GLOBAL_CONFIG },
      providers: [],
    } as AiConfigFile,
    presets: [] as AiProviderPreset[],
    isLoaded: false,
    isSaving: false,
    lastError: null as string | null,
  }),

  getters: {
    enabledProviders: (state): AiProviderConfig[] =>
      state.config.providers.filter((provider) => provider.enabled),
    providerById: (state) => (id: string): AiProviderConfig | undefined =>
      state.config.providers.find((provider) => provider.id === id),
    presetById: (state) => (presetId: string): AiProviderPreset | undefined =>
      state.presets.find((preset) => preset.presetId === presetId),
  },

  actions: {
    async load() {
      try {
        const [config, presets] = await Promise.all([
          readAiConfig(),
          aiListProviderPresets(),
        ]);
        this.config = config;
        this.presets = presets;
        this.lastError = null;
      } catch (error) {
        console.error('[AiConfig] 加载 AI 配置失败:', error);
        this.lastError = errorToText(error);
      }
      this.isLoaded = true;
    },

    /** 整体保存（Rust 端校验）。失败时不覆盖本地状态。 */
    async save() {
      this.isSaving = true;
      try {
        this.config = await writeAiConfig(this.config);
        this.lastError = null;
      } catch (error) {
        console.error('[AiConfig] 保存 AI 配置失败:', error);
        this.lastError = errorToText(error);
        throw error;
      } finally {
        this.isSaving = false;
      }
    },

    /** 由预设创建新 Provider（name/baseUrl 取预设默认，均可改）。 */
    addProviderFromPreset(presetId: string, id: string) {
      const preset = this.presets.find((p) => p.presetId === presetId);
      if (!preset) {
        return;
      }
      this.config.providers.push({
        id,
        presetId: preset.presetId,
        name: preset.displayName,
        baseUrl: preset.defaultBaseUrl,
        enabled: false,
        advanced: {},
      });
    },

    updateProvider(id: string, patch: Partial<AiProviderConfig>) {
      const provider = this.config.providers.find((p) => p.id === id);
      if (provider) {
        Object.assign(provider, patch);
      }
    },

    updateProviderAdvanced(id: string, patch: Partial<AiAdvancedParams>) {
      const provider = this.config.providers.find((p) => p.id === id);
      if (provider) {
        provider.advanced = { ...provider.advanced, ...patch };
      }
    },

    removeProvider(id: string) {
      this.config.providers = this.config.providers.filter((p) => p.id !== id);
    },

    updateGlobal(patch: Partial<AiConfigFile['global']>) {
      this.config.global = { ...this.config.global, ...patch };
    },
  },
});
