import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listMock, readMock, writeMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  readMock: vi.fn(),
  writeMock: vi.fn(),
}));

vi.mock('../tauri/workspace', () => ({
  listWorkspaceEntries: listMock,
  readTextFile: readMock,
  writeTextFile: writeMock,
}));

import { rewriteWorkspaceReferences } from '../reference-rewriter-io';

const tree: Record<string, Array<{ name: string; path: string; kind: string }>> = {
  '/ws': [
    { name: 'notes', path: '/ws/notes', kind: 'directory' },
    { name: 'a.md', path: '/ws/a.md', kind: 'markdown' },
    { name: '.images', path: '/ws/.images', kind: 'directory' },
  ],
  '/ws/notes': [{ name: 'b.md', path: '/ws/notes/b.md', kind: 'markdown' }],
  '/ws/.images': [{ name: 'p.png', path: '/ws/.images/p.png', kind: 'image' }],
};

const contents: Record<string, string> = {
  '/ws/a.md': '# a\n',
  '/ws/notes/b.md': '见 [a](./a.md)\n',
};

describe('rewriteWorkspaceReferences', () => {
  beforeEach(() => {
    listMock.mockReset();
    readMock.mockReset();
    writeMock.mockReset();
    listMock.mockImplementation(async (dir: string) => tree[dir] ?? []);
    readMock.mockImplementation(async (path: string) => {
      if (!(path in contents)) throw new Error('not found');
      return contents[path];
    });
    writeMock.mockResolvedValue(undefined);
  });

  it('只重写真正引用到被移动文件的文档', async () => {
    const result = await rewriteWorkspaceReferences({
      rootFolder: '/ws',
      moved: [{ from: '/ws/notes/a.md', to: '/ws/test/a.md' }],
    });

    expect(result).toEqual({ files: 1, changes: 1 });
    expect(writeMock).toHaveBeenCalledTimes(1);
    expect(writeMock).toHaveBeenCalledWith('/ws/notes/b.md', '见 [a](../test/a.md)\n');
  });

  it('已打开的标签走内存缓冲，不再动磁盘', async () => {
    const result = await rewriteWorkspaceReferences({
      rootFolder: '/ws',
      moved: [{ from: '/ws/notes/a.md', to: '/ws/test/a.md' }],
      skipPaths: ['/ws/a.md', '/ws/notes/b.md'],
    });

    expect(result).toEqual({ files: 0, changes: 0 });
    expect(writeMock).not.toHaveBeenCalled();
  });

  it('跳过隐藏目录，不进入 .images', async () => {
    await rewriteWorkspaceReferences({
      rootFolder: '/ws',
      moved: [{ from: '/ws/notes/a.md', to: '/ws/test/a.md' }],
    });

    expect(listMock).not.toHaveBeenCalledWith('/ws/.images');
  });

  it('读不出来的文件跳过，不影响其它文件', async () => {
    readMock.mockImplementation(async (path: string) => {
      if (path === '/ws/a.md') throw new Error('非 UTF-8');
      return contents[path] ?? '';
    });

    const result = await rewriteWorkspaceReferences({
      rootFolder: '/ws',
      moved: [{ from: '/ws/notes/a.md', to: '/ws/test/a.md' }],
    });

    expect(result).toEqual({ files: 1, changes: 1 });
  });

  it('没有移动映射时直接返回', async () => {
    const result = await rewriteWorkspaceReferences({ rootFolder: '/ws', moved: [] });
    expect(result).toEqual({ files: 0, changes: 0 });
    expect(listMock).not.toHaveBeenCalled();
  });
});
