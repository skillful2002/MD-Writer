import { describe, expect, it } from 'vitest';

import { basename, dirname, isAbsolutePath, resolveFrom } from '../path';

describe('isAbsolutePath', () => {
  it('recognizes posix roots, drive letters and UNC shares', () => {
    expect(isAbsolutePath('/ws/a.md')).toBe(true);
    expect(isAbsolutePath('C:\\ws\\a.md')).toBe(true);
    expect(isAbsolutePath('d:/ws/a.md')).toBe(true);
    expect(isAbsolutePath('\\\\server\\share\\a.md')).toBe(true);
  });

  it('rejects relative paths and empty input', () => {
    expect(isAbsolutePath('./a.md')).toBe(false);
    expect(isAbsolutePath('../a.md')).toBe(false);
    expect(isAbsolutePath('notes/a.md')).toBe(false);
    expect(isAbsolutePath('   ')).toBe(false);
  });
});

describe('resolveFrom', () => {
  it('resolves same-directory and nested targets', () => {
    expect(resolveFrom('/ws/blog', './a.md')).toBe('/ws/blog/a.md');
    expect(resolveFrom('/ws/blog', './notes/a.md')).toBe('/ws/blog/notes/a.md');
    expect(resolveFrom('/ws/blog', 'notes/a.md')).toBe('/ws/blog/notes/a.md');
  });

  it('walks up with ..', () => {
    expect(resolveFrom('/ws/blog', '../a.md')).toBe('/ws/a.md');
    expect(resolveFrom('/ws/blog/draft', '../../a.md')).toBe('/ws/a.md');
  });

  it('stops at the root instead of over-shooting', () => {
    expect(resolveFrom('/ws', '../../../a.md')).toBe('/a.md');
  });

  it('drops redundant . segments', () => {
    expect(resolveFrom('/ws', './notes/./a.md')).toBe('/ws/notes/a.md');
  });

  it('keeps absolute targets untouched', () => {
    expect(resolveFrom('/ws/blog', '/other/a.md')).toBe('/other/a.md');
    expect(resolveFrom('/ws/blog', 'C:\\other\\a.md')).toBe('C:\\other\\a.md');
  });

  it('normalizes separators and preserves the drive letter', () => {
    expect(resolveFrom('C:\\ws\\blog', './notes\\a.md')).toBe('C:/ws/blog/notes/a.md');
    expect(resolveFrom('C:\\ws', '../a.md')).toBe('C:/a.md');
  });

  it('returns a bare relative path when baseDir is empty', () => {
    expect(resolveFrom('', './a.md')).toBe('a.md');
  });

  it('returns empty string for an empty target', () => {
    expect(resolveFrom('/ws', '  ')).toBe('');
  });
});

describe('dirname / basename', () => {
  it('handles both separators', () => {
    expect(dirname('/ws/blog/a.md')).toBe('/ws/blog');
    expect(dirname('C:\\ws\\a.md')).toBe('C:\\ws');
    expect(basename('/ws/blog/a.md')).toBe('a.md');
    expect(basename('C:\\ws\\a.md')).toBe('a.md');
  });
});
