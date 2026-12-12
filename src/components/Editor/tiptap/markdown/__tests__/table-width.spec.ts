import { describe, expect, it } from 'vitest';
import { createMarkdownCompatSchema } from '../compat-schema';
import { parseMarkdown } from '../parser';
import { serializeMarkdown } from '../serializer';

describe('table column widths', () => {
  const schema = createMarkdownCompatSchema();

  it('parses the colwidth comment onto table cells', () => {
    const md = '<!-- md-writer-cols: 120,80 -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n';
    const doc = parseMarkdown(schema, md);
    const table = doc.child(0);
    expect(table.type.name).toBe('table');
    const header = table.child(0);
    expect(header.child(0).attrs.colwidth).toEqual([120]);
    expect(header.child(1).attrs.colwidth).toEqual([80]);
    // 空占位行不产生额外段落
    expect(doc.childCount).toBe(1);
  });

  it('round-trips column widths through Markdown', () => {
    const md = '<!-- md-writer-cols: 150,90,220 -->\n| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n';
    const doc = parseMarkdown(schema, md);
    const out = serializeMarkdown(doc);
    expect(out).toContain('<!-- md-writer-cols: 150,90,220 -->');
    const reparsed = parseMarkdown(schema, out);
    expect(reparsed.child(0).child(0).child(0).attrs.colwidth).toEqual([150]);
  });

  it('does not emit comments for plain tables', () => {
    const md = '| A | B |\n| --- | --- |\n| 1 | 2 |\n';
    const out = serializeMarkdown(parseMarkdown(schema, md));
    expect(out).not.toContain('md-writer-cols');
  });
});
