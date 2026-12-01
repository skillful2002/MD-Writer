import { ref, type Ref } from 'vue';
import type { AiModelInfo, AiProviderConfig } from '../services/tauri/ai';
import { aiGetCachedModels, aiListModels } from '../services/tauri/ai';

/** 两个模型列表是否等价：按 id 集合比较（忽略顺序、显示名与重复项）。
 *  用于「远端列表没变就不刷新下拉」，避免打断用户当前选择。 */
export function areModelListsEqual(a: AiModelInfo[], b: AiModelInfo[]): boolean {
  // 先按 id 去重再比较集合：重复项、顺序、显示名差异都不算「变化」。
  const normalize = (list: AiModelInfo[]) =>
    Array.from(new Set(list.map((model) => model.id)))
      .sort()
      .join('\u0000');
  return normalize(a) === normalize(b);
}

/** 同一 Provider 后台同步的最小间隔：反复开合 Dock 时避免请求风暴。 */
export const MODEL_SYNC_MIN_INTERVAL_MS = 30_000;

export interface UseAiModelCatalogOptions {
  /** 读取缓存列表（默认走 `ai_get_cached_models`，测试可注入）。 */
  readCached?: (providerId: string) => Promise<AiModelInfo[]>;
  /** 拉取远端列表（默认走 `ai_list_models`，测试可注入）。 */
  fetchRemote?: (provider: AiProviderConfig) => Promise<AiModelInfo[]>;
  /** 注入时钟（测试用）。 */
  now?: () => number;
}

/** AI 模型目录：AI Dock 的模型下拉数据源。
 *
 *  加载策略是「先缓存、后同步」（stale-while-revalidate）：
 *  1. 先用 `model-cache` 里的列表立即渲染下拉（配置 Provider 时获取过就有，
 *     打开 Dock 秒出完整列表，而不是只有缺省模型一个选项）；
 *  2. 后台再向 Provider 拉一次最新列表；
 *  3. 只有列表**真的变了**才替换下拉；没变化就保持原样，不打断当前选择。
 *
 *  并发与竞态：只允许一个同步在飞；拿到结果时若用户已切到别的 Provider，
 *  结果直接丢弃，避免旧 Provider 的列表覆盖新的。 */
export function useAiModelCatalog(options: UseAiModelCatalogOptions = {}) {
  const readCached = options.readCached ?? ((providerId: string) => aiGetCachedModels(providerId));
  const fetchRemote =
    options.fetchRemote ??
    ((provider: AiProviderConfig) =>
      aiListModels(
        provider.id,
        provider.presetId,
        provider.baseUrl,
        provider.apiKeyRef,
      ));
  const now = options.now ?? (() => Date.now());

  /** 当前 Provider 的完整模型列表。 */
  const models = ref<AiModelInfo[]>([]);
  /** 是否有后台同步在进行（驱动的只是 ↻ 的忙碌态，不影响下拉可用）。 */
  const isSyncing = ref(false);
  /** 手动刷新 / 切换的结果提示；后台静默同步不写这里。 */
  const message = ref<string | null>(null);
  /** 各 Provider 上次成功同步的时间戳（节流用）。 */
  const lastSyncedAt = new Map<string, number>();
  /** 最近一次请求的 Provider id：用于丢弃过期结果。 */
  let activeProviderId = '';

  /** 加载某 Provider 的模型列表（先缓存后同步）。
   *  force=true：忽略节流，并把结果写进 message（↻ 按钮用）。 */
  async function load(
    provider: AiProviderConfig | null,
    opts: { force?: boolean } = {},
  ): Promise<void> {
    const providerId = provider?.id ?? '';
    activeProviderId = providerId;
    if (!provider) {
      models.value = [];
      return;
    }

    // 1) 缓存优先：立即出完整列表。
    const cached = await readCached(providerId);
    if (activeProviderId !== providerId) {
      return; // 期间已切走
    }
    if (cached.length > 0) {
      models.value = cached;
    }

    // 2) 节流判断。
    const last = lastSyncedAt.get(providerId) ?? 0;
    if (!opts.force && now() - last < MODEL_SYNC_MIN_INTERVAL_MS) {
      return;
    }
    if (isSyncing.value) {
      return;
    }

    // 3) 后台同步：只有变化才替换，失败保持缓存列表。
    isSyncing.value = true;
    if (opts.force) {
      message.value = null;
    }
    try {
      const remote = await fetchRemote(provider);
      lastSyncedAt.set(providerId, now());
      if (activeProviderId !== providerId) {
        return;
      }
      if (areModelListsEqual(models.value, remote)) {
        if (opts.force) {
          message.value = `模型列表无变化（${remote.length} 个）`;
        }
        return;
      }
      models.value = remote;
      if (opts.force) {
        message.value = `已更新模型列表（${remote.length} 个）`;
      }
    } catch (error) {
      // 后台同步失败静默（缓存继续可用）；手动刷新才提示。
      if (opts.force) {
        message.value = `拉取模型列表失败：${
          error instanceof Error ? error.message : String(error)
        }`;
      }
    } finally {
      isSyncing.value = false;
    }
  }

  /** 清空（Provider 全部被删除等场景）。 */
  function clear() {
    activeProviderId = '';
    models.value = [];
  }

  return { models: models as Ref<AiModelInfo[]>, isSyncing, message, load, clear };
}
