import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const messageMock = vi.fn();
const openMock = vi.fn();
const listMock = vi.fn();
const renameMock = vi.fn();
const moveMock = vi.fn();
const trashMock = vi.fn();
const createEntryMock = vi.fn();
const revealMock = vi.fn();
const watchMock = vi.fn();
const unwatchMock = vi.fn();
const listenMock = vi.fn();
const buildFromTreeMock = vi.fn();

vi.mock('../../services/tauri/dialog', () => ({
  message: messageMock,
  open: openMock,
}));

vi.mock('../../services/tauri/events', () => ({
  listenWorkspaceChanged: listenMock,
}));

vi.mock('../../services/tauri/workspace', () => ({
  createWorkspaceEntry: createEntryMock,
  listWorkspaceEntries: listMock,
  moveWorkspaceEntry: moveMock,
  renameWorkspaceEntry: renameMock,
  revealWorkspaceEntry: revealMock,
  trashWorkspaceEntry: trashMock,
  watchWorkspace: watchMock,
  unwatchWorkspace: unwatchMock,
}));

vi.mock('../../services/wikilink-resolver', () => ({
  wikilinkResolver: { buildFromTree: buildFromTreeMock },
}));

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onUnmounted: vi.fn(),
  };
});

/** 挂载 composable，并返回用到的 store 与折叠迁移的 spy。 */
async function setupWorkspace() {
  const { useWorkspaceSession } = await import('../useWorkspaceSession');
  const { useTabsStore } = await import('../../stores/tabs');
  const { useFoldedHeadingsStore } = await import('../../stores/foldedHeadings');

  const tabs = useTabsStore();
  const folded = useFoldedHeadingsStore();
  const migrateSpy = vi.spyOn(folded, 'migratePath');
  const onCurrentDocumentDeleted = vi.fn();
  const openDocument = vi.fn();

  const session = useWorkspaceSession({ openDocument, onCurrentDocumentDeleted });

  /** 建一个指向已存在文件的标签，返回其 id。 */
  const openTab = (path: string, content = `# ${path}`) => {
    const id = tabs.ensurePathTab(path).id;
    tabs.updateContent(id, content);
    return id;
  };

  return { session, tabs, folded, migrateSpy, onCurrentDocumentDeleted, openDocument, openTab };
}

describe('useWorkspaceSession：重命名与删除命中多个标签', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    messageMock.mockReset().mockResolvedValue(undefined);
    openMock.mockReset();
    listMock.mockReset().mockResolvedValue([]);
    renameMock.mockReset();
    moveMock.mockReset();
    trashMock.mockReset().mockResolvedValue(undefined);
    createEntryMock.mockReset();
    revealMock.mockReset();
    watchMock.mockReset();
    unwatchMock.mockReset();
    listenMock.mockReset().mockResolvedValue(() => {});
    buildFromTreeMock.mockReset();
  });

  it('重命名单个文件：标签 path 跟着改，id 与内容不变，折叠状态一并迁移', async () => {
    const { session, tabs, migrateSpy, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md', '原文');
    renameMock.mockResolvedValue({ path: '/ws/b.md' });

    await session.renameEntry('/ws/a.md', 'b.md');

    const tab = tabs.tabs.find((item) => item.id === id);
    expect(tab?.path).toBe('/ws/b.md');
    expect(tab?.content).toBe('原文');
    expect(migrateSpy).toHaveBeenCalledWith('/ws/a.md', '/ws/b.md');
  });

  it('重命名目录：目录内所有标签一起改路径，目录外的不动', async () => {
    const { session, tabs, migrateSpy, openTab } = await setupWorkspace();
    const inside = openTab('/ws/dir/a.md');
    const nested = openTab('/ws/dir/sub/b.md');
    const outside = openTab('/ws/other.md');
    renameMock.mockResolvedValue({ path: '/ws/renamed' });

    await session.renameEntry('/ws/dir', 'renamed');

    expect(tabs.tabs.find((item) => item.id === inside)?.path).toBe('/ws/renamed/a.md');
    expect(tabs.tabs.find((item) => item.id === nested)?.path).toBe('/ws/renamed/sub/b.md');
    expect(tabs.tabs.find((item) => item.id === outside)?.path).toBe('/ws/other.md');
    expect(migrateSpy).toHaveBeenCalledWith('/ws/dir/a.md', '/ws/renamed/a.md');
    expect(migrateSpy).toHaveBeenCalledWith('/ws/dir/sub/b.md', '/ws/renamed/sub/b.md');
    expect(migrateSpy).not.toHaveBeenCalledWith('/ws/other.md', expect.anything());
  });

  it('重命名失败时提示错误，标签路径原样保留', async () => {
    const { session, tabs, migrateSpy, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md');
    renameMock.mockRejectedValue(new Error('目标已存在'));

    await session.renameEntry('/ws/a.md', 'b.md');

    expect(tabs.tabs.find((item) => item.id === id)?.path).toBe('/ws/a.md');
    expect(migrateSpy).not.toHaveBeenCalled();
    expect(messageMock).toHaveBeenCalledWith(
      expect.stringContaining('重命名失败'),
      expect.objectContaining({ kind: 'error' }),
    );
  });

  it('删除单个已打开文件：保留缓冲区、标「文件已删除」并提示', async () => {
    const { session, tabs, onCurrentDocumentDeleted, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md', '未保存的内容');

    await session.deleteEntry('/ws/a.md');

    const tab = tabs.tabs.find((item) => item.id === id);
    expect(tab?.fileDeleted).toBe(true);
    expect(tab?.content).toBe('未保存的内容');
    expect(onCurrentDocumentDeleted).toHaveBeenCalledTimes(1);
    expect(messageMock).toHaveBeenCalledWith(
      '文件已被删除，编辑器里保留了未保存的内容。',
      expect.objectContaining({ kind: 'info' }),
    );
  });

  it('删除路径被两个标签同时打开时提示数量', async () => {
    const { session, tabs, openTab } = await setupWorkspace();
    openTab('/ws/a.md');
    // 人为造出「两个标签同一路径」：删除时两个都要打标记
    const source = tabs.tabs.find((item) => item.path === '/ws/a.md');
    if (!source) throw new Error('未建出目标标签');
    tabs.tabs.push({ ...source, id: 'dup-tab' });

    await session.deleteEntry('/ws/a.md');

    expect(tabs.tabs.filter((item) => item.fileDeleted).length).toBe(2);
    expect(messageMock).toHaveBeenCalledWith(
      '2 个标签的文件已被删除，编辑器里保留了未保存的内容。',
      expect.objectContaining({ kind: 'info' }),
    );
  });

  it('删除没有被打开的路径：不弹提示、不触发删除回调', async () => {
    const { session, tabs, onCurrentDocumentDeleted, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md');

    await session.deleteEntry('/ws/nope.md');

    expect(tabs.tabs.find((item) => item.id === id)?.fileDeleted).toBe(false);
    expect(onCurrentDocumentDeleted).not.toHaveBeenCalled();
    expect(messageMock).not.toHaveBeenCalled();
  });

  it('删除失败时提示错误，标签不受影响', async () => {
    const { session, tabs, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md');
    trashMock.mockRejectedValue(new Error('无权限'));

    await session.deleteEntry('/ws/a.md');

    expect(tabs.tabs.find((item) => item.id === id)?.fileDeleted).toBe(false);
    expect(messageMock).toHaveBeenCalledWith(
      expect.stringContaining('删除失败'),
      expect.objectContaining({ kind: 'error' }),
    );
  });
});

describe('useWorkspaceSession：拖动移动到目录', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    messageMock.mockReset().mockResolvedValue(undefined);
    openMock.mockReset();
    listMock.mockReset().mockResolvedValue([]);
    renameMock.mockReset();
    moveMock.mockReset();
    trashMock.mockReset().mockResolvedValue(undefined);
    createEntryMock.mockReset();
    revealMock.mockReset();
    watchMock.mockReset();
    unwatchMock.mockReset();
    listenMock.mockReset().mockResolvedValue(() => {});
    buildFromTreeMock.mockReset();
  });

  it('移动单个文件：标签 path 改到新目录，内容与折叠状态一并迁移', async () => {
    const { session, tabs, migrateSpy, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md', '正文');
    moveMock.mockResolvedValue({ path: '/ws/test/a.md' });

    await session.moveEntry('/ws/a.md', '/ws/test');

    const tab = tabs.tabs.find((item) => item.id === id);
    expect(tab?.path).toBe('/ws/test/a.md');
    expect(tab?.content).toBe('正文');
    expect(migrateSpy).toHaveBeenCalledWith('/ws/a.md', '/ws/test/a.md');
  });

  it('移动目录：目录内标签一起改路径，目录外的不动', async () => {
    const { session, tabs, openTab } = await setupWorkspace();
    const inside = openTab('/ws/dir/a.md');
    const outside = openTab('/ws/other.md');
    moveMock.mockResolvedValue({ path: '/ws/test/dir' });

    await session.moveEntry('/ws/dir', '/ws/test');

    expect(tabs.tabs.find((item) => item.id === inside)?.path).toBe('/ws/test/dir/a.md');
    expect(tabs.tabs.find((item) => item.id === outside)?.path).toBe('/ws/other.md');
  });

  it('目标就是原目录：后端原样返回，不迁移也不报错', async () => {
    const { session, tabs, migrateSpy, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md');
    moveMock.mockResolvedValue({ path: '/ws/a.md' });

    await session.moveEntry('/ws/a.md', '/ws');

    expect(tabs.tabs.find((item) => item.id === id)?.path).toBe('/ws/a.md');
    expect(migrateSpy).not.toHaveBeenCalled();
    expect(messageMock).not.toHaveBeenCalled();
  });

  it('移动失败（撞名等）：提示错误，标签路径原样保留', async () => {
    const { session, tabs, migrateSpy, openTab } = await setupWorkspace();
    const id = openTab('/ws/a.md');
    moveMock.mockRejectedValue(new Error('目标文件夹里已有同名文件或文件夹'));

    await session.moveEntry('/ws/a.md', '/ws/test');

    expect(tabs.tabs.find((item) => item.id === id)?.path).toBe('/ws/a.md');
    expect(migrateSpy).not.toHaveBeenCalled();
    expect(messageMock).toHaveBeenCalledWith(
      expect.stringContaining('移动失败'),
      expect.objectContaining({ kind: 'error' }),
    );
  });
});
