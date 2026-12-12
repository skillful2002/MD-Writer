import { describe, expect, it } from 'vitest';
import { buildPdfFromJpegPages, getSliceHeight, type PdfPageImage } from '../export/pdf';

function fakeJpeg(seed: number, size = 32): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (seed + i) % 256;
  return bytes;
}

const decoder = new TextDecoder();

describe('buildPdfFromJpegPages', () => {
  const pages: PdfPageImage[] = [
    { data: fakeJpeg(1), width: 1760, height: 2580 },
    { data: fakeJpeg(64), width: 1760, height: 900 },
  ];

  it('emits a valid multi-page PDF skeleton with one image XObject per page', () => {
    const pdf = buildPdfFromJpegPages(pages);
    const text = decoder.decode(pdf);

    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/Type /Catalog /Pages 2 0 R');
    expect(text).toContain('/Kids [3 0 R 6 0 R] /Count 2');
    expect(text.match(/\/Type \/Page \//g)).toHaveLength(2);
    expect(text.match(/\/Filter \/DCTDecode/g)).toHaveLength(2);
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(text).toContain('/Width 1760 /Height 2580');
    expect(text).toContain('/Length 32');
    expect(text).toContain('/Im0 Do');
  });

  it('writes correct xref offsets and startxref', () => {
    const pdf = buildPdfFromJpegPages(pages);
    const text = decoder.decode(pdf);
    const match = /startxref\n(\d+)\n%%EOF/.exec(text);
    expect(match).not.toBeNull();
    const startxref = Number(match![1]);

    const xrefText = text.slice(startxref);
    expect(xrefText.startsWith('xref\n0 9\n')).toBe(true);
    const entries = xrefText.split('\n').slice(2, 11);
    expect(entries[0]).toBe('0000000000 65535 f ');

    // 每个对象的偏移必须真的指向"<id> 0 obj"
    for (let id = 1; id < 9; id += 1) {
      const offset = Number(entries[id].slice(0, 10));
      expect(text.slice(offset, offset + 20)).toContain(`${id} 0 obj`);
    }
  });

  it('keeps image bytes byte-for-byte inside each stream', () => {
    const pdf = buildPdfFromJpegPages(pages);
    for (const page of pages) {
      let found = false;
      for (let i = 0; i + page.data.length <= pdf.length; i += 1) {
        if (pdf[i] !== page.data[0]) continue;
        found = page.data.every((byte, index) => pdf[i + index] === byte);
        if (found) break;
      }
      expect(found).toBe(true);
    }
  });

  it('respects custom page size and margin', () => {
    const pdf = buildPdfFromJpegPages([pages[0]], {
      pageWidthPt: 612,
      pageHeightPt: 792,
      marginPt: 40,
    });
    const text = decoder.decode(pdf);
    expect(text).toContain('/MediaBox [0 0 612 792]');
    expect(text).toContain('/Kids [3 0 R] /Count 1');
  });

  it('handles an empty page list', () => {
    const text = decoder.decode(buildPdfFromJpegPages([]));
    expect(text).toContain('/Kids [] /Count 0');
    expect(text).toContain('xref\n0 3');
  });

  it('emits a nested bookmark outline with UTF-16BE Chinese titles', () => {
    const pdf = buildPdfFromJpegPages(pages, {
      outline: [
        { title: '一、Electron 安装', level: 1, pageIndex: 0, topPt: 800 },
        { title: '1、建立项目', level: 2, pageIndex: 0, topPt: 420 },
        { title: '二、Electron 开发', level: 1, pageIndex: 1, topPt: 760 },
      ],
    });
    const text = decoder.decode(pdf);

    expect(text).toContain('/Outlines 9 0 R /PageMode /UseOutlines');
    expect(text).toContain('/Type /Outlines /First 10 0 R /Last 12 0 R /Count 3');
    // "一、Electron 安装" 的 UTF-16BE + BOM
    expect(text).toContain(
      '/Title <FEFF4E0030010045006C0065006300740072006F006E00205B8988C5>',
    );
    expect(text).toContain('/Parent 9 0 R');
    expect(text).toContain('/Parent 10 0 R');
    expect(text).toContain('/Dest [3 0 R /FitH 800]');
    expect(text).toContain('/Dest [6 0 R /FitH 760]');
    expect(text).toContain('/First 11 0 R /Last 11 0 R /Count 1');
    expect(text).toContain('/Prev 10 0 R');
    expect(text).toContain('/Next 12 0 R');
    expect(text).toContain('xref\n0 13');
  });

  it('adds clickable link annotations to the page that hosts the TOC entry', () => {
    const pdf = buildPdfFromJpegPages(pages, {
      outline: [{ title: '章节', level: 1, pageIndex: 1, topPt: 700 }],
      links: [
        {
          onPage: 0,
          rect: [40, 600, 200, 620],
          pageIndex: 1,
          topPt: 700,
        },
      ],
    });
    const text = decoder.decode(pdf);

    expect(text).toContain('/Annots [11 0 R]');
    expect(text).toContain('/Type /Annot /Subtype /Link');
    expect(text).toContain('/Rect [40 600 200 620]');
    expect(text).toContain('/Dest [6 0 R /FitH 700]');
  });

  it('clamps out-of-range destinations and keeps xref offsets valid', () => {
    const pdf = buildPdfFromJpegPages(pages, {
      outline: [{ title: '越界', level: 9, pageIndex: 99, topPt: 5000 }],
      links: [{ onPage: 99, rect: [0, 0, 1, 1], pageIndex: -3, topPt: 0 }],
    });
    const text = decoder.decode(pdf);
    expect(text).toContain('/Dest [6 0 R /FitH 841.89]');
    expect(text).not.toContain('/FitH 5000');
    const match = /startxref\n(\d+)\n%%EOF/.exec(text)!;
    const xrefText = text.slice(Number(match[1]));
    const count = Number(/xref\n0 (\d+)/.exec(xrefText)![1]);
    const entries = xrefText.split('\n').slice(2, 2 + count);
    for (let id = 1; id < count; id += 1) {
      const offset = Number(entries[id].slice(0, 10));
      expect(text.slice(offset, offset + 20)).toContain(`${id} 0 obj`);
    }
  });

  it('slices canvas height in proportion to the A4 content area', () => {
    // A4 内容区 523.28 × 769.89pt；canvas 宽 1760px
    expect(getSliceHeight(1760)).toBe(Math.floor((1760 * 769.89) / 523.28));
    expect(getSliceHeight(1760)).toBeGreaterThan(0);
  });
});
