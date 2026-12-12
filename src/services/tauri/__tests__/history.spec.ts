import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TAURI_COMMANDS } from '../command-names';

const invokeCommandMock = vi.hoisted(() => vi.fn());

vi.mock('../client', () => ({
  invokeCommand: invokeCommandMock,
}));

describe('tauri document history service', () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it('lists history entries with only the document path', async () => {
    const entries = [
      { id: 'notes.20251212-120000.md', createdAtMs: 1, size: 12, digestMissing: false },
    ];
    invokeCommandMock.mockResolvedValueOnce(entries);
    const { listDocumentHistory } = await import('../history');

    await expect(listDocumentHistory('/tmp/notes.md')).resolves.toBe(entries);
    expect(invokeCommandMock).toHaveBeenCalledWith(TAURI_COMMANDS.listDocumentHistory, {
      path: '/tmp/notes.md',
    });
  });

  it('reads a single snapshot by id', async () => {
    const payload = { content: '# old', encoding: 'utf-8', sha256: 'abc' };
    invokeCommandMock.mockResolvedValueOnce(payload);
    const { readDocumentHistory } = await import('../history');

    await expect(readDocumentHistory('/tmp/notes.md', 'notes.1.md')).resolves.toBe(payload);
    expect(invokeCommandMock).toHaveBeenCalledWith(TAURI_COMMANDS.readDocumentHistory, {
      path: '/tmp/notes.md',
      id: 'notes.1.md',
    });
  });

  it('restores as copy by default and requires explicit overwrite confirmation', async () => {
    const result = { path: '/tmp/notes.restored-1.md', lastModifiedMs: 5 };
    invokeCommandMock.mockResolvedValueOnce(result);
    const { restoreDocumentHistory } = await import('../history');

    await expect(
      restoreDocumentHistory('/tmp/notes.md', 'notes.1.md', 'saveAs'),
    ).resolves.toBe(result);
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      TAURI_COMMANDS.restoreDocumentHistory,
      {
        path: '/tmp/notes.md',
        id: 'notes.1.md',
        mode: 'saveAs',
        targetPath: undefined,
        confirmOverwrite: false,
      },
    );

    invokeCommandMock.mockResolvedValueOnce({ path: '/tmp/notes.md', lastModifiedMs: 6 });
    await restoreDocumentHistory('/tmp/notes.md', 'notes.1.md', 'overwrite', undefined, true);
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      TAURI_COMMANDS.restoreDocumentHistory,
      {
        path: '/tmp/notes.md',
        id: 'notes.1.md',
        mode: 'overwrite',
        targetPath: undefined,
        confirmOverwrite: true,
      },
    );
  });

  it('routes delete and clear to their own commands', async () => {
    invokeCommandMock.mockResolvedValue(undefined);
    const { deleteDocumentHistory, clearDocumentHistory } = await import('../history');

    await deleteDocumentHistory('/tmp/notes.md', 'notes.1.md');
    await clearDocumentHistory('/tmp/notes.md');

    expect(invokeCommandMock).toHaveBeenNthCalledWith(1, TAURI_COMMANDS.deleteDocumentHistory, {
      path: '/tmp/notes.md',
      id: 'notes.1.md',
    });
    expect(invokeCommandMock).toHaveBeenNthCalledWith(2, TAURI_COMMANDS.clearDocumentHistory, {
      path: '/tmp/notes.md',
    });
  });
});
