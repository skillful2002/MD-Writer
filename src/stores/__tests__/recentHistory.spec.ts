import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  getRecentFolders: vi.fn(),
  addRecentFolder: vi.fn(),
  removeRecentFolder: vi.fn(),
  clearRecentFolders: vi.fn(),
  getRecentFiles: vi.fn(),
  addRecentFile: vi.fn(),
  removeRecentFile: vi.fn(),
  clearRecentFiles: vi.fn(),
}));

vi.mock('../../services/tauri/history-store', () => mocks);

describe('recent history stores', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    for (const mock of Object.values(mocks)) mock.mockReset().mockResolvedValue(undefined);
    mocks.getRecentFolders.mockResolvedValue([]);
    mocks.getRecentFiles.mockResolvedValue([]);
  });

  it('remove 移除文件夹历史并持久化', async () => {
    const { useRecentFoldersStore } = await import('../recentFolders');
    const store = useRecentFoldersStore();
    await store.load();
    store.folders = [
      { path: '/gone', name: 'gone', lastOpened: 3 },
      { path: '/keep', name: 'keep', lastOpened: 2 },
    ];

    await store.remove('/gone');

    expect(store.folders.map((f) => f.path)).toEqual(['/keep']);
    expect(mocks.removeRecentFolder).toHaveBeenCalledWith('/gone');
  });

  it('remove 移除文件历史并持久化', async () => {
    const { useRecentFilesStore } = await import('../recentFiles');
    const store = useRecentFilesStore();
    await store.load();
    store.files = [
      { path: '/gone.md', name: 'gone', lastOpened: 3 },
      { path: '/keep.md', name: 'keep', lastOpened: 2 },
    ];

    await store.remove('/gone.md');

    expect(store.files.map((f) => f.path)).toEqual(['/keep.md']);
    expect(mocks.removeRecentFile).toHaveBeenCalledWith('/gone.md');
  });
});
