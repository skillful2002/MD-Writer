// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { canMoveInto, resolveDropTargetDir, type TreeEntryKind } from '../tree-entry-drag';

function entry(path: string, kind: TreeEntryKind = 'markdown') {
  return { path, kind };
}

describe('canMoveInto', () => {
  it('文件可以移进任意其它目录', () => {
    expect(canMoveInto(entry('/ws/a.md'), '/ws/test')).toBe(true);
    expect(canMoveInto(entry('/ws/a.md'), '/ws/deep/nested')).toBe(true);
  });

  it('已经在目标目录里视为无效落点（避免空移动触发 watcher）', () => {
    expect(canMoveInto(entry('/ws/a.md'), '/ws')).toBe(false);
    expect(canMoveInto(entry('/ws/a.md'), '/ws/')).toBe(false);
    expect(canMoveInto(entry('/ws/sub/a.md'), '/ws/sub')).toBe(false);
  });

  it('目标为空或与源相同都拒绝', () => {
    expect(canMoveInto(entry('/ws/a.md'), '')).toBe(false);
    expect(canMoveInto(entry('/ws/test', 'directory'), '/ws/test')).toBe(false);
    expect(canMoveInto(entry('/ws/test', 'directory'), '/ws/test/')).toBe(false);
  });

  it('目录不能移进自己的子树', () => {
    expect(canMoveInto(entry('/ws/test', 'directory'), '/ws/test/inner')).toBe(false);
    expect(canMoveInto(entry('/ws/test', 'directory'), '/ws/test/inner/deep')).toBe(false);
  });

  it('目录可以移进兄弟目录', () => {
    expect(canMoveInto(entry('/ws/test', 'directory'), '/ws/other')).toBe(true);
  });

  it('前缀相近但不构成子树的路径不算子树', () => {
    expect(canMoveInto(entry('/ws/test', 'directory'), '/ws/test2')).toBe(true);
  });

  it('Windows 反斜杠路径同样生效', () => {
    expect(canMoveInto(entry('C:\\ws\\a.md'), 'C:\\ws')).toBe(false);
    expect(canMoveInto(entry('C:\\ws\\a.md'), 'C:\\ws\\test')).toBe(true);
    expect(canMoveInto(entry('C:\\ws\\test', 'directory'), 'C:\\ws\\test\\inner')).toBe(false);
  });
});

describe('空白区移回根目录', () => {
  it('子目录里的文件 / 目录可以移回根目录', () => {
    expect(canMoveInto(entry('/ws/sub/a.md'), '/ws')).toBe(true);
    expect(canMoveInto(entry('/ws/a/b', 'directory'), '/ws')).toBe(true);
  });

  it('已经在根目录里的条目不点亮（空移动）', () => {
    expect(canMoveInto(entry('/ws/a.md'), '/ws')).toBe(false);
    expect(canMoveInto(entry('/ws/sub', 'directory'), '/ws')).toBe(false);
  });
});

describe('resolveDropTargetDir', () => {
  it('目录行落到它自己', () => {
    expect(resolveDropTargetDir({ path: '/ws/test', is_dir: true })).toBe('/ws/test');
  });

  it('文件行落到它所在文件夹（文件行也当落点，好拖）', () => {
    expect(resolveDropTargetDir({ path: '/ws/test/a.md', is_dir: false })).toBe('/ws/test');
    expect(resolveDropTargetDir({ path: 'C:\\ws\\test\\a.md', is_dir: false })).toBe('C:\\ws\\test');
  });

  it('根目录下的文件与取不到父目录的路径返回 null', () => {
    expect(resolveDropTargetDir({ path: 'a.md', is_dir: false })).toBeNull();
    expect(resolveDropTargetDir({ path: '/a.md', is_dir: false })).toBeNull();
  });

  it('文件行的落点再交给 canMoveInto 判定：同目录不点亮', () => {
    // 把 /ws/a.md 拖到 /ws/b.md 上 → 目标目录 /ws 就是源所在目录，属于空操作
    expect(canMoveInto(entry('/ws/a.md'), resolveDropTargetDir({ path: '/ws/b.md', is_dir: false })!))
      .toBe(false);
    // 拖到 /ws/test/b.md 上 → 目标目录 /ws/test，合法
    expect(
      canMoveInto(entry('/ws/a.md'), resolveDropTargetDir({ path: '/ws/test/b.md', is_dir: false })!),
    ).toBe(true);
  });
});
