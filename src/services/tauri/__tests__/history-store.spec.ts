import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TAURI_COMMANDS } from '../command-names';

const invokeCommandMock = vi.hoisted(() => vi.fn());

vi.mock('../client', () => ({
  invokeCommand: invokeCommandMock,
}));

describe('recent history persistence', () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it('removeRecentFolder drops only the target folder and keeps other history fields', async () => {
    const { removeRecentFolder } = await import('../history-store');
    invokeCommandMock.mockImplementation((command: string) => {
      if (command === TAURI_COMMANDS.readAppHistory) {
        return Promise.resolve({
          recentFolders: [
            { path: '/gone', name: 'gone', lastOpened: 3 },
            { path: '/keep', name: 'keep', lastOpened: 2 },
          ],
          recentFiles: [{ path: '/a.md', name: 'a', lastOpened: 1 }],
          foldedHeadings: { '/a.md': ['h1'] },
        });
      }
      return Promise.resolve(undefined);
    });

    await removeRecentFolder('/gone');

    expect(invokeCommandMock).toHaveBeenCalledWith(TAURI_COMMANDS.writeAppHistory, {
      container: {
        recentFolders: [{ path: '/keep', name: 'keep', lastOpened: 2 }],
        recentFiles: [{ path: '/a.md', name: 'a', lastOpened: 1 }],
        foldedHeadings: { '/a.md': ['h1'] },
      },
    });
  });

  it('removeRecentFile drops only the target file', async () => {
    const { removeRecentFile } = await import('../history-store');
    invokeCommandMock.mockImplementation((command: string) => {
      if (command === TAURI_COMMANDS.readAppHistory) {
        return Promise.resolve({
          recentFolders: [{ path: '/dir', name: 'dir', lastOpened: 4 }],
          recentFiles: [
            { path: '/gone.md', name: 'gone', lastOpened: 3 },
            { path: '/keep.md', name: 'keep', lastOpened: 2 },
          ],
        });
      }
      return Promise.resolve(undefined);
    });

    await removeRecentFile('/gone.md');

    expect(invokeCommandMock).toHaveBeenCalledWith(TAURI_COMMANDS.writeAppHistory, {
      container: {
        recentFolders: [{ path: '/dir', name: 'dir', lastOpened: 4 }],
        recentFiles: [{ path: '/keep.md', name: 'keep', lastOpened: 2 }],
      },
    });
  });
});
