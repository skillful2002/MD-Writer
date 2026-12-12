import { describe, expect, it } from 'vitest';
import { createMarkdownCompatSchema } from '../compat-schema';
import { parseMarkdown } from '../parser';
import { serializeMarkdown } from '../serializer';

describe('[TOC] markdown syntax', () => {
  const schema = createMarkdownCompatSchema();

  it('parses a standalone [TOC] line into a tocBlock node', () => {
    const doc = parseMarkdown(schema, '# Title\n\n[TOC]\n\n## Section\n');
    expect(doc.childCount).toBe(3);
    expect(doc.child(1).type.name).toBe('tocBlock');
    expect(doc.child(1).type.spec.atom).toBe(true);
  });

  it('round-trips [TOC] in the middle of a document', () => {
    const markdown = '# Title\n\n[TOC]\n\n## Section\n\nBody text.\n';
    const doc = parseMarkdown(schema, markdown);
    expect(serializeMarkdown(doc)).toBe(markdown);
  });

  it('ignores [TOC] embedded in a paragraph', () => {
    const doc = parseMarkdown(schema, 'see [TOC] here\n');
    expect(doc.child(0).type.name).toBe('paragraph');
    // 行内位置保持普通文本（序列化器按 Markdown 规则转义方括号）
    expect(serializeMarkdown(doc)).toContain('TOC');
  });
});
