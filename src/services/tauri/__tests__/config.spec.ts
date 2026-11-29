import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TAURI_COMMANDS } from '../command-names';

const mocks = vi.hoisted(() => {
  const window = {
    setTitle: vi.fn(),
    destroy: vi.fn(),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    isFullscreen: vi.fn(),
    setFullscreen: vi.fn(),
    setTheme: vi.fn(),
  };

  return {
    window,
    getCurrentWindow: vi.fn(() => window),
    invokeCommand: vi.fn(),
    saveWindowState: vi.fn(),
  };
});

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: mocks.getCurrentWindow,
}));

vi.mock('@tauri-apps/plugin-window-state', () => ({
  saveWindowState: mocks.saveWindowState,
  StateFlags: {
    SIZE: 1,
    POSITION: 2,
    MAXIMIZED: 4,
    FULLSCREEN: 8,
  },
}));

vi.mock('../client', () => ({
  invokeCommand: mocks.invokeCommand,
}));

describe('tauri config service', () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
  });

  it('reads app settings through the config command', async () => {
    const container = {
      settings: { theme: 'light', configVersion: 6 },
      focusMode: true,
    };
    mocks.invokeCommand.mockResolvedValueOnce(container);

    const { readAppSettings } = await import('../config');

    await expect(readAppSettings()).resolves.toBe(container);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.readAppSettings);
  });

  it('writes app settings through the config command', async () => {
    const container = {
      settings: { theme: 'dark', configVersion: 6 },
      focusMode: false,
    };
    mocks.invokeCommand.mockResolvedValueOnce(undefined);

    const { writeAppSettings } = await import('../config');

    await writeAppSettings(container);

    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.writeAppSettings, {
      container,
    });
  });

  it('propagates structured errors from the config commands', async () => {
    const error = { code: 'io_error', message: '设置目录不可用' };
    mocks.invokeCommand.mockRejectedValueOnce(error);

    const { readAppSettings } = await import('../config');

    await expect(readAppSettings()).rejects.toEqual(error);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.readAppSettings);
  });
});

describe('tauri window service', () => {
  beforeEach(() => {
    Object.values(mocks.window).forEach((mock) => mock.mockReset());
    mocks.getCurrentWindow.mockClear();
    mocks.invokeCommand.mockReset();
  });

  it('routes current window operations through the window API', async () => {
    mocks.window.isFullscreen.mockResolvedValueOnce(false);

    const {
      destroyCurrentWindow,
      isCurrentWindowFullscreen,
      minimizeCurrentWindow,
      setCurrentWindowFullscreen,
      setCurrentWindowTheme,
      setCurrentWindowTitle,
      toggleCurrentWindowMaximize,
    } = await import('../window');

    await setCurrentWindowTitle('Demo');
    await minimizeCurrentWindow();
    await toggleCurrentWindowMaximize();
    await expect(isCurrentWindowFullscreen()).resolves.toBe(false);
    await setCurrentWindowFullscreen(true);
    await setCurrentWindowTheme('dark');
    await destroyCurrentWindow();

    expect(mocks.window.setTitle).toHaveBeenCalledWith('Demo');
    expect(mocks.window.minimize).toHaveBeenCalledWith();
    expect(mocks.window.toggleMaximize).toHaveBeenCalledWith();
    expect(mocks.window.isFullscreen).toHaveBeenCalledWith();
    expect(mocks.window.setFullscreen).toHaveBeenCalledWith(true);
    expect(mocks.window.setTheme).toHaveBeenCalledWith('dark');
    expect(mocks.window.destroy).toHaveBeenCalledWith();
  });

  it('routes native window commands through the command wrapper', async () => {
    const {
      consumeStartupOpenRequest,
      consumeWindowOpenRequest,
      notifyFrontendReady,
      openEditorWindow,
      printDocument,
      refreshNativeMenuShortcuts,
      revealStartupOpenLog,
      setCurrentWindowBackgroundColor,
    } = await import('../window');

    await setCurrentWindowBackgroundColor('#ffffff');
    await openEditorWindow('/tmp/demo.md');
    await printDocument();
    await refreshNativeMenuShortcuts({ 'file.save': 'CmdOrCtrl+S' });
    await revealStartupOpenLog();
    await consumeStartupOpenRequest();
    await notifyFrontendReady();
    await consumeWindowOpenRequest();

    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(
      1,
      TAURI_COMMANDS.setWindowBackgroundColor,
      { color: '#ffffff' },
    );
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(2, TAURI_COMMANDS.openEditorWindow, {
      path: '/tmp/demo.md',
    });
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(3, TAURI_COMMANDS.printDocument);
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(
      4,
      TAURI_COMMANDS.refreshNativeMenuShortcuts,
      { shortcuts: { 'file.save': 'CmdOrCtrl+S' } },
    );
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(5, TAURI_COMMANDS.revealStartupOpenLog);
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(
      6,
      TAURI_COMMANDS.consumeStartupOpenRequest,
    );
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(7, TAURI_COMMANDS.notifyFrontendReady);
    expect(mocks.invokeCommand).toHaveBeenNthCalledWith(
      8,
      TAURI_COMMANDS.consumeWindowOpenRequest,
    );
  });
});

describe('tauri window state service', () => {
  beforeEach(() => {
    mocks.saveWindowState.mockReset();
  });

  it('saves all current window state flags', async () => {
    const { saveAllWindowState } = await import('../window-state');

    await saveAllWindowState();

    expect(mocks.saveWindowState).toHaveBeenCalledWith(15);
  });
});

describe('tauri history service', () => {
  beforeEach(() => {
    mocks.invokeCommand.mockReset();
  });

  it('reads recent folders through the history command', async () => {
    const history = {
      recentFolders: [{ path: '/tmp/a', name: 'a', lastOpened: 1 }],
      recentFiles: [],
    };
    mocks.invokeCommand.mockResolvedValueOnce(history);

    const { getRecentFolders } = await import('../history-store');

    await expect(getRecentFolders()).resolves.toEqual([
      { path: '/tmp/a', name: 'a', lastOpened: 1 },
    ]);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.readAppHistory);
  });

  it('filters malformed history entries', async () => {
    mocks.invokeCommand.mockResolvedValueOnce({
      recentFolders: [
        { path: '/ok', name: 'ok', lastOpened: 1 },
        { path: '/no-name', lastOpened: 2 },
        'garbage',
        null,
      ],
      recentFiles: [],
    });

    const { getRecentFolders } = await import('../history-store');

    await expect(getRecentFolders()).resolves.toEqual([{ path: '/ok', name: 'ok', lastOpened: 1 }]);
  });

  it('adds a recent folder preserving the other list', async () => {
    let stored: AppHistoryContainer | undefined;
    mocks.invokeCommand.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === TAURI_COMMANDS.readAppHistory) {
        return stored ?? { recentFolders: [], recentFiles: [{ path: '/keep.md', name: 'keep', lastOpened: 9 }] };
      }
      if (command === TAURI_COMMANDS.writeAppHistory) {
        stored = args?.container as AppHistoryContainer;
      }
      return undefined;
    });

    const { addRecentFolder } = await import('../history-store');

    await addRecentFolder('/new', 'new');

    expect(stored?.recentFolders).toEqual([
      { path: '/new', name: 'new', lastOpened: expect.any(Number) },
    ]);
    expect(stored?.recentFiles).toEqual([
      { path: '/keep.md', name: 'keep', lastOpened: 9 },
    ]);
    expect(mocks.invokeCommand).toHaveBeenCalledWith(TAURI_COMMANDS.writeAppHistory, {
      container: stored,
    });
  });

  it('clears recent files preserving folders', async () => {
    let stored: AppHistoryContainer | undefined;
    mocks.invokeCommand.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === TAURI_COMMANDS.readAppHistory) {
        return stored ?? {
          recentFolders: [{ path: '/f', name: 'f', lastOpened: 1 }],
          recentFiles: [{ path: '/file.md', name: 'file', lastOpened: 2 }],
        };
      }
      if (command === TAURI_COMMANDS.writeAppHistory) {
        stored = args?.container as AppHistoryContainer;
      }
      return undefined;
    });

    const { clearRecentFiles } = await import('../history-store');

    await clearRecentFiles();

    expect(stored?.recentFiles).toEqual([]);
    expect(stored?.recentFolders).toEqual([{ path: '/f', name: 'f', lastOpened: 1 }]);
  });

  it('propagates structured errors from history commands', async () => {
    const error = { code: 'io_error', message: '历史目录不可用' };
    mocks.invokeCommand.mockRejectedValueOnce(error);

    const { getRecentFiles } = await import('../history-store');

    await expect(getRecentFiles()).rejects.toEqual(error);
  });
});

interface AppHistoryContainer {
  recentFolders: unknown;
  recentFiles: unknown;
}
