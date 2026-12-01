/**
 * serializeFragment 测试：选区片段 → Markdown。
 *
 * 关键回归：选区落在段落内部时，doc.slice() 得到的片段只含裸行内节点
 * （没有外层 paragraph）。早期实现直接 renderNode 行内节点会输出空串，
 * 导致 AI Dock 的 @ 引用恒判定「没有选中内容」。
 */
import { describe, it, expect } from 'vitest';
import { Schema } from '@tiptap/pm/model';
import { parseMarkdown } from '../parser';
import { serializeFragment } from '../serializer';

function createSchema(): Schema {
  return new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: {
        group: 'block',
        content: 'inline*',
        parseDOM: [{ tag: 'p' }],
        toDOM: () => ['p', 0],
      },
      heading: {
        group: 'block',
        content: 'inline*',
        attrs: { level: { default: 1 } },
        defining: true,
        toDOM: () => ['h2', 0],
      },
      blockquote: {
        group: 'block',
        content: 'block+',
        parseDOM: [{ tag: 'blockquote' }],
        toDOM: () => ['blockquote', 0],
      },
      text: { group: 'inline' },
      hardBreak: {
        inline: true,
        group: 'inline',
        selectable: false,
        toDOM: () => ['br'],
      },
    },
    marks: {
      bold: { toDOM: () => ['strong', 0] },
      italic: { toDOM: () => ['em', 0] },
    },
  });
}

const schema = createSchema();

/** 从纯文本构造一篇文章的 doc（非空段落）。 */
function docOf(markdown: string) {
  return parseMarkdown(schema, markdown);
}

describe('serializeFragment', () => {
  it('serializes a selection inside one paragraph (bare inline nodes)', () => {
    const doc = docOf('Hello wonderful world');
    // 选区覆盖段落内容的 1..6（"Hello"），片段里只有行内 text 节点。
    const slice = doc.slice(1, 6);
    expect(slice.content.firstChild?.isInline).toBe(true);

    const output = serializeFragment(slice.content);
    expect(output.trim()).toBe('Hello');
  });

  it('keeps inline marks when selecting part of a paragraph', () => {
    const doc = docOf('这是 **重点** 内容');
    // 选中包含粗体标记的片段。
    const text = doc.textContent;
    const start = 1;
    const end = start + text.length;
    const output = serializeFragment(doc.slice(start, end).content);
    expect(output).toContain('**重点**');
  });

  it('serializes a full block selection with blank line between blocks', () => {
    const doc = docOf('第一段\n\n## 标题\n\n第二段');
    const output = serializeFragment(doc.slice(0, doc.content.size).content);
    expect(output).toContain('第一段');
    expect(output).toContain('## 标题');
    expect(output).toContain('第二段');
  });

  it('handles a mixed selection of inline then block nodes', () => {
    const doc = docOf('开头文字\n\n## 跟随标题');
    // 从第一段中间到标题结束：片段同时含行内节点与块节点。
    const output = serializeFragment(doc.slice(1, doc.content.size).content);
    expect(output).toContain('开头文字');
    expect(output).toContain('## 跟随标题');
  });

  it('never returns a blank string for a non-empty paragraph selection', () => {
    const doc = docOf('任意一段有内容的文字');
    for (let to = 2; to <= doc.content.size; to += 1) {
      const output = serializeFragment(doc.slice(1, to).content);
      expect(output.trim().length).toBeGreaterThan(0);
    }
  });
});
