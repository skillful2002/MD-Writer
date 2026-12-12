import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  getFoldedHeadingsMock: vi.fn(),
  setFoldedHeadingsMock: vi.fn(),
}));

vi.mock('../../services/tauri/history-store', () => ({
  getFoldedHeadings: mocks.getFoldedHeadingsMock,
  setFoldedHeadings: mocks.setFoldedHeadingsMock,
}));

describe('foldedHeadings store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.getFoldedHeadingsMock.mockReset().mockResolvedValue({});
    mocks.setFoldedHeadingsMock.mockReset().mockResolvedValue(undefined);
  });

  it('读取与写入按路径隔离', async () => {
    const { useFoldedHeadingsStore } = await import('../foldedHeadings');
    const store = useFoldedHeadingsStore();

    store.setKeys('/a.md', ['h1', 'h3']);
    store.setKeys('/b.md', ['h2']);

    expect(store.getKeys('/a.md')).toEqual(['h1', 'h3']);
    expect(store.getKeys('/b.md')).toEqual(['h2']);
    // 未保存文档（无路径）不记状态
    expect(store.getKeys(null)).toEqual([]);
  });

  it('路径变更时把折叠状态迁到新键（另存为 / 重命名）', async () => {
    const { useFoldedHeadingsStore } = await import('../foldedHeadings');
    const store = useFoldedHeadingsStore();

    store.setKeys('/old/name.md', ['h1']);
    store.migratePath('/old/name.md', '/new/name.md');

    expect(store.getKeys('/old/name.md')).toEqual([]);
    expect(store.getKeys('/new/name.md')).toEqual(['h1']);
  });

  it('迁移不存在的路径或同路径时是空操作', async () => {
    const { useFoldedHeadingsStore } = await import('../foldedHeadings');
    const store = useFoldedHeadingsStore();

    store.migratePath('/missing.md', '/target.md');
    store.setKeys('/same.md', ['h1']);
    store.migratePath('/same.md', '/same.md');

    expect(store.getKeys('/target.md')).toEqual([]);
    expect(store.getKeys('/same.md')).toEqual(['h1']);
  });
});
