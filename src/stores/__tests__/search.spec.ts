import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { SearchFileResult, SearchResponse } from '../../services/tauri/search';

const searchWorkspaceMock = vi.fn();
const cancelSearchMock = vi.fn();

vi.mock('../../services/tauri/search', () => ({
  searchWorkspace: (...args: unknown[]) => searchWorkspaceMock(...args),
  cancelSearch: (...args: unknown[]) => cancelSearchMock(...args),
}));

import {
  MIN_SEARCH_QUERY_LENGTH,
  SEARCH_DEBOUNCE_MS,
  useSearchStore,
} from '../search';

function makeResponse(files: SearchFileResult[], patch: Partial<SearchResponse> = {}): SearchResponse {
  return {
    files,
    totalMatches: files.reduce((sum, file) => sum + file.matches.length, 0),
    totalFiles: files.length,
    scannedFiles: files.length,
    truncated: false,
    cancelled: false,
    elapsedMs: 12,
    skippedBinary: 0,
    skippedLarge: 0,
    overridesDropped: 0,
    ...patch,
  };
}

function fileResult(path: string, lines: number[], fromBuffer = false): SearchFileResult {
  const fileName = path.split('/').pop() ?? path;
  return {
    path,
    relativePath: path.replace('/ws/', ''),
    fileName,
    matchCount: lines.length,
    fromBuffer,
    matches: lines.map((line) => ({
      line,
      column: 1,
      matchStart: 0,
      matchLen: 3,
      lineText: 'hello world',
      truncated: false,
    })),
  };
}

function setup() {
  setActivePinia(createPinia());
  searchWorkspaceMock.mockReset();
  cancelSearchMock.mockReset();
  cancelSearchMock.mockResolvedValue(true);
  return useSearchStore();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('search store：查询与防抖', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('少于最小长度时清空结果且不发起请求', async () => {
    const store = setup();
    store.setQuery('a'.repeat(MIN_SEARCH_QUERY_LENGTH - 1));
    store.schedule('/ws', []);

    await store.executeNow('/ws');

    expect(searchWorkspaceMock).not.toHaveBeenCalled();
    expect(store.status).toBe('idle');
    expect(store.files).toHaveLength(0);
  });

  it('schedule 走防抖，定时器到点才真正请求', async () => {
    vi.useFakeTimers();
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(makeResponse([fileResult('/ws/a.md', [1])]));

    store.setQuery('hello');
    store.schedule('/ws', []);
    expect(searchWorkspaceMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 10);
    expect(searchWorkspaceMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(20);
    expect(searchWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(store.files).toHaveLength(1);
    expect(store.status).toBe('done');
    vi.useRealTimers();
  });

  it('成功结果写入分组、统计并自动选中首条', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(
      makeResponse([fileResult('/ws/a.md', [3, 9]), fileResult('/ws/b.md', [1], true)], {
        truncated: true,
        skippedLarge: 2,
      }),
    );

    store.setQuery('hello');
    await store.executeNow('/ws', [{ path: '/ws/b.md', content: 'hello' }]);

    expect(store.stats.totalMatches).toBe(3);
    expect(store.stats.totalFiles).toBe(2);
    expect(store.stats.truncated).toBe(true);
    expect(store.stats.skippedLarge).toBe(2);
    expect(store.activeKey).toBe('/ws/a.md#3#0');
    expect(store.files[1].fromBuffer).toBe(true);
    // 传给后端的选项与未保存内容
    expect(searchWorkspaceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootPath: '/ws',
        query: 'hello',
        bufferOverrides: [{ path: '/ws/b.md', content: 'hello' }],
      }),
    );
  });

  it('过期响应被丢弃，只保留最新请求的结果', async () => {
    const store = setup();
    const first = deferred<SearchResponse>();
    const second = deferred<SearchResponse>();
    searchWorkspaceMock
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    store.setQuery('hello');
    void store.executeNow('/ws');
    await Promise.resolve();
    void store.executeNow('/ws');
    await Promise.resolve();

    second.resolve(makeResponse([fileResult('/ws/b.md', [2])]));
    await Promise.resolve();
    await Promise.resolve();
    expect(store.files[0]?.fileName).toBe('b.md');

    first.resolve(makeResponse([fileResult('/ws/a.md', [1])]));
    await Promise.resolve();
    await Promise.resolve();
    expect(store.files[0]?.fileName).toBe('b.md');
  });

  it('后端返回 cancelled 时不写入结果', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(
      makeResponse([fileResult('/ws/a.md', [1])], { cancelled: true }),
    );

    store.setQuery('hello');
    await store.executeNow('/ws');

    expect(store.files).toHaveLength(0);
    expect(store.status).toBe('idle');
  });

  it('请求失败进入错误态并清空结果', async () => {
    const store = setup();
    searchWorkspaceMock.mockRejectedValue({ code: 'validation_error', message: '正则表达式无效: (' });

    store.setQuery('(abc');
    await store.executeNow('/ws');

    expect(store.status).toBe('error');
    expect(store.error).toContain('正则表达式无效');
    expect(store.files).toHaveLength(0);
  });

  it('选项切换只更新自身状态，搜索由调用方触发', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(makeResponse([]));

    store.setQuery('hello');
    await store.executeNow('/ws', []);
    searchWorkspaceMock.mockClear();

    store.setOption('caseSensitive', true);
    await Promise.resolve();

    // store 不知道当前根目录与未保存内容，因此不自行发起请求
    expect(searchWorkspaceMock).not.toHaveBeenCalled();
    expect(store.caseSensitive).toBe(true);

    await store.executeNow('/ws', []);
    expect(searchWorkspaceMock.mock.calls[0][0]).toMatchObject({ caseSensitive: true });
  });
});

describe('search store：分组折叠与导航', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('折叠分组后可见命中减少，导航跳过折叠项', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(
      makeResponse([fileResult('/ws/a.md', [1, 5]), fileResult('/ws/b.md', [2])]),
    );

    store.setQuery('hello');
    await store.executeNow('/ws');
    expect(store.visibleMatches).toHaveLength(3);

    store.toggleCollapsed('/ws/a.md');
    expect(store.visibleMatches).toHaveLength(1);
    expect(store.visibleMatches[0].fileName).toBe('b.md');

    store.setActiveByKey(store.visibleMatches[0].key);
    store.moveActive(1);
    // 只剩一项时回绕到自身
    expect(store.activeIndex).toBe(0);
    expect(store.activeMatch?.fileName).toBe('b.md');
  });

  it('moveActive 跨文件回绕', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(
      makeResponse([fileResult('/ws/a.md', [1]), fileResult('/ws/b.md', [2])]),
    );

    store.setQuery('hello');
    await store.executeNow('/ws');

    expect(store.activeMatch?.fileName).toBe('a.md');
    store.moveActive(1);
    expect(store.activeMatch?.fileName).toBe('b.md');
    store.moveActive(1);
    expect(store.activeMatch?.fileName).toBe('a.md');
    store.moveActive(-1);
    expect(store.activeMatch?.fileName).toBe('b.md');
  });

  it('重搜时保留仍存在分组的折叠状态', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(
      makeResponse([fileResult('/ws/a.md', [1]), fileResult('/ws/b.md', [2])]),
    );

    store.setQuery('hello');
    await store.executeNow('/ws');
    store.toggleCollapsed('/ws/a.md');

    // 第二次结果里 a.md 消失，b.md 保留
    searchWorkspaceMock.mockResolvedValue(makeResponse([fileResult('/ws/b.md', [2])]));
    await store.executeNow('/ws');

    expect(store.collapsed['/ws/a.md']).toBeUndefined();
    expect(store.visibleMatches).toHaveLength(1);
  });

  it('reset 清空查询与结果', async () => {
    const store = setup();
    searchWorkspaceMock.mockResolvedValue(makeResponse([fileResult('/ws/a.md', [1])]));

    store.setQuery('hello');
    await store.executeNow('/ws');
    store.reset();

    expect(store.query).toBe('');
    expect(store.files).toHaveLength(0);
    expect(store.status).toBe('idle');
    expect(store.lastRootPath).toBeNull();
  });
});
