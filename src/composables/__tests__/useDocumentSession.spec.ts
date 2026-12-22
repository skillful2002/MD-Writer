import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const openMock = vi.fn();
const saveMock = vi.fn();
const confirmMock = vi.fn();
const messageMock = vi.fn();
const openDocumentMock = vi.fn();
const saveDocumentMock = vi.fn();
const readDocumentModifiedTimeMock = vi.fn();

const recentFilesStoreState = {
  add: vi.fn(),
};

const settingsStoreState = {
  settings: {
    autoSave: false,
    autoSaveInterval: 30,
  },
};

vi.mock('../../services/tauri/dialog', () => ({
  open: openMock,
  save: saveMock,
  confirm: confirmMock,
  message: messageMock,
}));

vi.mock('../../services/tauri/document', () => ({
  openDocument: openDocumentMock,
  saveDocument: saveDocumentMock,
  readDocumentModifiedTime: readDocumentModifiedTimeMock,
}));

vi.mock('../../stores/recentFiles', () => ({
  useRecentFilesStore: () => recentFilesStoreState,
}));

vi.mock('../../stores/settings', () => ({
  useSettingsStore: () => settingsStoreState,
}));

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onUnmounted: vi.fn(),
  };
});

describe('useDocumentSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    openMock.mockReset();
    saveMock.mockReset();
    confirmMock.mockReset();
    messageMock.mockReset();
    openDocumentMock.mockReset();
    saveDocumentMock.mockReset();
    readDocumentModifiedTimeMock.mockReset();
    recentFilesStoreState.add.mockClear();
  });

  async function loadSession() {
    const { useDocumentSession } = await import('../useDocumentSession');
    return useDocumentSession();
  }

  async function store() {
    const { useTabsStore } = await import('../../stores/tabs');
    return useTabsStore();
  }

  it('loads document content, path and mtime into the active tab', async () => {
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: '# title',
      lastModifiedMs: 123,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();

    await expect(session.loadDocumentFromPath('/tmp/demo.md')).resolves.toBe(true);

    expect(tabs.activeTab.content).toBe('# title');
    expect(tabs.activeTab.path).toBe('/tmp/demo.md');
    expect(tabs.activeTab.lastModifiedTime).toBe(123);
    expect(tabs.activeTab.encoding).toBe('utf-8');
    expect(tabs.activeTab.encodingResolved).toBe(true);
    expect(tabs.activeTab.loading).toBe(false);
  });

  it('retries save with force after a document conflict is confirmed', async () => {
    saveDocumentMock
      .mockRejectedValueOnce({ code: 'document_conflict', message: 'conflict' })
      .mockResolvedValueOnce({
        path: '/tmp/demo.md',
        lastModifiedMs: 1500,
        encoding: 'utf-8',
      });
    messageMock.mockResolvedValueOnce('强制覆盖');

    const session = await loadSession();
    const tabs = await store();
    tabs.replaceDocument(tabs.activeTabId, {
      content: 'draft',
      path: '/tmp/demo.md',
      lastModifiedTime: 1000,
    });

    await expect(session.saveCurrentDocument()).resolves.toBe(true);

    const historyOptions = { enabled: true, maxCount: 30, maxDays: 7 };
    expect(saveDocumentMock).toHaveBeenNthCalledWith(
      1,
      '/tmp/demo.md',
      'draft',
      1000,
      false,
      'utf-8',
      'manual',
      historyOptions,
    );
    expect(saveDocumentMock).toHaveBeenNthCalledWith(
      2,
      '/tmp/demo.md',
      'draft',
      1000,
      true,
      'utf-8',
      'manual',
      historyOptions,
    );
    expect(tabs.activeTab.lastModifiedTime).toBe(1500);
    expect(tabs.activeTab.isDirty).toBe(false);
  });

  it('saves an untitled tab through save as and keeps the tab id', async () => {
    saveMock.mockResolvedValue('/tmp/demo.md');
    saveDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      lastModifiedMs: 2000,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();
    const tabId = tabs.activeTabId;
    tabs.updateContent(tabId, 'draft');

    await expect(session.saveCurrentDocument()).resolves.toBe(true);

    expect(saveDocumentMock).toHaveBeenCalledWith('/tmp/demo.md', 'draft', null, true, 'utf-8', 'manual', {
      enabled: true,
      maxCount: 30,
      maxDays: 7,
    });
    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTabId).toBe(tabId);
    expect(tabs.activeTab.path).toBe('/tmp/demo.md');
    expect(tabs.activeTab.lastModifiedTime).toBe(2000);
  });

  it('未命名标签另存为时缺省定位到当前打开文件所在目录', async () => {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'content',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));
    saveMock.mockResolvedValue('/work/new.md');
    saveDocumentMock.mockResolvedValue({
      path: '/work/new.md',
      lastModifiedMs: 300,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();
    await session.openDocumentWithPrompt('/work/notes/a.md');
    tabs.createUntitled(null);

    await expect(session.saveCurrentDocument()).resolves.toBe(true);

    expect(saveMock.mock.calls[0][0].defaultPath).toBe('/work/notes');
  });

  it('未命名标签优先使用创建时记录的目录作为缺省路径', async () => {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'content',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));
    saveMock.mockResolvedValue('/drafts/new.md');
    saveDocumentMock.mockResolvedValue({
      path: '/drafts/new.md',
      lastModifiedMs: 300,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();
    await session.openDocumentWithPrompt('/work/notes/a.md');
    tabs.createUntitled('/drafts');

    await session.saveCurrentDocument();

    expect(saveMock.mock.calls[0][0].defaultPath).toBe('/drafts');
  });

  it('没有任何已打开文件时不指定缺省路径', async () => {
    saveMock.mockResolvedValue('/tmp/demo.md');
    saveDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      lastModifiedMs: 300,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    await session.saveCurrentDocument();

    expect(saveMock.mock.calls[0][0].defaultPath).toBeUndefined();
  });

  it('有路径的文件另存为时缺省定位到它所在目录', async () => {
    openDocumentMock.mockResolvedValue({
      path: '/work/notes/a.md',
      content: 'content',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    });
    saveMock.mockResolvedValue('/work/notes/a-copy.md');
    saveDocumentMock.mockResolvedValue({
      path: '/work/notes/a-copy.md',
      lastModifiedMs: 300,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    await session.openDocumentWithPrompt('/work/notes/a.md');

    await session.saveCurrentDocumentAs();

    expect(saveMock.mock.calls[0][0].defaultPath).toBe('/work/notes');
  });

  it('opens a second file into a new tab instead of replacing the current one', async () => {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: `content of ${path}`,
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/a.md');
    const firstId = tabs.activeTabId;
    await session.openDocumentWithPrompt('/tmp/b.md');

    expect(tabs.tabs).toHaveLength(2);
    expect(tabs.activeTabId).not.toBe(firstId);
    expect(tabs.activeTab.path).toBe('/tmp/b.md');
  });

  it('activates the existing tab when the same path is opened twice', async () => {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'same',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/a.md');
    await session.openDocumentWithPrompt('/tmp/b.md');
    const firstId = tabs.tabs[0].id;
    await session.openDocumentWithPrompt('/tmp/a.md');

    expect(tabs.tabs).toHaveLength(2);
    expect(tabs.activeTabId).toBe(firstId);
  });

  it('keeps a dirty tab untouched when the same path is opened again', async () => {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'from disk',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/a.md');
    tabs.updateContent(tabs.activeTabId, 'unsaved edit');
    tabs.markUserEdit();
    openDocumentMock.mockClear();

    await session.openDocumentWithPrompt('/tmp/a.md');

    expect(openDocumentMock).not.toHaveBeenCalled();
    expect(tabs.activeTab.content).toBe('unsaved edit');
    expect(tabs.activeTab.isDirty).toBe(true);
  });

  it('marks clean tabs on external workspace changes without reloading', async () => {
    vi.useFakeTimers();
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'old',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/demo.md');
    openDocumentMock.mockClear();

    await session.handleWorkspaceChange({
      rootPath: '/tmp',
      kind: 'modify',
      paths: ['/tmp/demo.md'],
    });

    expect(openDocumentMock).not.toHaveBeenCalled();
    expect(tabs.activeTab.content).toBe('old');
    expect(tabs.activeTab.pendingExternalChange).toBe(true);
    expect(session.externalFileWarning.value).toContain('切换到该标签时可确认是否更新');

    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('marks dirty tabs on external workspace changes without reloading', async () => {
    vi.useFakeTimers();
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'old',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/demo.md');
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();
    openDocumentMock.mockClear();

    await session.handleWorkspaceChange({
      rootPath: '/tmp',
      kind: 'modify',
      paths: ['/tmp/demo.md'],
    });

    expect(openDocumentMock).not.toHaveBeenCalled();
    expect(tabs.activeTab.content).toBe('draft');
    expect(tabs.activeTab.pendingExternalChange).toBe(true);

    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('keeps the buffer but flags the tab when the file is deleted externally', async () => {
    vi.useFakeTimers();
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'draft',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/demo.md');
    await session.handleWorkspaceChange({
      rootPath: '/tmp',
      kind: 'remove',
      paths: ['/tmp/demo.md'],
    });

    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTab.content).toBe('draft');
    expect(tabs.activeTab.fileDeleted).toBe(true);
    expect(session.externalFileWarning.value).toBe('当前文件已在外部被删除');

    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('keeps a dirty tab open when the close confirmation is cancelled', async () => {
    const session = await loadSession();
    const tabs = await store();
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();
    messageMock.mockResolvedValue('取消');

    await expect(session.requestCloseTab(tabs.activeTabId)).resolves.toBe(false);

    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTab.content).toBe('draft');
  });

  it('flushes pending edits before deciding whether the tab is dirty', async () => {
    const { useDocumentSession } = await import('../useDocumentSession');
    const tabs = await store();

    const id = tabs.activeTabId;
    let pending = '';
    const flushTab = vi.fn((tabId: string) => {
      if (!pending) return;
      tabs.updateContent(tabId, pending);
      tabs.markUserEdit(tabId);
      pending = '';
    });
    const session = useDocumentSession({ flushTab });
    messageMock.mockResolvedValue('不保存');

    // 输入还在编辑器 300ms 防抖队列里，store 目前是干净的
    pending = 'typed just now';
    expect(tabs.activeTab.isDirty).toBe(false);

    await expect(session.requestCloseTab(id)).resolves.toBe(true);

    // 先 flush 再判脏：否则会静默丢弃最后一段输入
    expect(flushTab).toHaveBeenCalledWith(id);
    expect(messageMock).toHaveBeenCalledTimes(1);
    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTab.path).toBeNull();
  });

  it('deduplicates concurrent close requests for the same tab', async () => {
    const session = await loadSession();
    const tabs = await store();
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();

    let releaseDialog: (value: string) => void = () => {};
    messageMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          releaseDialog = resolve;
        }),
    );

    const first = session.requestCloseTab(tabs.activeTabId);
    const second = session.requestCloseTab(tabs.activeTabId);

    // ⌘W 被菜单 accelerator 与前端 keydown 双发时只弹一个确认框
    expect(messageMock).toHaveBeenCalledTimes(1);

    releaseDialog('取消');
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(tabs.tabs).toHaveLength(1);
  });

  it('ignores close requests right after the user cancelled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));

    const session = await loadSession();
    const tabs = await store();
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();
    messageMock.mockResolvedValue('取消');

    await expect(session.requestCloseTab(tabs.activeTabId)).resolves.toBe(false);
    expect(messageMock).toHaveBeenCalledTimes(1);

    // 积压的重复按键在冷却窗口内不再弹框
    await expect(session.requestCloseTab(tabs.activeTabId)).resolves.toBe(false);
    expect(messageMock).toHaveBeenCalledTimes(1);

    // 冷却结束后重新询问
    vi.setSystemTime(new Date('2026-12-12T10:00:02Z'));
    await expect(session.requestCloseTab(tabs.activeTabId)).resolves.toBe(false);
    expect(messageMock).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it('keeps sliding the cooldown while the key is held down', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));

    const session = await loadSession();
    const tabs = await store();
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();
    messageMock.mockResolvedValue('取消');

    await session.requestCloseTab(tabs.activeTabId);
    expect(messageMock).toHaveBeenCalledTimes(1);

    // 按住 ⌘W 期间每 800ms 一个重复请求：连续被吞且刷新冷却
    for (let i = 1; i <= 3; i += 1) {
      vi.setSystemTime(new Date(Date.parse('2026-12-12T10:00:00Z') + i * 800));
      await session.requestCloseTab(tabs.activeTabId);
    }
    expect(messageMock).toHaveBeenCalledTimes(1);

    // 松开 1 秒内仍算按住（冷却被最后一次推后），再等够 1 秒才重新询问
    vi.setSystemTime(new Date(Date.parse('2026-12-12T10:00:00Z') + 2400 + 1000));
    await session.requestCloseTab(tabs.activeTabId);
    expect(messageMock).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it('bypasses the cancel cooldown when closing all tabs again', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));

    const session = await loadSession();
    const tabs = await store();
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();
    messageMock.mockResolvedValue('取消');

    await expect(session.requestCloseTab(tabs.activeTabId)).resolves.toBe(false);
    expect(messageMock).toHaveBeenCalledTimes(1);

    // 显式「关闭文件夹 / 关闭全部标签」不受冷却影响
    await expect(session.closeAllTabs()).resolves.toBe(false);
    expect(messageMock).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it('closes all tabs and leaves a blank untitled tab', async () => {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'x',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/a.md');
    await session.openDocumentWithPrompt('/tmp/b.md');
    expect(tabs.tabs).toHaveLength(2);

    await expect(session.closeAllTabs()).resolves.toBe(true);

    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTab.path).toBeNull();
    expect(tabs.activeTab.content).toBe('');
  });

  async function openThreeTabs() {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'x',
      lastModifiedMs: 100,
      encoding: 'utf-8',
    }));

    const session = await loadSession();
    const tabs = await store();
    await session.openDocumentWithPrompt('/tmp/a.md');
    await session.openDocumentWithPrompt('/tmp/b.md');
    await session.openDocumentWithPrompt('/tmp/c.md');
    return { session, tabs };
  }

  it('closes only the tabs to the right of the given one', async () => {
    const { session, tabs } = await openThreeTabs();
    const middle = tabs.tabs.find((tab) => tab.path === '/tmp/b.md');

    await expect(session.closeTabsToRight(middle!.id)).resolves.toBe(true);

    expect(tabs.tabs.map((tab) => tab.path)).toEqual(['/tmp/a.md', '/tmp/b.md']);
  });

  it('closes only the tabs to the left of the given one', async () => {
    const { session, tabs } = await openThreeTabs();
    const last = tabs.tabs.find((tab) => tab.path === '/tmp/c.md');

    await expect(session.closeTabsToLeft(last!.id)).resolves.toBe(true);

    expect(tabs.tabs.map((tab) => tab.path)).toEqual(['/tmp/c.md']);
  });

  it('asks before closing a dirty tab on the right and stops on cancel', async () => {
    const { session, tabs } = await openThreeTabs();
    const first = tabs.tabs.find((tab) => tab.path === '/tmp/a.md');
    const second = tabs.tabs.find((tab) => tab.path === '/tmp/b.md');

    tabs.updateContent(second!.id, 'draft');
    tabs.markUserEdit(second!.id);
    messageMock.mockResolvedValue('取消');

    await expect(session.closeTabsToRight(first!.id)).resolves.toBe(false);

    expect(messageMock).toHaveBeenCalledTimes(1);
    expect(tabs.tabs.map((tab) => tab.path)).toEqual(['/tmp/a.md', '/tmp/b.md', '/tmp/c.md']);
  });

  it('closes saved tabs and keeps dirty ones', async () => {
    const { session, tabs } = await openThreeTabs();
    const second = tabs.tabs.find((tab) => tab.path === '/tmp/b.md');
    tabs.updateContent(second!.id, 'draft');
    tabs.markUserEdit(second!.id);

    session.closeSavedTabs();

    expect(tabs.tabs.map((tab) => tab.path)).toEqual(['/tmp/b.md']);
    // 已保存的标签不需要确认
    expect(messageMock).not.toHaveBeenCalled();
  });

  it('keeps focus on the surviving active tab when closing others', async () => {
    const { session, tabs } = await openThreeTabs();
    const keep = tabs.tabs.find((tab) => tab.path === '/tmp/b.md');
    tabs.activate(keep!.id);

    await expect(session.closeOtherTabs(keep!.id)).resolves.toBe(true);

    expect(tabs.tabs.map((tab) => tab.path)).toEqual(['/tmp/b.md']);
    // 活动标签本身就是保留的那个，焦点不该被切走
    expect(tabs.activeTabId).toBe(keep!.id);
  });

  it('moves focus to the kept tab when the active one is closed as "other"', async () => {
    const { session, tabs } = await openThreeTabs();
    const keep = tabs.tabs.find((tab) => tab.path === '/tmp/a.md');
    const active = tabs.tabs.find((tab) => tab.path === '/tmp/c.md');
    tabs.activate(active!.id);

    await expect(session.closeOtherTabs(keep!.id)).resolves.toBe(true);

    expect(tabs.tabs.map((tab) => tab.path)).toEqual(['/tmp/a.md']);
    expect(tabs.activeTabId).toBe(keep!.id);
  });
});

describe('useDocumentSession external-change activation', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    openMock.mockReset();
    saveMock.mockReset();
    confirmMock.mockReset();
    messageMock.mockReset();
    openDocumentMock.mockReset();
    saveDocumentMock.mockReset();
    readDocumentModifiedTimeMock.mockReset();
    recentFilesStoreState.add.mockClear();
  });

  async function loadSession() {
    const { useDocumentSession } = await import('../useDocumentSession');
    return useDocumentSession();
  }

  async function store() {
    const { useTabsStore } = await import('../../stores/tabs');
    return useTabsStore();
  }

  async function openTwoTabs() {
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: path === '/tmp/a.md' ? 'a-old' : 'b-old',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    }));
    const session = await loadSession();
    const tabs = await store();
    await session.openDocumentWithPrompt('/tmp/a.md');
    await session.openDocumentWithPrompt('/tmp/b.md');
    // 默认停在 a.md，让测试里的目标标签 b.md 是“切换过去”的标签。
    tabs.activate(tabs.tabs[0].id);
    return { session, tabs };
  }

  it('prompts on switch and reloads the disk version when the user chooses update', async () => {
    const { session, tabs } = await openTwoTabs();
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    confirmMock.mockResolvedValue(true);
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'b-new',
      lastModifiedMs: 2000,
      encoding: 'utf-8',
    }));

    await session.requestActivateTab(target.id);

    expect(confirmMock).toHaveBeenCalled();
    expect(tabs.activeTabId).toBe(target.id);
    expect(tabs.activeTab.content).toBe('b-new');
    expect(tabs.activeTab.lastModifiedTime).toBe(2000);
    expect(tabs.activeTab.pendingExternalChange).toBe(false);
  });

  it('ignores the same mtime after the user chooses not to update', async () => {
    const { session, tabs } = await openTwoTabs();
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    confirmMock.mockResolvedValue(false);

    await session.requestActivateTab(target.id);

    expect(tabs.activeTab.content).toBe('b-old');
    expect(tabs.activeTab.lastModifiedTime).toBe(1000);
    expect(tabs.activeTab.ignoredExternalModifiedMs).toBe(2000);

    // 回到另一个标签再切回来，同一 mtime 不再提示
    const other = tabs.tabs.find((tab) => tab.path === '/tmp/a.md')!;
    await session.requestActivateTab(other.id);
    confirmMock.mockClear();
    await session.requestActivateTab(target.id);

    expect(confirmMock).not.toHaveBeenCalled();
    expect(tabs.activeTab.content).toBe('b-old');

    // 文件再次变化后重新提示：只让目标文件读到新 mtime，避免干扰对照标签。
    readDocumentModifiedTimeMock.mockImplementation(async (path: string) =>
      path === '/tmp/b.md' ? 3000 : 1000,
    );
    confirmMock.mockResolvedValue(false);
    await session.requestActivateTab(other.id);
    confirmMock.mockClear();
    await session.requestActivateTab(target.id);

    expect(confirmMock).toHaveBeenCalledTimes(1);
  });

  it('uses the external version for a dirty tab without saving the local buffer', async () => {
    const { session, tabs } = await openTwoTabs();
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;
    tabs.updateContent(target.id, 'b-unsaved');
    tabs.markUserEdit(target.id);

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    messageMock.mockResolvedValue('使用外部版本');
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'b-from-disk',
      lastModifiedMs: 2000,
      encoding: 'utf-8',
    }));

    await session.requestActivateTab(target.id);

    expect(messageMock).toHaveBeenCalled();
    expect(saveDocumentMock).not.toHaveBeenCalled();
    expect(tabs.activeTab.content).toBe('b-from-disk');
    expect(tabs.activeTab.isDirty).toBe(false);
  });

  it('keeps the local buffer for a dirty tab and preserves conflict protection', async () => {
    const { session, tabs } = await openTwoTabs();
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;
    tabs.updateContent(target.id, 'b-unsaved');
    tabs.markUserEdit(target.id);

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    messageMock.mockResolvedValue('保留当前修改');

    await session.requestActivateTab(target.id);

    expect(tabs.activeTab.content).toBe('b-unsaved');
    expect(tabs.activeTab.lastModifiedTime).toBe(1000);
    expect(tabs.activeTab.ignoredExternalModifiedMs).toBe(2000);
  });

  it('does not switch tabs when the dirty-tab prompt is cancelled', async () => {
    const { session, tabs } = await openTwoTabs();
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;
    const activeBefore = tabs.activeTabId;
    tabs.updateContent(target.id, 'b-unsaved');
    tabs.markUserEdit(target.id);

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    messageMock.mockResolvedValue('取消');

    await session.requestActivateTab(target.id);

    expect(tabs.activeTabId).toBe(activeBefore);
    expect(tabs.activeTab.ignoredExternalModifiedMs).toBeNull();
  });

  it('filters a self-triggered watcher event when mtime and content match', async () => {
    const { session, tabs } = await openTwoTabs();
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;
    tabs.markPendingExternalChange(target.id, true);

    readDocumentModifiedTimeMock.mockResolvedValue(1000);
    confirmMock.mockResolvedValue(false);

    await session.requestActivateTab(target.id);

    expect(confirmMock).not.toHaveBeenCalled();
    expect(tabs.activeTab.pendingExternalChange).toBe(false);
  });

  it('does not let an old activation overwrite a newer one', async () => {
    const { session, tabs } = await openTwoTabs();
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'x',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    }));
    await session.openDocumentWithPrompt('/tmp/c.md');
    const target = tabs.tabs.find((tab) => tab.path === '/tmp/b.md')!;
    const other = tabs.tabs.find((tab) => tab.path === '/tmp/c.md')!;
    tabs.activate(tabs.tabs[0].id);

    // 让 mtime 立即返回，但把确认框卡住：旧请求会在等待用户确认期间被新请求取代。
    readDocumentModifiedTimeMock.mockImplementation(async (path: string) =>
      path === '/tmp/b.md' ? 2000 : 1000,
    );
    let resolveConfirm!: (value: boolean) => void;
    confirmMock.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveConfirm = resolve;
      }),
    );
    openDocumentMock.mockImplementation(async (path: string) => ({
      path,
      content: 'stale',
      lastModifiedMs: 3000,
      encoding: 'utf-8',
    }));

    const stale = session.requestActivateTab(target.id);
    // 先让旧请求走到确认框前
    await Promise.resolve();
    await Promise.resolve();

    const fresh = session.requestActivateTab(other.id);
    await fresh;
    resolveConfirm(true);
    await stale;

    expect(tabs.activeTabId).toBe(other.id);
  });
});

describe('useDocumentSession save conflict and focus checks', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    openMock.mockReset();
    saveMock.mockReset();
    confirmMock.mockReset();
    messageMock.mockReset();
    openDocumentMock.mockReset();
    saveDocumentMock.mockReset();
    readDocumentModifiedTimeMock.mockReset();
    recentFilesStoreState.add.mockClear();
  });

  async function loadSession() {
    const { useDocumentSession } = await import('../useDocumentSession');
    return useDocumentSession();
  }

  async function store() {
    const { useTabsStore } = await import('../../stores/tabs');
    return useTabsStore();
  }

  it('loads the external version from the save conflict prompt', async () => {
    saveDocumentMock.mockRejectedValueOnce({ code: 'document_conflict', message: 'conflict' });
    messageMock.mockResolvedValueOnce('使用外部更改');
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'external',
      lastModifiedMs: 2000,
      encoding: 'utf-8',
    });

    const session = await loadSession();
    const tabs = await store();
    tabs.replaceDocument(tabs.activeTabId, {
      content: 'local draft',
      path: '/tmp/demo.md',
      lastModifiedTime: 1000,
    });
    tabs.updateContent(tabs.activeTabId, 'local draft');

    await expect(session.saveCurrentDocument()).resolves.toBe(false);

    expect(messageMock).toHaveBeenCalled();
    expect(saveDocumentMock).toHaveBeenCalledTimes(1);
    expect(tabs.activeTab.content).toBe('external');
    expect(tabs.activeTab.lastModifiedTime).toBe(2000);
    expect(tabs.activeTab.isDirty).toBe(false);
  });

  it('checks the active tab when the window regains focus', async () => {
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'old',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    });
    const session = await loadSession();
    const tabs = await store();
    await session.loadDocumentFromPath('/tmp/demo.md');

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    confirmMock.mockResolvedValue(true);
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'new',
      lastModifiedMs: 2000,
      encoding: 'utf-8',
    });

    await session.checkActiveTabExternalChange();

    expect(confirmMock).toHaveBeenCalled();
    expect(tabs.activeTab.content).toBe('new');
    expect(tabs.activeTab.lastModifiedTime).toBe(2000);
  });
});

describe('useDocumentSession focus prompt loop guard', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    openMock.mockReset();
    saveMock.mockReset();
    confirmMock.mockReset();
    messageMock.mockReset();
    openDocumentMock.mockReset();
    saveDocumentMock.mockReset();
    readDocumentModifiedTimeMock.mockReset();
    recentFilesStoreState.add.mockClear();
  });

  async function loadSession() {
    const { useDocumentSession } = await import('../useDocumentSession');
    return useDocumentSession();
  }

  async function store() {
    const { useTabsStore } = await import('../../stores/tabs');
    return useTabsStore();
  }

  it('does not re-prompt for the same mtime after a focus check', async () => {
    openDocumentMock.mockResolvedValue({
      path: '/tmp/demo.md',
      content: 'old',
      lastModifiedMs: 1000,
      encoding: 'utf-8',
    });
    const session = await loadSession();
    const tabs = await store();
    await session.loadDocumentFromPath('/tmp/demo.md');

    readDocumentModifiedTimeMock.mockResolvedValue(2000);
    confirmMock.mockResolvedValue(false); // 用户选择“不更新”

    await session.checkActiveTabExternalChange();
    expect(confirmMock).toHaveBeenCalledTimes(1);

    // 模拟原生对话框关闭后窗口再次 focus
    await session.checkActiveTabExternalChange();
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(tabs.activeTab.ignoredExternalModifiedMs).toBe(2000);
  });
});
