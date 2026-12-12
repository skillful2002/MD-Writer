import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const openMock = vi.fn();
const saveMock = vi.fn();
const confirmMock = vi.fn();
const messageMock = vi.fn();
const openDocumentMock = vi.fn();
const saveDocumentMock = vi.fn();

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
    confirmMock.mockResolvedValueOnce(true);

    const session = await loadSession();
    const tabs = await store();
    tabs.replaceDocument(tabs.activeTabId, {
      content: 'draft',
      path: '/tmp/demo.md',
      lastModifiedTime: 1000,
    });

    await expect(session.saveCurrentDocument()).resolves.toBe(true);

    expect(saveDocumentMock).toHaveBeenNthCalledWith(
      1,
      '/tmp/demo.md',
      'draft',
      1000,
      false,
      'utf-8',
    );
    expect(saveDocumentMock).toHaveBeenNthCalledWith(
      2,
      '/tmp/demo.md',
      'draft',
      1000,
      true,
      'utf-8',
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

    expect(saveDocumentMock).toHaveBeenCalledWith('/tmp/demo.md', 'draft', null, true, 'utf-8');
    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTabId).toBe(tabId);
    expect(tabs.activeTab.path).toBe('/tmp/demo.md');
    expect(tabs.activeTab.lastModifiedTime).toBe(2000);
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

  it('reloads clean tabs after external workspace changes', async () => {
    vi.useFakeTimers();
    openDocumentMock
      .mockResolvedValueOnce({
        path: '/tmp/demo.md',
        content: 'old',
        lastModifiedMs: 1000,
        encoding: 'utf-8',
      })
      .mockResolvedValueOnce({
        path: '/tmp/demo.md',
        content: 'updated',
        lastModifiedMs: 1500,
        encoding: 'utf-8',
      });

    const session = await loadSession();
    const tabs = await store();

    await session.openDocumentWithPrompt('/tmp/demo.md');
    await session.handleWorkspaceChange({
      rootPath: '/tmp',
      kind: 'modify',
      paths: ['/tmp/demo.md'],
    });

    expect(tabs.activeTab.content).toBe('updated');
    expect(tabs.activeTab.lastModifiedTime).toBe(1500);
    expect(session.externalFileWarning.value).toBe('已同步外部修改');

    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('does not reload dirty tabs after external workspace changes', async () => {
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
    expect(session.externalFileWarning.value).toBe('检测到外部修改，保存时会再次确认');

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
});
