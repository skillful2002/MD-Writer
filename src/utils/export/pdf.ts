/**
 * 直接生成 PDF 文件（不弹打印对话框）。
 *
 * 正文先由 html2canvas 渲染成一张长 canvas，再按 A4 内容区比例切片，
 * 每页一张 JPEG 嵌为 PDF 图像 XObject。这样跨平台版式一致、不依赖系统
 * 打印驱动，也不需要嵌入 CJK 字体。
 *
 * 取舍：这是图像型 PDF，文字不可选中 / 搜索；换来的是与导出 HTML 完全
 * 一致的排版和零外部依赖。导航靠 PDF 书签大纲（/Outlines）与目录链接批注
 * （/Annot /Subtype /Link），不依赖文本层。
 */

export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;

export interface PdfPageImage {
  /** JPEG 原始字节 */
  data: Uint8Array;
  /** 像素宽高，决定 PDF 里的图像矩阵 */
  width: number;
  height: number;
}

/** 已定位到具体页与纵坐标的书签条目。 */
export interface PdfOutlineEntry {
  title: string;
  /** 标题层级，1 起 */
  level: number;
  /** 目标页（0 起） */
  pageIndex: number;
  /** 目标位置的页面 Y 坐标（PDF pt，自底向上） */
  topPt: number;
}

/** 可点击链接批注，坐标均为 PDF pt。 */
export interface PdfLinkAnnotation {
  /** 批注所在页（0 起） */
  onPage: number;
  /** 矩形 [left, bottom, right, top] */
  rect: [number, number, number, number];
  pageIndex: number;
  topPt: number;
}

/** 画布上的标题锚点（canvas px）。 */
export interface PdfHeadingAnchor {
  id: string;
  level: number;
  text: string;
  /** 距画布顶部 */
  y: number;
}

/** 画布上的目录链接（canvas px）。 */
export interface PdfCanvasLink {
  targetId: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfOptions {
  pageWidthPt?: number;
  pageHeightPt?: number;
  marginPt?: number;
  /** 仅切片时使用：JPEG 质量 0–1 */
  quality?: number;
  outline?: PdfOutlineEntry[];
  links?: PdfLinkAnnotation[];
}

export interface CanvasPdfOptions extends PdfOptions {
  headings?: PdfHeadingAnchor[];
  canvasLinks?: PdfCanvasLink[];
}

const encoder = new TextEncoder();

function fmt(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** PDF 字符串用带 BOM 的 UTF-16BE 十六进制，中文书签可直接显示。 */
function pdfUtf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i += 1) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

interface OutlineNode {
  title: string;
  level: number;
  pageIndex: number;
  topPt: number;
  children: OutlineNode[];
  id: number;
  parentId: number;
}

/** 把扁平标题列表组成大纲树；层级不跳级，避免 PDF 阅读器显示异常。 */
function buildOutlineTree(entries: PdfOutlineEntry[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  let lastLevel = 0;
  for (const entry of entries) {
    const requested = Math.max(1, Math.round(entry.level));
    const level = Math.min(requested, lastLevel + 1);
    stack.length = level - 1;
    const parent = level > 1 ? stack[level - 2] : undefined;
    const node: OutlineNode = {
      title: entry.title,
      level,
      pageIndex: entry.pageIndex,
      topPt: entry.topPt,
      children: [],
      id: 0,
      parentId: 0,
    };
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack[level - 1] = node;
    lastLevel = level;
  }
  return roots;
}

function walkOutline(nodes: OutlineNode[], visit: (node: OutlineNode) => void): void {
  for (const node of nodes) {
    visit(node);
    walkOutline(node.children, visit);
  }
}

function countOutline(nodes: OutlineNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countOutline(node.children), 0);
}

/** 由一组 JPEG 页图像拼出完整 PDF（纯函数，可在 node 环境单测）。 */
export function buildPdfFromJpegPages(
  pages: PdfPageImage[],
  options: PdfOptions = {},
): Uint8Array {
  const pageWidth = options.pageWidthPt ?? A4_WIDTH_PT;
  const pageHeight = options.pageHeightPt ?? A4_HEIGHT_PT;
  const margin = options.marginPt ?? 36;
  const contentWidth = pageWidth - margin * 2;
  const contentHeight = pageHeight - margin * 2;

  // 对象编号先规划好：页字典里要提前引用批注对象
  const pageIds = pages.map((_, index) => 3 + index * 3);
  const tree = buildOutlineTree(options.outline ?? []);
  const hasOutline = tree.length > 0;
  const outlinesId = 3 + pages.length * 3;
  let nextId = outlinesId + (hasOutline ? 1 : 0);
  const assignId = (node: OutlineNode) => {
    node.id = nextId;
    nextId += 1;
  };
  walkOutline(tree, assignId);
  const annotationIds = (options.links ?? []).map(() => {
    const id = nextId;
    nextId += 1;
    return id;
  });
  const annotationsByPage: number[][] = Array.from({ length: pages.length }, () => []);
  (options.links ?? []).forEach((link, index) => {
    const onPage = clamp(Math.round(link.onPage), 0, Math.max(0, pages.length - 1));
    if (annotationsByPage[onPage]) annotationsByPage[onPage].push(annotationIds[index]);
  });
  const objectCount = nextId;

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (value: string | Uint8Array) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    chunks.push(bytes);
    size += bytes.length;
  };
  const begin = (id: number) => {
    offsets[id] = size;
    push(`${id} 0 obj\n`);
  };
  const end = () => push('endobj\n');

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // 二进制标记，声明非纯文本

  begin(1);
  push(
    `<< /Type /Catalog /Pages 2 0 R` +
      (hasOutline ? ` /Outlines ${outlinesId} 0 R /PageMode /UseOutlines` : '') +
      ` >>\n`,
  );
  end();

  begin(2);
  push(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\n`,
  );
  end();

  pages.forEach((page, index) => {
    const pageId = 3 + index * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const drawWidth = contentWidth;
    const drawHeight = Math.min(contentHeight, (page.height / page.width) * drawWidth);
    const y = pageHeight - margin - drawHeight; // 顶对齐，剩余留白在下方

    const stream = `q\n${fmt(drawWidth)} 0 0 ${fmt(drawHeight)} ${fmt(margin)} ${fmt(y)} cm\n/Im0 Do\nQ\n`;
    const annots = annotationsByPage[index];

    begin(pageId);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageWidth)} ${fmt(pageHeight)}] ` +
        `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R` +
        (annots.length ? ` /Annots [${annots.map((id) => `${id} 0 R`).join(' ')}]` : '') +
        ` >>\n`,
    );
    end();

    begin(contentId);
    push(`<< /Length ${encoder.encode(stream).length} >>\nstream\n`);
    push(stream);
    push('endstream\n');
    end();

    begin(imageId);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.data.length} >>\nstream\n`,
    );
    push(page.data);
    push('\nendstream\n');
    end();
  });

  if (hasOutline) {
    const first = tree[0].id;
    const last = tree[tree.length - 1].id;
    begin(outlinesId);
    push(
      `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R /Count ${countOutline(tree)} >>\n`,
    );
    end();

    const emitItems = (nodes: OutlineNode[], parentId: number) => {
      nodes.forEach((node, index) => {
        const targetPage = pageIds[clamp(Math.round(node.pageIndex), 0, Math.max(0, pages.length - 1))];
        begin(node.id);
        push(
          `<< /Title ${pdfUtf16Hex(node.title)} /Parent ${parentId} 0 R ` +
            `/Dest [${targetPage} 0 R /FitH ${fmt(clamp(node.topPt, 0, pageHeight))}]` +
            (index > 0 ? ` /Prev ${nodes[index - 1].id} 0 R` : '') +
            (index < nodes.length - 1 ? ` /Next ${nodes[index + 1].id} 0 R` : '') +
            (node.children.length
              ? ` /First ${node.children[0].id} 0 R /Last ${node.children[node.children.length - 1].id} 0 R /Count ${countOutline(node.children)}`
              : '') +
            ` >>\n`,
        );
        end();
        emitItems(node.children, node.id);
      });
    };
    emitItems(tree, outlinesId);
  }

  (options.links ?? []).forEach((link, index) => {
    const targetPage = pageIds[clamp(Math.round(link.pageIndex), 0, Math.max(0, pages.length - 1))];
    const [left, bottom, right, top] = link.rect;
    begin(annotationIds[index]);
    push(
      `<< /Type /Annot /Subtype /Link /Rect [${fmt(left)} ${fmt(bottom)} ${fmt(right)} ${fmt(top)}] ` +
        `/Border [0 0 0] /Dest [${targetPage} 0 R /FitH ${fmt(clamp(link.topPt, 0, pageHeight))}] >>\n`,
    );
    end();
  });

  const xrefOffset = size;
  push(`xref\n0 ${objectCount}\n`);
  push('0000000000 65535 f \n');
  for (let id = 1; id < objectCount; id += 1) {
    push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${objectCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const result = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}

/** 与 PDF 页图像矩阵一致的切片高度（canvas px）。 */
export function getSliceHeight(canvasWidth: number, options: PdfOptions = {}): number {
  const pageWidth = options.pageWidthPt ?? A4_WIDTH_PT;
  const pageHeight = options.pageHeightPt ?? A4_HEIGHT_PT;
  const margin = options.marginPt ?? 36;
  return Math.max(1, Math.floor((canvasWidth * (pageHeight - margin * 2)) / (pageWidth - margin * 2)));
}

/** 把长 canvas 按 A4 内容区高度切成若干 JPEG 页。 */
export function sliceCanvasToJpegPages(
  canvas: HTMLCanvasElement,
  options: PdfOptions = {},
): PdfPageImage[] {
  const sliceHeight = getSliceHeight(canvas.width, options);
  const pages: PdfPageImage[] = [];

  for (let y = 0; y < canvas.height; y += sliceHeight) {
    const height = Math.min(sliceHeight, canvas.height - y);
    const slice = document.createElement('canvas');
    slice.width = canvas.width;
    slice.height = height;
    const ctx = slice.getContext('2d');
    if (!ctx) throw new Error('无法创建画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, slice.width, slice.height);
    ctx.drawImage(canvas, 0, y, canvas.width, height, 0, 0, canvas.width, height);

    const dataUrl = slice.toDataURL('image/jpeg', options.quality ?? 0.9);
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    pages.push({ data: bytes, width: slice.width, height });
  }

  return pages;
}

/** 把画布坐标转换成 PDF 页索引与页面 Y 坐标（自底向上，pt）。 */
function locate(yPx: number, pages: PdfPageImage[], options: PdfOptions = {}) {
  const pageHeight = options.pageHeightPt ?? A4_HEIGHT_PT;
  const margin = options.marginPt ?? 36;
  const contentWidth = (options.pageWidthPt ?? A4_WIDTH_PT) - margin * 2;
  const sliceHeight = getSliceHeight(pages[0]?.width ?? 1, options);
  const pageIndex = clamp(Math.floor(yPx / sliceHeight), 0, Math.max(0, pages.length - 1));
  const inPagePx = yPx - pageIndex * sliceHeight;
  const ptPerPx = contentWidth / (pages[0]?.width || 1);
  return {
    pageIndex,
    topPt: clamp(pageHeight - margin - inPagePx * ptPerPx, 0, pageHeight),
    ptPerPx,
  };
}

export function canvasToPdf(canvas: HTMLCanvasElement, options: CanvasPdfOptions = {}): Uint8Array {
  const pages = sliceCanvasToJpegPages(canvas, options);
  const margin = options.marginPt ?? 36;
  const outline: PdfOutlineEntry[] = [];
  const links: PdfLinkAnnotation[] = [];
  if (pages.length === 0) return buildPdfFromJpegPages(pages, options);

  const targets = new Map<string, PdfOutlineEntry>();
  for (const heading of options.headings ?? []) {
    const { pageIndex, topPt } = locate(heading.y, pages, options);
    const entry: PdfOutlineEntry = {
      title: heading.text,
      level: heading.level,
      pageIndex,
      topPt,
    };
    outline.push(entry);
    if (heading.id) targets.set(heading.id, entry);
  }

  for (const link of options.canvasLinks ?? []) {
    const target = targets.get(link.targetId);
    if (!target) continue;
    const { pageIndex: onPage, topPt, ptPerPx } = locate(link.top, pages, options);
    const left = margin + link.left * ptPerPx;
    const right = margin + (link.left + link.width) * ptPerPx;
    const top = topPt;
    links.push({
      onPage,
      rect: [left, top - link.height * ptPerPx, right, top],
      pageIndex: target.pageIndex,
      topPt: target.topPt,
    });
  }

  return buildPdfFromJpegPages(pages, { ...options, outline, links });
}
