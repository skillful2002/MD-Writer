import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiModelInfo, AiProviderConfig } from '../../services/tauri/ai';
import { areModelListsEqual, MODEL_SYNC_MIN_INTERVAL_MS, useAiModelCatalog } from '../useAiModelCatalog';

vi.mock('../../services/tauri/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/tauri/ai')>();
  return {
    ...actual,
    aiListModels: vi.fn(),
    aiGetCachedModels: vi.fn(),
  };
});

function provider(id: string, patch: Partial<AiProviderConfig> = {}): AiProviderConfig {
  return {
    id,
    presetId: 'ollama',
    name: `Provider-${id}`,
    baseUrl: 'http://localhost:11434',
    enabled: true,
    defaultModelId: 'llama3',
    advanced: {},
    ...patch,
  };
}

function models(...ids: string[]): AiModelInfo[] {
  return ids.map((id) => ({ id, displayName: `模型 ${id}` }));
}

/** 构造一个可注入依赖的 catalog：readCached / fetchRemote / 时钟都可控。 */
function makeCatalog(options: {
  cached?: AiModelInfo[];
  remote?: AiModelInfo[] | Error;
  now?: () => number;
} = {}) {
  const readCached = vi.fn(async () => options.cached ?? []);
  const fetchRemote = vi.fn(async () => {
    if (options.remote instanceof Error) {
      throw options.remote;
    }
    return options.remote ?? [];
  });
  const catalog = useAiModelCatalog({ readCached, fetchRemote, now: options.now });
  return { catalog, readCached, fetchRemote };
}

/** 让 load() 里的多个 await 全部跑完。 */
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('areModelListsEqual', () => {
  it('ignores order and display names', () => {
    expect(areModelListsEqual(models('a', 'b'), models('b', 'a'))).toBe(true);
  });

  it('detects additions, removals and length changes', () => {
    expect(areModelListsEqual(models('a'), models('a', 'b'))).toBe(false);
    expect(areModelListsEqual(models('a', 'b'), models('a'))).toBe(false);
    expect(areModelListsEqual(models('a'), models('b'))).toBe(false);
  });

  it('treats duplicate ids as one model', () => {
    expect(areModelListsEqual(models('a', 'a'), models('a'))).toBe(true);
  });

  it('treats two empty lists as equal', () => {
    expect(areModelListsEqual([], [])).toBe(true);
  });
});

describe('useAiModelCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the cached list first, then syncs the remote list', async () => {
    // 远端请求挂起，确保能稳定观察到「缓存先渲染」这一刻。
    let resolveRemote: (value: AiModelInfo[]) => void = () => {};
    const readCached = vi.fn(async () => models('llama3', 'qwen3'));
    const fetchRemote = vi.fn(
      () =>
        new Promise<AiModelInfo[]>((resolve) => {
          resolveRemote = resolve;
        }),
    );
    const catalog = useAiModelCatalog({ readCached, fetchRemote });

    // 缓存立即生效：打开面板就能看到 Provider 的全部模型，而不是只有缺省模型。
    const pending = catalog.load(provider('p1'));
    await flush();
    expect(readCached).toHaveBeenCalledWith('p1');
    expect(catalog.models.value.map((m) => m.id)).toEqual(['llama3', 'qwen3']);
    expect(catalog.isSyncing.value).toBe(true);

    // 远端有新增 → 下拉更新为完整列表。
    resolveRemote(models('llama3', 'qwen3', 'mistral'));
    await pending;
    expect(fetchRemote).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }));
    expect(catalog.models.value.map((m) => m.id)).toEqual(['llama3', 'qwen3', 'mistral']);
    expect(catalog.isSyncing.value).toBe(false);
  });

  it('keeps the list untouched when the remote list did not change', async () => {
    const { catalog } = makeCatalog({
      cached: models('llama3', 'qwen3'),
      remote: models('qwen3', 'llama3'),
    });
    await catalog.load(provider('p1'));

    // 顺序不同但集合相同：视为无变化，不替换（保持原数组引用，下拉不闪）。
    const before = catalog.models.value;
    await catalog.load(provider('p1'), { force: true });
    expect(catalog.models.value).toBe(before);
    expect(catalog.models.value.map((m) => m.id)).toEqual(['llama3', 'qwen3']);
    expect(catalog.message.value).toContain('无变化');
  });

  it('falls back to the remote list when there is no cache yet', async () => {
    const { catalog } = makeCatalog({ cached: [], remote: models('a', 'b') });

    await catalog.load(provider('p1'));

    expect(catalog.models.value.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('keeps the cached list when the background sync fails', async () => {
    const { catalog } = makeCatalog({
      cached: models('llama3'),
      remote: new Error('network down'),
    });

    await catalog.load(provider('p1'));

    // 后台失败静默：缓存列表继续可用，且不弹错误提示。
    expect(catalog.models.value.map((m) => m.id)).toEqual(['llama3']);
    expect(catalog.message.value).toBeNull();
    expect(catalog.isSyncing.value).toBe(false);
  });

  it('reports sync failure only when forced (manual refresh)', async () => {
    const { catalog } = makeCatalog({
      cached: models('llama3'),
      remote: new Error('network down'),
    });

    await catalog.load(provider('p1'), { force: true });

    expect(catalog.models.value.map((m) => m.id)).toEqual(['llama3']);
    expect(catalog.message.value).toContain('network down');
  });

  it('does not sync the same provider again within the throttle window', async () => {
    let clock = 1_000_000;
    const { catalog, fetchRemote } = makeCatalog({
      cached: models('a'),
      remote: models('a'),
      now: () => clock,
    });

    await catalog.load(provider('p1'));
    expect(fetchRemote).toHaveBeenCalledTimes(1);

    // 窗口内再次打开：只读缓存，不再请求远端。
    clock += MODEL_SYNC_MIN_INTERVAL_MS - 1;
    await catalog.load(provider('p1'));
    expect(fetchRemote).toHaveBeenCalledTimes(1);

    // 超过窗口 → 允许再同步一次。
    clock += MODEL_SYNC_MIN_INTERVAL_MS;
    await catalog.load(provider('p1'));
    expect(fetchRemote).toHaveBeenCalledTimes(2);
  });

  it('always syncs when forced, ignoring the throttle', async () => {
    // 时钟固定不动：若仍走节流路径，第二次 load 不会发请求。
    const { catalog, fetchRemote } = makeCatalog({
      cached: models('a'),
      remote: models('a'),
      now: () => 1_000_000,
    });

    await catalog.load(provider('p1'));
    await catalog.load(provider('p1'), { force: true });

    expect(fetchRemote).toHaveBeenCalledTimes(2);
  });

  it('drops a stale response after the user switched provider', async () => {
    let resolveFirst: (value: AiModelInfo[]) => void = () => {};
    const readCached = vi.fn(async (providerId: string) =>
      providerId === 'p1'
        ? new Promise<AiModelInfo[]>((resolve) => {
            resolveFirst = resolve;
          })
        : models('other-model'),
    );
    const fetchRemote = vi.fn(async (p: AiProviderConfig) =>
      p.id === 'p1' ? models('stale-model') : models('other-model'),
    );
    const catalog = useAiModelCatalog({ readCached, fetchRemote });

    // p1 的缓存读取挂起，用户此时切到 p2。
    const pendingFirst = catalog.load(provider('p1'));
    const pendingSecond = catalog.load(provider('p2'));
    await pendingSecond;

    // p2 已生效。
    expect(catalog.models.value.map((m) => m.id)).toEqual(['other-model']);

    // 迟到的 p1 结果不应覆盖 p2。
    resolveFirst(models('stale-model'));
    await pendingFirst;
    expect(catalog.models.value.map((m) => m.id)).toEqual(['other-model']);
  });

  it('clears the list when there is no provider', async () => {
    const { catalog } = makeCatalog({ cached: models('a'), remote: models('a') });
    await catalog.load(provider('p1'));
    expect(catalog.models.value).toHaveLength(1);

    await catalog.load(null);

    expect(catalog.models.value).toEqual([]);
  });

  it('clear() empties the list', async () => {
    const { catalog } = makeCatalog({ cached: models('a'), remote: models('a') });
    await catalog.load(provider('p1'));

    catalog.clear();

    expect(catalog.models.value).toEqual([]);
  });

  it('reads the full list per provider, not just the default model', async () => {
    const readCached = vi.fn(async (providerId: string) =>
      providerId === 'p1' ? models('llama3', 'qwen3', 'mistral') : [],
    );
    // 远端返回同一批模型（无变化），下拉内容保持缓存的完整列表。
    const catalog = useAiModelCatalog({
      readCached,
      fetchRemote: vi.fn(async () => models('llama3', 'qwen3', 'mistral')),
    });

    await catalog.load(provider('p1', { defaultModelId: 'llama3' }));

    // 缺省模型是 llama3，但下拉必须包含 Provider 提供的全部模型。
    expect(catalog.models.value.map((m) => m.id)).toEqual(['llama3', 'qwen3', 'mistral']);
  });
});
