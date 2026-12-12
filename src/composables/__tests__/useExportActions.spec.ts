import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ref } from 'vue';
import { createMarkdownCompatSchema } from '../../components/Editor/tiptap/markdown/compat-schema';
import { parseMarkdown } from '../../components/Editor/tiptap/markdown/parser';
import { useExportActions } from '../useExportActions';

const mocks = vi.hoisted(() => ({
  saveMock: vi.fn(),
  messageMock: vi.fn(),
  saveDocumentMock: vi.fn(),
  writeHtmlMock: vi.fn(),
  writeBinaryFileMock: vi.fn(),
  renderHtmlToCanvasWithAnchorsMock: vi.fn(),
  canvasToPngBytesMock: vi.fn(),
  canvasToPdfMock: vi.fn(),
}));

vi.mock('../../services/tauri/dialog', () => ({
  save: mocks.saveMock,
  message: mocks.messageMock,
}));

vi.mock('../../services/tauri/document', () => ({
  saveDocument: mocks.saveDocumentMock,
}));

vi.mock('../../services/tauri/clipboard', () => ({
  writeHtml: mocks.writeHtmlMock,
}));

vi.mock('../../services/tauri/workspace', () => ({
  writeBinaryFile: mocks.writeBinaryFileMock,
}));

vi.mock('../../utils/export/html-to-png', () => ({
  renderHtmlToCanvasWithAnchors: mocks.renderHtmlToCanvasWithAnchorsMock,
  canvasToPngBytes: mocks.canvasToPngBytesMock,
}));

vi.mock('../../utils/export/pdf', () => ({
  canvasToPdf: mocks.canvasToPdfMock,
}));

function createDoc(markdown: string) {
  return parseMarkdown(createMarkdownCompatSchema(), markdown);
}

function createWechatDoc() {
  const schema = createMarkdownCompatSchema();

  return schema.nodes.doc.create(null, [
    schema.nodes.callout.create({ type: 'tip', title: 'Copy me' }, [
      schema.nodes.paragraph.create(null, [
        schema.nodes.wikilink.create({ target: 'Wiki', alias: '' }),
      ]),
    ]),
  ]);
}

describe('useExportActions', () => {
  beforeEach(() => {
    mocks.saveMock.mockReset();
    mocks.messageMock.mockReset();
    mocks.saveDocumentMock.mockReset();
    mocks.writeHtmlMock.mockReset();
    mocks.writeBinaryFileMock.mockReset();
    mocks.renderHtmlToCanvasWithAnchorsMock.mockReset();
    mocks.canvasToPngBytesMock.mockReset();
    mocks.canvasToPdfMock.mockReset();
  });

  it('exports full html documents through the doc-based renderer', async () => {
    mocks.saveMock.mockResolvedValue('/tmp/export.html');
    mocks.saveDocumentMock.mockResolvedValue(undefined);

    const doc = createDoc('---\ntitle: Doc Export\n---\n\n# Heading\n');
    const editorRef = ref({
      getDoc: () => doc,
      getContent: () => '# stale markdown\n',
    });

    const { exportHtml } = useExportActions({
      editorRef,
      activeViewMode: ref<'editor' | 'image'>('editor'),
      fileStore: {
        currentFile: {
          path: '/tmp/example.md',
          content: '# old content\n',
        },
      },
      settingsStore: {
        settings: {
          wechatTheme: 'blue',
        },
      },
    });

    await exportHtml();

    expect(mocks.saveMock).toHaveBeenCalled();
    expect(mocks.saveDocumentMock).toHaveBeenCalledTimes(1);
    expect(mocks.saveDocumentMock.mock.calls[0][0]).toBe('/tmp/export.html');
    expect(mocks.saveDocumentMock.mock.calls[0][1]).toContain('<!doctype html>');
    expect(mocks.saveDocumentMock.mock.calls[0][1]).toContain('<title>Doc Export</title>');
    expect(mocks.saveDocumentMock.mock.calls[0][1]).toContain('Heading');
  });

  it('generates a pdf file directly without any print dialog', async () => {
    mocks.saveMock.mockResolvedValue('/tmp/notes/print-me.pdf');
    mocks.renderHtmlToCanvasWithAnchorsMock.mockResolvedValue({
      canvas: { tag: 'canvas' },
      headings: [{ id: 'print-title', level: 1, text: 'Print Title', y: 40 }],
      links: [],
    });
    mocks.canvasToPdfMock.mockReturnValue(new Uint8Array([1, 2, 3]));
    mocks.writeBinaryFileMock.mockResolvedValue(undefined);

    const doc = createDoc('# Print Title\n\nHello PDF.\n');
    const editorRef = ref({ getDoc: () => doc, getContent: () => '# Print Title\n' });
    const { exportPdf } = useExportActions({
      editorRef,
      activeViewMode: ref<'editor' | 'image'>('editor'),
      fileStore: {
        currentFile: { path: '/tmp/notes/print-me.md', content: '' },
      },
      settingsStore: { settings: { wechatTheme: 'blue' } },
    });

    await exportPdf();

    expect(mocks.renderHtmlToCanvasWithAnchorsMock).toHaveBeenCalledTimes(1);
    const html = mocks.renderHtmlToCanvasWithAnchorsMock.mock.calls[0][0];
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('Print Title');
    expect(html).toContain('Hello PDF.');
    expect(html).not.toContain('class="tab-bar"');
    expect(mocks.canvasToPdfMock).toHaveBeenCalledTimes(1);
    expect(mocks.canvasToPdfMock).toHaveBeenCalledWith(
      { tag: 'canvas' },
      expect.objectContaining({
        headings: [{ id: 'print-title', level: 1, text: 'Print Title', y: 40 }],
        canvasLinks: [],
      }),
    );
    expect(mocks.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'print-me.pdf' }),
    );
    expect(mocks.writeBinaryFileMock).toHaveBeenCalledWith('/tmp/notes/print-me.pdf', 'AQID');
  });

  it('exports a long image from the same canvas without SVG foreignObject', async () => {
    mocks.saveMock.mockResolvedValue('/tmp/notes/long.png');
    mocks.renderHtmlToCanvasWithAnchorsMock.mockResolvedValue({
      canvas: { tag: 'canvas' },
      headings: [{ id: 'print-title', level: 1, text: 'Print Title', y: 40 }],
      links: [],
    });
    mocks.canvasToPngBytesMock.mockReturnValue(new Uint8Array([9, 8, 7]));
    mocks.writeBinaryFileMock.mockResolvedValue(undefined);

    const doc = createDoc('# Long Image\n');
    const editorRef = ref({ getDoc: () => doc, getContent: () => '' });
    const { exportLongImage } = useExportActions({
      editorRef,
      activeViewMode: ref<'editor' | 'image'>('editor'),
      fileStore: { currentFile: { path: '/tmp/notes/long.md', content: '' } },
      settingsStore: { settings: { wechatTheme: 'blue' } },
    });

    await exportLongImage();

    expect(mocks.canvasToPngBytesMock).toHaveBeenCalledTimes(1);
    expect(mocks.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'long.png' }),
    );
    expect(mocks.writeBinaryFileMock).toHaveBeenCalledWith('/tmp/notes/long.png', 'CQgH');
  });

  it('copies wechat fragments instead of full documents', async () => {
    mocks.writeHtmlMock.mockResolvedValue(undefined);
    mocks.messageMock.mockResolvedValue(undefined);

    const doc = createWechatDoc();
    const editorRef = ref({
      getDoc: () => doc,
      getContent: () => 'fallback text',
    });

    const { copyToWechat } = useExportActions({
      editorRef,
      activeViewMode: ref<'editor' | 'image'>('editor'),
      fileStore: {
        currentFile: {
          path: '/tmp/example.md',
          content: 'fallback text',
        },
      },
      settingsStore: {
        settings: {
          wechatTheme: 'green',
        },
      },
    });

    await copyToWechat();

    expect(mocks.writeHtmlMock).toHaveBeenCalledTimes(1);
    expect(mocks.writeHtmlMock.mock.calls[0][0]).not.toContain('<!doctype html>');
    expect(mocks.writeHtmlMock.mock.calls[0][0]).toContain('data-wikilink="Wiki"');
    expect(mocks.writeHtmlMock.mock.calls[0][1]).toContain('Copy me');
    expect(mocks.messageMock).toHaveBeenCalledWith('已转换并复制到剪贴板', {
      title: '完成',
      kind: 'info',
    });
  });
});
