import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { APP_EVENT_NAMES } from '../../services/tauri/event-names';
import { resetDropClaims } from '../../utils/drop-paths';

const messageMock = vi.fn();
const consumeStartupOpenRequestMock = vi.fn();
const consumeWindowOpenRequestMock = vi.fn();
const destroyCurrentWindowMock = vi.fn();
const isCurrentWindowFullscreenMock = vi.fn();
const notifyFrontendReadyMock = vi.fn();
const openEditorWindowMock = vi.fn();
const setCurrentWindowFullscreenMock = vi.fn();
const setCurrentWindowTitleMock = vi.fn();
const saveAllWindowStateMock = vi.fn();
const listeners = new Map<string, (payload: unknown) => void | Promise<void>>();

function createListenerMock(eventName: string) {
  return vi.fn(async (handler: (payload: unknown) => void | Promise<void>) => {
    listeners.set(eventName, handler);
    return () => {
      listeners.delete(eventName);
    };
  });
}

vi.mock('../../services/tauri/dialog', () => ({
  message: messageMock,
}));

vi.mock('../../services/tauri/events', () => ({
  listenAppOpenPaths: createListenerMock(APP_EVENT_NAMES.appOpenPaths),
  listenAppDropPaths: createListenerMock(APP_EVENT_NAMES.appDropPaths),
  listenWindowCloseRequested: createListenerMock(APP_EVENT_NAMES.windowCloseRequested),
}));

vi.mock('../../services/tauri/window', () => ({
  consumeStartupOpenRequest: consumeStartupOpenRequestMock,
  consumeWindowOpenRequest: consumeWindowOpenRequestMock,
  destroyCurrentWindow: destroyCurrentWindowMock,
  isCurrentWindowFullscreen: isCurrentWindowFullscreenMock,
  notifyFrontendReady: notifyFrontendReadyMock,
  openEditorWindow: openEditorWindowMock,
  setCurrentWindowFullscreen: setCurrentWindowFullscreenMock,
  setCurrentWindowTitle: setCurrentWindowTitleMock,
}));

vi.mock('../../services/tauri/window-state', () => ({
  saveAllWindowState: saveAllWindowStateMock,
}));

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onUnmounted: vi.fn(),
  };
});

describe('useAppWindowSession', () => {
  beforeEach(() => {
    listeners.clear();
    messageMock.mockReset();
    consumeStartupOpenRequestMock.mockReset();
    consumeWindowOpenRequestMock.mockReset();
    destroyCurrentWindowMock.mockReset();
    isCurrentWindowFullscreenMock.mockReset();
    notifyFrontendReadyMock.mockReset();
    notifyFrontendReadyMock.mockResolvedValue(null);
    openEditorWindowMock.mockReset();
    setCurrentWindowFullscreenMock.mockReset();
    setCurrentWindowTitleMock.mockReset();
    setCurrentWindowTitleMock.mockResolvedValue(undefined);
    saveAllWindowStateMock.mockReset();
    saveAllWindowStateMock.mockResolvedValue(undefined);
    resetDropClaims();
  });

  it('consumes startup and new-window open requests on setup', async () => {
    const openDocument = vi.fn();
    consumeStartupOpenRequestMock.mockResolvedValue({
      paths: ['/tmp/startup.md'],
      source: 'startup',
    });
    consumeWindowOpenRequestMock.mockResolvedValue({
      paths: ['/tmp/window.md'],
      source: 'new-window',
    });

    const { useAppWindowSession } = await import('../useAppWindowSession');
    const session = useAppWindowSession({
      openDocument,
      getDirtyTabs: () => [],
      saveAllDocuments: vi.fn(),
      windowTitle: ref('Demo'),
    });

    await session.setup();

    expect(setCurrentWindowTitleMock).toHaveBeenCalledWith('Demo');
    expect(openDocument).toHaveBeenCalledWith('/tmp/startup.md');
    expect(openDocument).toHaveBeenCalledWith('/tmp/window.md');
    expect(notifyFrontendReadyMock).toHaveBeenCalled();
    expect(listeners.has(APP_EVENT_NAMES.appDropPaths)).toBe(true);
  });

  it('opens a request that arrives before the frontend ready handshake', async () => {
    const openDocument = vi.fn();
    consumeStartupOpenRequestMock.mockResolvedValue(null);
    consumeWindowOpenRequestMock.mockResolvedValue(null);
    notifyFrontendReadyMock.mockResolvedValue({
      paths: ['/tmp/os-open.md'],
      source: 'os-open',
    });

    const { useAppWindowSession } = await import('../useAppWindowSession');
    const session = useAppWindowSession({
      openDocument,
      getDirtyTabs: () => [],
      saveAllDocuments: vi.fn(),
      windowTitle: ref('Demo'),
    });

    await session.setup();

    expect(openDocument).toHaveBeenCalledWith('/tmp/os-open.md');
  });

  it('routes dropped paths to open document, insert image and open folder', async () => {
    const openDocument = vi.fn();
    const insertImage = vi.fn();
    const openFolder = vi.fn();
    consumeStartupOpenRequestMock.mockResolvedValue(null);
    consumeWindowOpenRequestMock.mockResolvedValue(null);

    const { useAppWindowSession } = await import('../useAppWindowSession');
    const session = useAppWindowSession({
      openDocument,
      insertImage,
      openFolder,
      getDirtyTabs: () => [],
      saveAllDocuments: vi.fn(),
      windowTitle: ref('Demo'),
    });
    await session.setup();

    await listeners.get(APP_EVENT_NAMES.appDropPaths)?.([
      '/notes/a.md',
      '/notes/main.rs',
      '/pics/photo.png',
      '/projects/demo',
      '/notes/archive.xyz',
    ]);

    expect(openDocument).toHaveBeenCalledWith('/notes/a.md');
    expect(openDocument).toHaveBeenCalledWith('/notes/main.rs');
    expect(insertImage).toHaveBeenCalledWith('/pics/photo.png');
    expect(openFolder).toHaveBeenCalledWith('/projects/demo');
    expect(openDocument).not.toHaveBeenCalledWith('/notes/archive.xyz');
  });

  it('ignores an empty drop payload', async () => {
    const openDocument = vi.fn();
    consumeStartupOpenRequestMock.mockResolvedValue(null);
    consumeWindowOpenRequestMock.mockResolvedValue(null);

    const { useAppWindowSession } = await import('../useAppWindowSession');
    const session = useAppWindowSession({
      openDocument,
      getDirtyTabs: () => [],
      saveAllDocuments: vi.fn(),
      windowTitle: ref('Demo'),
    });
    await session.setup();

    await listeners.get(APP_EVENT_NAMES.appDropPaths)?.([]);
    expect(openDocument).not.toHaveBeenCalled();
  });

  it('saves and closes after a close request confirms save', async () => {
    const saveAllDocuments = vi.fn().mockResolvedValue(true);
    consumeStartupOpenRequestMock.mockResolvedValue(null);
    consumeWindowOpenRequestMock.mockResolvedValue(null);
    messageMock.mockResolvedValueOnce('保存');

    const { useAppWindowSession } = await import('../useAppWindowSession');
    const session = useAppWindowSession({
      openDocument: vi.fn(),
      getDirtyTabs: () => [{ id: 'tab-1', name: 'demo.md' }],
      saveAllDocuments,
      windowTitle: ref('Dirty'),
    });

    await session.setup();
    await listeners.get(APP_EVENT_NAMES.windowCloseRequested)?.(null);

    expect(saveAllDocuments).toHaveBeenCalled();
    expect(saveAllWindowStateMock).toHaveBeenCalled();
    expect(destroyCurrentWindowMock).toHaveBeenCalled();
  });

  it('discards and closes after close request chooses not to save', async () => {
    const saveAllDocuments = vi.fn();
    consumeStartupOpenRequestMock.mockResolvedValue(null);
    consumeWindowOpenRequestMock.mockResolvedValue(null);
    messageMock.mockResolvedValueOnce('不保存');

    const { useAppWindowSession } = await import('../useAppWindowSession');
    const session = useAppWindowSession({
      openDocument: vi.fn(),
      getDirtyTabs: () => [{ id: 'tab-1', name: 'demo.md' }],
      saveAllDocuments,
      windowTitle: ref('Dirty'),
    });

    await session.setup();
    await listeners.get(APP_EVENT_NAMES.windowCloseRequested)?.(null);

    expect(saveAllDocuments).not.toHaveBeenCalled();
    expect(saveAllWindowStateMock).toHaveBeenCalled();
    expect(destroyCurrentWindowMock).toHaveBeenCalled();
  });
});
