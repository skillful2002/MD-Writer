/**
 * 把导出的 HTML 文档渲染为单张长图 PNG。
 *
 * 用 html2canvas 直接遍历离屏 DOM 绘制到 canvas，不再走 SVG foreignObject。
 * 原因：foreignObject 内的 HTML 片段必须是合法 XHTML（导出正文含 `&nbsp;`、`<br>`
 * 等 HTML 语法，SVG 解析会失败），且 WKWebView 对「SVG 作为图片加载时渲染
 * foreignObject」支持不完整，实测报「长图渲染失败」。
 *
 * 调用方需保证正文里的图片已替换为 data URL（asset:// 会造成 canvas 污染）。
 *
 * html2canvas 按需动态加载（体积大且内部含多个动态子模块），避免进入
 * Vite 调试模式的初始模块图拖慢启动。
 */

export interface LongImageOptions {
  /** 正文宽度（CSS px），决定长图排版宽度 */
  width?: number;
  /** 像素密度倍数，2 表示视网膜级清晰度 */
  scale?: number;
  /** 生成前给浏览器渲染字体的时间（ms） */
  fontWaitMs?: number;
}

/** 标题在画布上的锚点，用于生成 PDF 书签目录。 */
export interface CanvasHeadingAnchor {
  id: string;
  level: number;
  text: string;
  /** 距画布顶部的距离（canvas px） */
  y: number;
}

/** 正文里指向标题的链接（通常是 `[TOC]` 目录条目），用于生成 PDF 链接批注。 */
export interface CanvasLinkAnchor {
  targetId: string;
  /** 相对画布的可点击矩形（canvas px） */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RenderedHtmlCanvas {
  canvas: HTMLCanvasElement;
  headings: CanvasHeadingAnchor[];
  links: CanvasLinkAnchor[];
}

interface HeadingDecoration {
  level: number;
  /** 相对 content 元素的 CSS px 坐标 */
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  color: string;
}

/**
 * html2canvas 的 CJK 文字基线明显低于 CSS 行盒，直接用元素 border 画装饰线会出现
 * 「一级标题下划线贴字」「二级标题竖线偏上」。关闭边框、改为画布上按实测位置绘制。
 */
const CANVAS_HEADING_STYLES = `
  .ml-export-heading-1 { border-bottom-color: transparent !important; }
  .ml-export-heading-2 { border-left-color: transparent !important; }
`;

/** 把完整 HTML 文档拆成 <style> 内容与 <body> 内容。 */
export function splitHtmlDocument(html: string): { css: string; body: string } {
  if (typeof DOMParser === 'undefined') {
    // node 测试环境（或 SSR）没有 DOM：用正则做等价拆分，保证纯逻辑可测
    const styles = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)).map(
      (match) => match[1],
    );
    const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    return { css: styles.join('\n'), body: bodyMatch ? bodyMatch[1] : html };
  }
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const css = Array.from(parsed.querySelectorAll('style'))
    .map((style) => style.textContent || '')
    .join('\n');
  return { css, body: parsed.body.innerHTML };
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function canvasToPngBytes(canvas: HTMLCanvasElement): Uint8Array {
  return dataUrlToBytes(canvas.toDataURL('image/png'));
}

async function waitForContent(content: HTMLElement, fontWaitMs: number): Promise<void> {
  await Promise.all([
    ...Array.from(content.querySelectorAll('img'))
      .filter((img) => !img.complete)
      .map(
        (img) =>
          new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              resolve();
            };
            img.addEventListener('load', finish, { once: true });
            img.addEventListener('error', finish, { once: true });
            window.setTimeout(finish, 3000);
          }),
      ),
    document.fonts?.ready ?? Promise.resolve(),
    new Promise<void>((resolve) => window.setTimeout(resolve, fontWaitMs)),
  ]);
}

/** 在离屏 DOM 里量出标题、目录链接和装饰线位置（CSS px，相对 content 左上角）。 */
function measureContent(content: HTMLElement): {
  headings: CanvasHeadingAnchor[];
  links: CanvasLinkAnchor[];
  decorations: HeadingDecoration[];
} {
  const base = content.getBoundingClientRect();
  const headings: CanvasHeadingAnchor[] = [];
  const decorations: HeadingDecoration[] = [];

  content.querySelectorAll<HTMLElement>('.ml-export-heading').forEach((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const level = Number(element.tagName.slice(1)) || 2;
    const fontSize = parseFloat(style.fontSize) || 16;
    const top = rect.top - base.top;
    const left = rect.left - base.left;

    headings.push({
      id: element.id,
      level,
      text: element.textContent?.trim() || `标题 ${headings.length + 1}`,
      y: top,
    });
    if (level === 1 || level === 2) {
      decorations.push({
        level,
        left,
        top,
        width: rect.width,
        height: rect.height,
        fontSize,
        color:
          level === 1 ? style.borderBottomColor : style.borderLeftColor,
      });
    }
  });

  const links: CanvasLinkAnchor[] = [];
  content.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((anchor) => {
    const targetId = decodeURIComponent(anchor.getAttribute('href')?.slice(1) || '');
    if (!targetId) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    links.push({
      targetId,
      left: rect.left - base.left,
      top: rect.top - base.top,
      width: rect.width,
      height: rect.height,
    });
  });

  return { headings, links, decorations };
}

/**
 * 在指定矩形里找彩色文字的墨迹行。不同平台/字体的 CJK 基线偏移差异很大，
 * 与其猜 em 补偿值，不如直接从渲染结果里量出文字实际落在哪几行。
 */
function findInkRows(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  x0: number,
  y0: number,
  width: number,
  height: number,
): { top: number; bottom: number } | null {
  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(canvas.width, Math.ceil(x0 + width));
  const bottom = Math.min(canvas.height, Math.ceil(y0 + height));
  const w = right - left;
  const h = bottom - top;
  if (w <= 0 || h <= 0) return null;
  const pixels = ctx.getImageData(left, top, w, h).data;
  let first = -1;
  let last = -1;
  for (let row = 0; row < h; row += 1) {
    let colored = 0;
    for (let col = 0; col < w; col += 1) {
      const i = (row * w + col) * 4;
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      // 标题色是主题强调色，饱和度明显高于白底与灰色正文
      if (Math.max(r, g, b) - Math.min(r, g, b) > 40 && Math.max(r, g, b) < 250) colored += 1;
    }
    if (colored >= 3) {
      if (first < 0) first = top + row;
      last = top + row;
    }
  }
  return first < 0 ? null : { top: first, bottom: last };
}

/** 用 Canvas 2D 补画标题装饰线，绕开 html2canvas 的 CJK 基线偏移。 */
function drawHeadingDecorations(
  canvas: HTMLCanvasElement,
  decorations: HeadingDecoration[],
  scale: number,
): void {
  if (!decorations.length) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  // html2canvas 已对 ctx 做过 scale(scale, scale)；重置为单位变换后用画布像素绘制，
  // 否则坐标会被再放大一倍。
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const item of decorations) {
    if (!item.color || item.color === 'transparent' || item.color === 'rgba(0, 0, 0, 0)') continue;
    const ink = findInkRows(
      ctx,
      canvas,
      (item.left + (item.level === 2 ? 10 : 0)) * scale,
      item.top * scale,
      item.width * scale,
      (item.height + item.fontSize * 0.7) * scale,
    );
    ctx.fillStyle = item.color;
    if (item.level === 1) {
      // 下划线放在文字墨迹下方 0.22em 处，与字保持呼吸空间
      const inkBottom = ink?.bottom ?? (item.top + item.height) * scale;
      const y = inkBottom + item.fontSize * 0.22 * scale;
      ctx.fillRect(item.left * scale, y, item.width * scale, Math.max(2, 3 * scale));
    } else {
      // 竖线以文字墨迹中心为准，高度约等于字高，不再依赖 CSS 行盒
      const center = ink ? (ink.top + ink.bottom) / 2 : (item.top + item.height / 2) * scale;
      const height = ink
        ? Math.min(item.fontSize * 1.15 * scale, (ink.bottom - ink.top + 1) * 1.05)
        : item.fontSize * scale;
      ctx.fillRect(item.left * scale, center - height / 2, Math.max(2, 4 * scale), height);
    }
  }
  ctx.restore();
}

/**
 * 把导出的 HTML 渲染成 canvas。长图与 PDF 共用这一步，避免两次排版。
 * 容器放在 z-index 最底层（应用自身背景会遮住它），截图后立即移除。
 */
export async function renderHtmlToCanvasWithAnchors(
  html: string,
  options: LongImageOptions = {},
): Promise<RenderedHtmlCanvas> {
  const width = Math.max(320, options.width ?? 880);
  const scale = Math.min(4, Math.max(1, options.scale ?? 2));
  const { css, body } = splitHtmlDocument(html);

  const container = document.createElement('div');
  container.style.cssText = `position:absolute;left:0;top:0;width:${width}px;z-index:-9999;pointer-events:none;`;
  const styleTag = document.createElement('style');
  styleTag.textContent = css;
  container.appendChild(styleTag);
  const content = document.createElement('div');
  content.innerHTML = body;
  container.appendChild(content);
  document.body.appendChild(container);

  try {
    await waitForContent(content, options.fontWaitMs ?? 120);
    const measured = measureContent(content);
    styleTag.textContent = css + CANVAS_HEADING_STYLES;
    const { default: html2canvas } = await import('html2canvas');
    const canvas = await html2canvas(content, {
      backgroundColor: '#ffffff',
      scale,
      width,
      // 让克隆 iframe 的视口与当前窗口一致，否则正文里的 100vw / 媒体查询
      // 会在「测量」与「渲染」两次布局中得出不同宽度，装饰线坐标全部错位
      windowWidth: window.innerWidth,
      useCORS: true,
      logging: false,
      imageTimeout: 5000,
    });
    drawHeadingDecorations(canvas, measured.decorations, scale);

    // 量出的是 CSS px，统一换算成画布像素再交给 PDF 定位
    return {
      canvas,
      headings: measured.headings.map((item) => ({ ...item, y: item.y * scale })),
      links: measured.links.map((item) => ({
        ...item,
        left: item.left * scale,
        top: item.top * scale,
        width: item.width * scale,
        height: item.height * scale,
      })),
    };
  } finally {
    container.remove();
  }
}

export async function renderHtmlToCanvas(
  html: string,
  options: LongImageOptions = {},
): Promise<HTMLCanvasElement> {
  return (await renderHtmlToCanvasWithAnchors(html, options)).canvas;
}

export async function renderHtmlToPng(
  html: string,
  options: LongImageOptions = {},
): Promise<Uint8Array> {
  return canvasToPngBytes(await renderHtmlToCanvas(html, options));
}
