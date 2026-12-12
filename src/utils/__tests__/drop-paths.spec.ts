import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimDrop,
  classifyDroppedPaths,
  extractDropPaths,
  isDocumentDropPath,
  isImageDropPath,
  resetDropClaims,
} from '../drop-paths';

function fakeDataTransfer(entries: Record<string, string>): DataTransfer {
  return {
    getData: (type: string) => entries[type] ?? '',
  } as unknown as DataTransfer;
}

describe('drop path classification', () => {
  it('recognizes markdown, text and code files', () => {
    expect(isDocumentDropPath('/notes/a.md')).toBe(true);
    expect(isDocumentDropPath('/notes/a.markdown')).toBe(true);
    expect(isDocumentDropPath('/notes/a.txt')).toBe(true);
    expect(isDocumentDropPath('/notes/main.rs')).toBe(true);
    expect(isDocumentDropPath('/notes/a.png')).toBe(false);
  });

  it('recognizes image extensions case-insensitively', () => {
    expect(isImageDropPath('/pics/photo.PNG')).toBe(true);
    expect(isImageDropPath('C:\\pics\\photo.webp')).toBe(true);
    expect(isImageDropPath('/notes/a.md')).toBe(false);
  });

  it('splits documents, images, folders and unknown files', () => {
    expect(
      classifyDroppedPaths([
        '/notes/a.md',
        '/pics/photo.png',
        '/projects/demo',
        '/notes/archive.xyz',
        '/notes/main.py',
      ]),
    ).toEqual({
      documents: ['/notes/a.md', '/notes/main.py'],
      images: ['/pics/photo.png'],
      folders: ['/projects/demo'],
    });
  });
});

describe('drop channel deduplication', () => {
  beforeEach(resetDropClaims);

  it('lets only the first of three channels handle one drag', () => {
    expect(claimDrop(['photo.png'], 'dom-fallback')).toBe(false);
    expect(claimDrop(['/pics/photo.png'], 'native')).toBe(true);
    expect(claimDrop(['photo.png'], 'dom')).toBe(true);
  });

  it('also deduplicates when native arrives before DOM', () => {
    expect(claimDrop(['/notes/a.md'], 'native')).toBe(false);
    expect(claimDrop(['a.md'], 'dom')).toBe(true);
  });

  it('does not deduplicate unrelated files or expired claims', () => {
    expect(claimDrop(['a.md'], 'native', 1000)).toBe(false);
    expect(claimDrop(['b.md'], 'dom', 1100)).toBe(false);
    expect(claimDrop(['/notes/c.md'], 'native', 1000 + 5000)).toBe(false);
  });
});

describe('extractDropPaths', () => {
  it('extracts absolute paths from file URLs', () => {
    const transfer = fakeDataTransfer({
      'text/uri-list': '# comment\nfile:///Users/me/notes/a.md\r\nfile:///Users/me/pics/photo%20one.png',
    });
    expect(extractDropPaths(transfer)).toEqual([
      '/Users/me/notes/a.md',
      '/Users/me/pics/photo one.png',
    ]);
  });

  it('normalizes Windows drive paths', () => {
    const transfer = fakeDataTransfer({ URL: 'file:///C:/Users/me/notes/a.md' });
    expect(extractDropPaths(transfer)).toEqual(['C:/Users/me/notes/a.md']);
  });

  it('ignores non-file URLs and empty data', () => {
    expect(extractDropPaths(fakeDataTransfer({ 'text/uri-list': 'https://example.com/a.md' }))).toEqual([]);
    expect(extractDropPaths(null)).toEqual([]);
  });
});
