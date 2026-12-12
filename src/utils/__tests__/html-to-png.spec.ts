import { describe, expect, it } from 'vitest';
import { splitHtmlDocument } from '../export/html-to-png';

describe('splitHtmlDocument', () => {
  it('extracts style and body from a full HTML document (node fallback)', () => {
    const html = '<!doctype html><html><head><style>p{color:red}</style></head><body><p>hi</p></body></html>';
    const result = splitHtmlDocument(html);
    expect(result.css).toContain('p{color:red}');
    expect(result.body).toContain('<p>hi</p>');
  });
});
