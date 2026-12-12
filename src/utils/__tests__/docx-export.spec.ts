import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { createMarkdownCompatSchema } from '../../components/Editor/tiptap/markdown/compat-schema';
import { parseMarkdown } from '../../components/Editor/tiptap/markdown/parser';
import { buildExportTree, renderDocx } from '../export-renderer';

function docxParts(markdown: string, images?: Record<string, { base64: string; mime: string }>) {
  const schema = createMarkdownCompatSchema();
  const doc = parseMarkdown(schema, markdown);
  const tree = buildExportTree(doc);
  const bytes = renderDocx(tree, { images });
  return unzipSync(bytes);
}

describe('Word export', () => {
  it('produces a valid OOXML package with headings, lists and tables', () => {
    const parts = docxParts('# Title\n\n- one\n- two\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n');
    expect(Object.keys(parts)).toContain('[Content_Types].xml');
    expect(Object.keys(parts)).toContain('word/document.xml');
    expect(Object.keys(parts)).toContain('word/styles.xml');
    expect(Object.keys(parts)).toContain('word/numbering.xml');
    expect(Object.keys(parts)).toContain('word/_rels/document.xml.rels');

    const document = strFromU8(parts['word/document.xml']);
    expect(document).toContain('w:pStyle w:val="Heading1"');
    expect(document).toContain('Title');
    expect(document).toContain('<w:numPr>');
    expect(document).toContain('<w:tbl>');
    expect(document).toContain('>A</w:t>');
  });

  it('embeds images as media files when bytes are provided', () => {
    // 1x1 transparent PNG
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    const parts = docxParts('![cover](cover.png)\n', { 'cover.png': { base64: png, mime: 'image/png' } });
    expect(Object.keys(parts)).toContain('word/media/image1.png');
    const rels = strFromU8(parts['word/_rels/document.xml.rels']);
    expect(rels).toContain('Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"');
  });

  it('falls back to alt text when image bytes are unavailable', () => {
    const parts = docxParts('![cover](cover.png)\n');
    const document = strFromU8(parts['word/document.xml']);
    expect(document).toContain('[图片: cover]');
  });
});
