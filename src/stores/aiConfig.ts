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
import { DEFAULT_AI_COMPLETION_CONFIG, DEFAULT_AI_GLOBAL_CONFIG } from './ai-defaults';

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

/** 补齐配置缺失字段。
 *  旧版本 ai-config.json 没有 `global.enabled`（Rust 结构也是后加的），
 *  读回来是 undefined。若直接参与布尔判定会被当作「已关闭」，
 *  导致升级后 AI 入口凭空禁用。这里与 Rust 端字段级
 *  `#[serde(default = "default_enabled_for_legacy")]` 保持一致：
 *  **缺失**视为启用（兼容旧配置），而显式 false 就是关闭（首次运行默认关闭）。 */
function normalizeConfig(config: AiConfigFile): AiConfigFile {
  return {
    ...config,
    global: {
      ...DEFAULT_AI_GLOBAL_CONFIG,
      ...config.global,
      // 注意用 ?? 而不是 !== false：首次运行的默认值就是 false，不能被改写。
      enabled: config.global?.enabled ?? true,
      // 旧配置没有 completion 时按默认值补齐；旧 autoTrigger 映射到 trigger。
      completion: config.global?.completion
        ? { ...DEFAULT_AI_COMPLETION_CONFIG, ...config.global.completion }
        : {
            ...DEFAULT_AI_COMPLETION_CONFIG,
            trigger: config.global?.autoTrigger ? 'auto' : 'manual',
          },
    },
  };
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
    /** 最近一次补全失败原因（仅设置面板展示，输入过程保持静默）。 */
    lastCompletionError: null as string | null,
  }),

  getters: {
    enabledProviders: (state): AiProviderConfig[] =>
      state.config.providers.filter((provider) => provider.enabled),
    /** 已启用且配置了缺省模型的 Provider（可直接发起会话的那些）。 */
    readyProviders: (state): AiProviderConfig[] =>
      state.config.providers.filter(
        (provider) => provider.enabled && Boolean(provider.defaultModelId?.trim()),
      ),
    /** 当前生效的 Provider：用户显式「设为默认」的那个可用 Provider；
     *  其未设置/已不可用（被删除、停用或未选模型）时回退到第一个可用的。 */
    activeProvider(): AiProviderConfig | null {
      const defaultId = this.config.global?.defaultProviderId?.trim();
      if (defaultId) {
        const explicit = this.readyProviders.find((provider) => provider.id === defaultId);
        if (explicit) {
          return explicit;
        }
      }
      return this.readyProviders[0] ?? null;
    },
    /** 判断某 Provider 是否是用户显式设定的默认（只看配置，不看是否可用）。 */
    isDefaultProvider:
      (state) =>
      (id: string): boolean =>
        (state.config.global?.defaultProviderId ?? '').trim() === id,
    /** AI 功能当前是否可用：总开关打开 + 存在可用的 Provider。
     *  悬浮菜单等入口据此决定禁用，避免「点了没反应」。
     *  注意用 `!== false` 而不是直接取布尔值：旧配置缺该字段时为 undefined，
     *  语义是「未关闭」而不是「已关闭」。 */
    isAiUsable(): boolean {
      return this.config.global?.enabled !== false && this.readyProviders.length > 0;
    },
    /** 自动补全是否可用：AI 可用 + 补全开关开启 + 触发方式非 off。 */
    isCompletionUsable(): boolean {
      return (
        this.isAiUsable &&
        this.config.global?.completion?.enabled === true &&
        this.config.global.completion.trigger !== 'off'
      );
    },
    /** 不可用原因（可用时返回 null），供入口显示悬停提示。 */
    aiUnavailableReason(): string | null {
      if (this.config.global?.enabled === false) {
        return 'AI 功能已在设置中关闭，请前往「设置 → AI」启用';
      }
      if (this.readyProviders.length === 0) {
        return 'AI 未配置：请在「设置 → AI」启用 Provider 并选择默认模型';
      }
      return null;
    },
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
        this.config = normalizeConfig(config);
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
      // 删掉的正是默认 Provider 时清空标记，getter 会自动回退到第一个可用项，
      // 避免配置里残留一个指向不存在 Provider 的 id。
      if (this.isDefaultProvider(id)) {
        this.config.global = { ...this.config.global, defaultProviderId: undefined };
      }
    },

    /** 「设为默认」：显式指定会话默认使用的 Provider（需保存后生效）。
     *  传 null/空串表示取消显式默认，回到「第一个可用 Provider」的隐式规则。 */
    setDefaultProvider(id: string | null) {
      this.config.global = {
        ...this.config.global,
        defaultProviderId: id?.trim() ? id.trim() : undefined,
      };
    },

    updateGlobal(patch: Partial<AiConfigFile['global']>) {
      this.config.global = { ...this.config.global, ...patch };
    },

    /** 补全失败只记录最近原因，不弹窗、不打断输入。 */
    setCompletionError(message: string | null) {
      this.lastCompletionError = message;
    },
  },
});
