import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';

const readSessionMock = vi.fn();
const writeSessionMock = vi.fn();
const clearSessionMock = vi.fn();
const authorizeImageAssetMock = vi.fn();
const toAssetUrlMock = vi.fn();
const messageMock = vi.fn();
const windowLabelMock = vi.fn(() => 'main');

vi.mock('../../services/tauri/session', () => ({
  readSession: readSessionMock,
  writeSession: writeSessionMock,
  clearSession: clearSessionMock,
}));

vi.mock('../../services/tauri/window', () => ({
  currentWindowLabel: windowLabelMock,
}));

vi.mock('../../services/tauri/document', () => ({
  authorizeImageAsset: authorizeImageAssetMock,
}));

vi.mock('../../services/tauri/asset', () => ({
  toAssetUrl: toAssetUrlMock,
}));

vi.mock('../../services/tauri/dialog', () => ({
  message: messageMock,
}));

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onUnmounted: vi.fn(),
  };
});

async function store() {
  const { useTabsStore } = await import('../../stores/tabs');
  return useTabsStore();
}

async function createSession(options: { loadTab?: (id: string, path: string) => Promise<boolean> } = {}) {
  const { useTabsSession } = await import('../useTabsSession');
  return useTabsSession(options);
}

describe('useTabsSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    readSessionMock.mockReset().mockResolvedValue(null);
    writeSessionMock.mockReset().mockResolvedValue(undefined);
    clearSessionMock.mockReset().mockResolvedValue(undefined);
    authorizeImageAssetMock.mockReset();
    toAssetUrlMock.mockReset();
    messageMock.mockReset();
    windowLabelMock.mockReset().mockReturnValue('main');
  });

  it('没有会话时保持现状且不写盘', async () => {
    const tabs = await store();
    const session = await createSession();

    const result = await session.restoreSession();

    expect(result.restored).toBe(false);
    expect(tabs.tabs).toHaveLength(1);
    expect(writeSessionMock).not.toHaveBeenCalled();
  });

  it('恢复标签顺序、活动项、光标与未保存内容', async () => {
    const tabs = await store();
    readSessionMock.mockResolvedValue({
      version: 1,
      activeTabId: 'tab-b',
      truncated: false,
      tabs: [
        {
          id: 'tab-a',
          path: '/a.md',
          cursor: { line: 2, col: 3 },
          scrollTop: 80,
          hasUserEdit: false,
          view: { viewMode: 'editor', isSourceMode: false, imagePath: null },
          search: { query: '', replace: '', useRegex: false, caseSensitive: false },
        },
        {
          id: 'tab-b',
          path: '/b.md',
          cursor: { line: 5, col: 1 },
          scrollTop: 0,
          hasUserEdit: true,
          view: { viewMode: 'editor', isSourceMode: false, imagePath: null },
          search: { query: 'foo', replace: '', useRegex: false, caseSensitive: false },
          snapshot: {
            content: '# B edited',
            baseline: '# B',
            lastModifiedTime: 123,
            encoding: 'utf-8',
            encodingResolved: true,
            language: null,
          },
        },
      ],
    });
    const loadTab = vi.fn().mockResolvedValue(true);

    const session = await createSession({ loadTab });
    const result = await session.restoreSession();

    expect(result.restored).toBe(true);
    expect(tabs.tabs.map((tab) => tab.id)).toEqual(['tab-a', 'tab-b']);
    expect(tabs.activeTabId).toBe('tab-b');
    // 干净标签从磁盘读，脏标签不读盘（否则会覆盖未保存内容）
    expect(loadTab).toHaveBeenCalledWith('tab-a', '/a.md');
    expect(loadTab).not.toHaveBeenCalledWith('tab-b', '/b.md');
    const dirty = tabs.tabs.find((tab) => tab.id === 'tab-b');
    expect(dirty?.content).toBe('# B edited');
    expect(dirty?.isDirty).toBe(true);
    expect(dirty?.cursor.line).toBe(5);
  });

  it('磁盘文件已被删除时保留标签并一次性提示', async () => {
    const tabs = await store();
    readSessionMock.mockResolvedValue({
      version: 1,
      activeTabId: 'tab-a',
      truncated: false,
      tabs: [
        {
          id: 'tab-a',
          path: '/gone.md',
          hasUserEdit: false,
          view: { viewMode: 'editor', isSourceMode: false, imagePath: null },
        },
      ],
    });
    const loadTab = vi.fn().mockResolvedValue(false);

    const session = await createSession({ loadTab });
    const result = await session.restoreSession();

    expect(result.missingFiles).toEqual(['/gone.md']);
    const tab = tabs.tabs.find((item) => item.id === 'tab-a');
    expect(tab?.fileDeleted).toBe(true);
    expect(messageMock).toHaveBeenCalledTimes(1);
  });

  it('恢复图片标签时重新授权 asset URL', async () => {
    const tabs = await store();
    readSessionMock.mockResolvedValue({
      version: 1,
      activeTabId: 'img',
      truncated: false,
      tabs: [
        {
          id: 'img',
          path: '/pics/a.png',
          hasUserEdit: false,
          view: { viewMode: 'image', isSourceMode: false, imagePath: '/pics/a.png' },
        },
      ],
    });
    authorizeImageAssetMock.mockResolvedValue({ path: '/canonical/a.png' });
    toAssetUrlMock.mockReturnValue('asset://localhost/canonical/a.png');

    const session = await createSession();
    await session.restoreSession();

    const tab = tabs.tabs.find((item) => item.id === 'img');
    expect(tab?.view.imagePreviewUrl).toBe('asset://localhost/canonical/a.png');
  });

  it('会话读取失败时按空会话启动，不阻塞启动流程', async () => {
    readSessionMock.mockRejectedValue(new Error('boom'));

    const session = await createSession();
    const result = await session.restoreSession();

    expect(result.restored).toBe(false);
    expect(messageMock).not.toHaveBeenCalled();
  });

  it('flushSession 把快照写到当前窗口的会话文件', async () => {
    const tabs = await store();
    tabs.createUntitled(null);

    const session = await createSession();
    await session.restoreSession();
    await session.flushSession();

    expect(writeSessionMock).toHaveBeenCalled();
    const calls = writeSessionMock.mock.calls;
    const [label, payload] = calls[calls.length - 1] as [string, { activeTabId: string }];
    expect(label).toBe('main');
    expect(payload.activeTabId).toBe(tabs.activeTabId);
  });

  it('浅层变更后防抖写盘，恢复完成前不写', async () => {
    vi.useFakeTimers();
    try {
      const tabs = await store();
      const session = await createSession();

      // 恢复前：任何变更都不该落盘（否则空白占位会覆盖真实会话）
      session.scheduleWrite();
      await vi.advanceTimersByTimeAsync(1000);
      expect(writeSessionMock).not.toHaveBeenCalled();

      await session.restoreSession();
      tabs.createUntitled(null);
      // watch 回调按微任务调度，先让它跑完再推进定时器
      await nextTick();
      await vi.advanceTimersByTimeAsync(1000);

      expect(writeSessionMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('快照超出单标签上限时给出状态栏提示，不再超限后清除', async () => {
    const { MAX_TAB_SNAPSHOT_BYTES } = await import('../../stores/tabs');
    const tabs = await store();
    const session = await createSession();
    await session.restoreSession();

    const tabId = tabs.activeTabId;
    tabs.updateContent(tabId, 'a'.repeat(MAX_TAB_SNAPSHOT_BYTES + 1));
    tabs.markUserEdit();

    await session.flushSession();

    const [, payload] = writeSessionMock.mock.calls[0] as [string, { truncated: boolean }];
    expect(payload.truncated).toBe(true);
    expect(session.snapshotWarning.value).toContain('会话上限');

    tabs.updateContent(tabId, '小内容');
    await session.flushSession();

    expect(session.snapshotWarning.value).toBeNull();
  });

  it('写盘失败时不提示会话超限', async () => {
    const { MAX_TAB_SNAPSHOT_BYTES } = await import('../../stores/tabs');
    writeSessionMock.mockRejectedValue(new Error('disk full'));

    const tabs = await store();
    const session = await createSession();
    await session.restoreSession();
    const tabId = tabs.activeTabId;
    tabs.updateContent(tabId, 'a'.repeat(MAX_TAB_SNAPSHOT_BYTES + 1));
    tabs.markUserEdit();

    await session.flushSession();

    expect(session.snapshotWarning.value).toBeNull();
  });
});
