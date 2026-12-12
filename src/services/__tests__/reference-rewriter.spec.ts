import { describe, expect, it } from 'vitest';

import {
  mapMovedPath,
  reverseMapMovedPath,
  rewriteRelativeReferences,
  type MovedPathPair,
} from '../reference-rewriter';

const move = (from: string, to: string): MovedPathPair => ({ from, to });

/** 单文档移动：文档自己换目录，用它自己的旧/新路径做映射。 */
function moveDoc(oldPath: string, newPath: string) {
  return [move(oldPath, newPath)];
}

describe('rewriteRelativeReferences', () => {
  it('文档自己换目录时重算图片的相对路径', () => {
    const result = rewriteRelativeReferences('![x](./.images/p.png)\n', {
      docPathBefore: '/ws/a.md',
      docPathAfter: '/ws/test/a.md',
      moved: moveDoc('/ws/a.md', '/ws/test/a.md'),
    });

    expect(result.changes).toBe(1);
    expect(result.content).toBe('![x](../.images/p.png)\n');
  });

  it('文档换目录后，原同目录附件指向上一级', () => {
    const result = rewriteRelativeReferences('[附件](./b.md)\n', {
      docPathBefore: '/ws/a.md',
      docPathAfter: '/ws/test/a.md',
      moved: moveDoc('/ws/a.md', '/ws/test/a.md'),
    });

    expect(result.content).toBe('[附件](../b.md)\n');
  });

  it('别人指向被移动文件的链接跟着改', () => {
    const result = rewriteRelativeReferences('见 [a](./notes/a.md)。\n', {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes/a.md', '/ws/test/a.md')],
    });

    expect(result.changes).toBe(1);
    expect(result.content).toBe('见 [a](./test/a.md)。\n');
  });

  it('路径型 wikilink 跟着改，basename 型不动', () => {
    const content = '[[./notes/a.md|a]] 与 [[笔记]]\n';
    const result = rewriteRelativeReferences(content, {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes/a.md', '/ws/test/a.md')],
    });

    expect(result.changes).toBe(1);
    expect(result.content).toBe('[[./test/a.md|a]] 与 [[笔记]]\n');
  });

  it('目录移动只给目录根：目录内文档的相对引用不变', () => {
    const content = '![x](./img/p.png)\n';
    const result = rewriteRelativeReferences(content, {
      docPathBefore: '/ws/notes/a.md',
      docPathAfter: '/ws/archive/notes/a.md',
      moved: [move('/ws/notes', '/ws/archive/notes')],
    });

    expect(result.changes).toBe(0);
    expect(result.content).toBe(content);
  });

  it('目录移动后，外部文档指向目录内文件的链接跟着改', () => {
    const result = rewriteRelativeReferences('[a](./notes/a.md)\n', {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes', '/ws/archive/notes')],
    });

    expect(result.content).toBe('[a](./archive/notes/a.md)\n');
  });

  it('文档与它引用的文件同时移动时，只算一次正确结果', () => {
    // notes/ 整体搬到 archive/notes/，文档与图片一起走，相对关系不变
    const result = rewriteRelativeReferences('![x](./img/p.png)\n', {
      docPathBefore: '/ws/notes/a.md',
      docPathAfter: '/ws/archive/notes/a.md',
      moved: [move('/ws/notes', '/ws/archive/notes')],
    });

    expect(result.changes).toBe(0);
  });

  it('保留锚点与链接标题', () => {
    const result = rewriteRelativeReferences('[a](./notes/a.md#sec "标题")\n', {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes/a.md', '/ws/test/a.md')],
    });

    expect(result.content).toBe('[a](./test/a.md#sec "标题")\n');
  });

  it('百分号编码的空格保持编码', () => {
    const result = rewriteRelativeReferences('![x](./my%20img.png)\n', {
      docPathBefore: '/ws/a.md',
      docPathAfter: '/ws/test/a.md',
      moved: moveDoc('/ws/a.md', '/ws/test/a.md'),
    });

    expect(result.content).toBe('![x](../my%20img.png)\n');
  });

  it('不碰外链、锚点、协议相对地址、绝对路径与代码', () => {
    const content = [
      '[http](https://example.com/a.md)',
      '[mail](mailto:a@b.com)',
      '[anchor](#sec)',
      '[proto](//cdn.example.com/a.png)',
      '[abs](/ws/notes/a.md)',
      '```md',
      '[a](./notes/a.md)',
      '```',
      '`[a](./notes/a.md)`',
      '',
    ].join('\n');

    const result = rewriteRelativeReferences(content, {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes/a.md', '/ws/test/a.md')],
    });

    expect(result.changes).toBe(0);
    expect(result.content).toBe(content);
  });

  it('围栏内的链接不动，围栏外的照改', () => {
    const content = ['```md', '[a](./notes/a.md)', '```', '[a](./notes/a.md)', ''].join('\n');
    const result = rewriteRelativeReferences(content, {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes/a.md', '/ws/test/a.md')],
    });

    expect(result.changes).toBe(1);
    expect(result.content).toBe('```md\n[a](./notes/a.md)\n```\n[a](./test/a.md)\n');
  });

  it('不相关的移动不产生任何改写', () => {
    const content = '[a](./other/a.md)\n';
    const result = rewriteRelativeReferences(content, {
      docPathBefore: '/ws/index.md',
      docPathAfter: '/ws/index.md',
      moved: [move('/ws/notes/b.md', '/ws/test/b.md')],
    });

    expect(result.changes).toBe(0);
    expect(result.content).toBe(content);
  });

  it('Windows 反斜杠路径同样生效', () => {
    const result = rewriteRelativeReferences('![x](.\\img\\p.png)\n', {
      docPathBefore: 'C:\\ws\\a.md',
      docPathAfter: 'C:\\ws\\test\\a.md',
      moved: moveDoc('C:\\ws\\a.md', 'C:\\ws\\test\\a.md'),
    });

    expect(result.content).toBe('![x](../img/p.png)\n');
  });
});

describe('mapMovedPath / reverseMapMovedPath', () => {
  const pairs = [move('/ws/notes', '/ws/archive/notes')];

  it('目录前缀映射到新位置', () => {
    expect(mapMovedPath('/ws/notes/a.md', pairs)).toBe('/ws/archive/notes/a.md');
    expect(mapMovedPath('/ws/notes/sub/a.md', pairs)).toBe('/ws/archive/notes/sub/a.md');
  });

  it('不相关路径返回 null', () => {
    expect(mapMovedPath('/ws/other/a.md', pairs)).toBeNull();
    expect(mapMovedPath('/ws/notes-archive/a.md', pairs)).toBeNull();
  });

  it('反推移动前的路径（已落盘文档算基准目录用）', () => {
    expect(reverseMapMovedPath('/ws/archive/notes/sub/a.md', pairs)).toBe('/ws/notes/sub/a.md');
    expect(reverseMapMovedPath('/ws/index.md', pairs)).toBeNull();
  });
});
