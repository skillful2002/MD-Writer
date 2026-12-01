import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  filterSessionsByFolder,
  folderOfFile,
  normalizeFolderPath,
  useAiSessionHistory,
} from '../useAiSessionHistory';
import type { AiSessionSummary, AiSessionDto } from '../../services/tauri/ai';

const historyMocks = vi.hoisted(() => ({
  aiListSessions: vi.fn(),
  aiLoadSession: vi.fn(),
}));

vi.mock('../../services/tauri/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/tauri/ai')>();
  return {
    ...actual,
    aiListSessions: historyMocks.aiListSessions,
    aiLoadSession: historyMocks.aiLoadSession,
  };
});

function session(id: string, folderPath?: string | null, updatedAtMs = 100): AiSessionSummary {
  return {
    id,
    feature: 'chat',
    title: id,
    status: 'active',
    updatedAtMs,
    folderPath,
  };
}

describe('useAiSessionHistory folder helpers', () => {
  it('normalizes separators and trailing slashes', () => {
    expect(normalizeFolderPath('/Users/a/notes/')).toBe('/Users/a/notes');
    expect(normalizeFolderPath('C:\\docs\\notes\\')).toBe('C:/docs/notes');
    expect(normalizeFolderPath('')).toBe('');
    expect(normalizeFolderPath(null)).toBe('');
  });

  it('derives the folder from the current file path', () => {
    expect(folderOfFile('/Users/a/notes/demo.md')).toBe('/Users/a/notes');
    expect(folderOfFile('C:\\docs\\notes\\demo.md')).toBe('C:/docs/notes');
    expect(folderOfFile(null)).toBe('');
  });

  it('filters sessions by folder and sorts by updatedAt descending', () => {
    const sessions = [
      session('old', '/Users/a/notes', 50),
      session('other', '/Users/a/other', 999),
      session('new', '/Users/a/notes/', 200),
      session('no-folder', null, 500),
    ];
    expect(filterSessionsByFolder(sessions, '/Users/a/notes').map((s) => s.id)).toEqual([
      'new',
      'old',
    ]);
    expect(filterSessionsByFolder(sessions, '/Users/a/other').map((s) => s.id)).toEqual(['other']);
    expect(filterSessionsByFolder(sessions, null)).toEqual([]);
  });
});

describe('useAiSessionHistory', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    historyMocks.aiListSessions.mockReset();
    historyMocks.aiLoadSession.mockReset();
  });

  it('loads only the current folder sessions and opens a session as active', async () => {
    const { useAiStore } = await import('../../stores/ai');
    historyMocks.aiListSessions.mockResolvedValue([
      session('mine', '/Users/a/notes', 200),
      session('other', '/Users/a/other', 999),
    ]);

    const detail: AiSessionDto = {
      id: 'mine',
      feature: 'chat',
      title: 'mine',
      providerId: 'p',
      modelId: 'm',
      sourceContext: [],
      messages: [],
      status: 'active',
      totalUsage: {},
      createdAtMs: 1,
      updatedAtMs: 200,
      folderPath: '/Users/a/notes',
      documentPath: '/Users/a/notes/demo.md',
    };
    historyMocks.aiLoadSession.mockResolvedValue(detail);

    const history = useAiSessionHistory(() => '/Users/a/notes/demo.md');
    await history.load();
    expect(history.folderSessions.value.map((s) => s.id)).toEqual(['mine']);

    const ok = await history.openSession('mine');
    expect(ok).toBe(true);
    const aiStore = useAiStore();
    expect(aiStore.activeSession?.id).toBe('mine');
  });

  it('returns empty sessions when no local file is open', async () => {
    const history = useAiSessionHistory(() => null);
    await history.load();
    expect(history.folderSessions.value).toEqual([]);
    expect(historyMocks.aiListSessions).not.toHaveBeenCalled();
  });

  it('clear() empties cached summaries without deleting them from disk', async () => {
    historyMocks.aiListSessions.mockResolvedValue([session('mine', '/Users/a/notes')]);
    const history = useAiSessionHistory(() => '/Users/a/notes/demo.md');
    await history.load();
    expect(history.folderSessions.value).toHaveLength(1);

    history.clear();
    expect(history.folderSessions.value).toEqual([]);
    expect(history.error.value).toBeNull();

    // 新文件夹重新加载仍能从磁盘拿到原会话（证明只是清缓存，未删除文件）。
    await history.load();
    expect(history.folderSessions.value).toHaveLength(1);
  });
});
