import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type Selection, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { isWholeLineSelected } from '../../selection-line-coverage';

const selectionBackgroundKey = new PluginKey<DecorationSet>('selectionBackground');

/** 选中锚点：只用于量出选中内容落在哪些行盒上，本身不绘制任何背景。 */
export const SELECTION_ANCHOR_CLASS = 'mk-selection-anchor';
const OVERLAY_CLASS = 'mk-selection-overlay';
const ROW_CLASS = 'mk-selection-row';

/**
 * 选中背景扩展：
 *
 * WebKit（Tauri 在 macOS 上用的就是 WKWebView）的 ::selection 背景只绘制字形
 * 内容区，多行选中时行距空隙会露出编辑器底色。早期实现用 inline decoration 加
 * 垂直 padding / box-decoration-break:clone 重绘选区，但那类 inline 背景会
 * 溢出到相邻行、盖住文字，并在选中内容后方留下断断续续的色条。
 *
 * 现在改为两步：
 * 1. inline decoration（.mk-selection-anchor）只做「测量锚点」，不画背景；
 * 2. 插件用锚点的 getClientRects() 量出每个选中行盒，生成独立 overlay 矩形，
 *    只覆盖选中的文字范围；仅当选中内容延伸到行尾（整行选择）时才铺到内容区右缘。
 *
 * overlay 用半透明主题色且 pointer-events:none，铺在文字之上也不会遮挡内容；
 * ::selection 保持透明，避免原生高亮与 overlay 双重着色。
 *
 * overlay 挂在编辑器自己的容器里、随所在 tab-pane 的 visibility 一起隐藏：
 * 多标签各实例常驻，非活动 pane 只是 visibility:hidden，挂 body 会继承不到
 * 隐藏状态，切到别的标签后旧标签的选中背景仍浮在新标签上。
 */
export function buildSelectionDecorations(
  doc: import('@tiptap/pm/model').Node,
  selection: Selection,
): DecorationSet {
  const { from, to } = selection;
  if (from >= to) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  // 只遍历与选区相交的节点；能承载 inline decoration 的块：
  // 常规文本块（isTextblock）+ 内容为纯文本的块（codeBlock、frontmatter）。
  doc.nodesBetween(from, to, (node, pos) => {
    const isTextContainer =
      node.isTextblock || node.type.name === 'codeBlock' || node.type.name === 'frontmatter';
    if (isTextContainer) {
      const start = Math.max(from, pos + 1);
      const end = Math.min(to, pos + node.nodeSize - 1);
      if (start < end) {
        // 整行标记只加给选区真正覆盖到行尾的块；部分选区不加，行盒只画到文字末尾。
        const wholeLine = isWholeLineSelected({
          selectionStart: from,
          selectionEnd: to,
          lineStart: pos + 1,
          lineEnd: pos + node.nodeSize - 1,
        });
        decorations.push(
          Decoration.inline(start, end, {
            class: SELECTION_ANCHOR_CLASS,
            ...(wholeLine ? { 'data-mk-whole-line': 'true' } : {}),
          }),
        );
      }
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

interface RowRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** 该行盒对应的选区延伸到行尾，才把背景铺满编辑区。 */
  wholeLine: boolean;
}

interface OverlayHandle {
  view: EditorView;
  root: HTMLDivElement;
  raf: number | null;
  resizeObserver: ResizeObserver | null;
  classObserver: MutationObserver | null;
  cleanupListeners: (() => void) | null;
}

/** 找到编辑器的滚动容器，用来把 fixed 高亮条裁剪到可视区内。 */
function findScroller(dom: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = dom.parentElement;
  while (el && el !== document.body) {
    const overflowY = getComputedStyle(el).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * 量出每个「选中行盒」的视口矩形。同一视觉行可能被多个 mark 拆成多个锚点，
 * 先归并行盒，再决定右边界：只有整行选中的行盒才铺到内容区右缘，
 * 部分选区只画到选中文字的实际末尾。
 */
function measureRows(view: EditorView): RowRect[] {
  const dom = view.dom;
  const anchors = dom.querySelectorAll<HTMLElement>(`.${SELECTION_ANCHOR_CLASS}`);
  if (!anchors.length) return [];

  const domRect = dom.getBoundingClientRect();
  const domStyle = getComputedStyle(dom);
  const contentRight = domRect.right - (parseFloat(domStyle.paddingRight) || 0);

  // 同一视觉行可能被多个 mark（粗体、行内代码…）拆成多个锚点 span，
  // 先收集全部行盒矩形，按 top 排序后归并，避免同色矩形重叠导致颜色叠加变深。
  const rects: RowRect[] = [];
  anchors.forEach((el) => {
    const wholeLine = el.getAttribute('data-mk-whole-line') === 'true';
    Array.from(el.getClientRects()).forEach((r) => {
      if (r.height > 0) {
        rects.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right, wholeLine });
      }
    });
  });
  if (!rects.length) return [];
  rects.sort((a, b) => a.top - b.top || a.left - b.left);

  const lines: RowRect[] = [];
  for (const r of rects) {
    const last = lines[lines.length - 1];
    // 同一行内不同 mark（上标、行内代码、公式…）字号不同，行盒 top 会差几像素，
    // 所以阈值取「已有行高度的一半」而不是固定 2px；相邻视觉行的 top 间距
    // 等于完整行高，不会误并。
    const sameLineThreshold = last ? Math.max(2, (last.bottom - last.top) * 0.5) : 0;
    if (last && r.top <= last.top + sameLineThreshold) {
      last.left = Math.min(last.left, r.left);
      last.right = Math.max(last.right, r.right);
      last.bottom = Math.max(last.bottom, r.bottom);
      last.wholeLine = last.wholeLine || r.wholeLine;
    } else {
      lines.push({ ...r });
    }
  }

  // 相邻行盒之间常有 1~3px 的行距缝隙，让它们首尾相接，整片高亮才不会
  // 出现「横条纹」。段落间距（通常 > 8px）保持断开，不强行连成一片。
  for (let i = 0; i < lines.length - 1; i += 1) {
    const gap = lines[i + 1].top - lines[i].bottom;
    if (gap > 0 && gap < 8) lines[i].bottom = lines[i + 1].top;
  }

  const scroller = findScroller(dom);
  const clip = scroller
    ? (() => {
        const r = scroller.getBoundingClientRect();
        return {
          top: r.top + scroller.clientTop,
          bottom: r.top + scroller.clientTop + scroller.clientHeight,
          left: r.left + scroller.clientLeft,
          right: r.left + scroller.clientLeft + scroller.clientWidth,
        };
      })()
    : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };

  return lines
    .map((r) => {
      const top = Math.max(r.top, clip.top);
      const bottom = Math.min(r.bottom, clip.bottom);
      // 选中内容起点（代码块横向滚动后可能已滚出可视区，此时从可视区左缘起）
      const left = Math.max(Math.min(r.left, clip.right), clip.left);
      // 只有整行选中的行盒才铺到内容区右缘；部分选区严格止于文字末尾。
      // 最后裁到滚动容器可视区，避免 fixed 元素浮到工具栏/侧边栏上。
      const desiredRight = r.wholeLine ? Math.max(contentRight, r.right) : r.right;
      const right = Math.min(Math.max(desiredRight, left), clip.right);
      return { top, bottom, left, right, wholeLine: r.wholeLine };
    })
    .filter((r) => r.right > r.left + 1 && r.bottom > r.top + 1);
}

function renderOverlay(handle: OverlayHandle): void {
  handle.raf = null;
  const { root, view } = handle;
  ensureOverlayHost(handle);
  root.replaceChildren();
  if (view.state.selection.empty || !view.dom.isConnected) return;

  for (const r of measureRows(view)) {
    const row = document.createElement('div');
    row.className = ROW_CLASS;
    row.style.top = `${r.top}px`;
    row.style.left = `${r.left}px`;
    row.style.width = `${r.right - r.left}px`;
    row.style.height = `${r.bottom - r.top}px`;
    root.appendChild(row);
  }
}

function scheduleRender(handle: OverlayHandle): void {
  if (handle.raf !== null) return;
  handle.raf = requestAnimationFrame(() => renderOverlay(handle));
}

function createOverlay(view: EditorView): OverlayHandle {
  const root = document.createElement('div');
  root.className = OVERLAY_CLASS;
  // 与 line-focus 的代码行高亮同理：挂到编辑器自己的容器，让 overlay 继承
  // tab-pane 的 visibility；绝不写内联 visibility，否则会覆盖继承的 hidden。
  const host = view.dom.parentElement ?? document.body;
  host.appendChild(root);

  const handle: OverlayHandle = {
    view,
    root,
    raf: null,
    resizeObserver: null,
    classObserver: null,
    cleanupListeners: null,
  };

  // 滚动会改变行盒的视口坐标；窗口尺寸、内容高度、阅读模式切换都会让文本
  // 重排，这些都需要重新量一次。全部走 rAF 合并，避免拖动选区时反复布局。
  const onLayoutChange = () => scheduleRender(handle);
  window.addEventListener('scroll', onLayoutChange, { capture: true, passive: true });
  window.addEventListener('resize', onLayoutChange, { passive: true });
  handle.resizeObserver = new ResizeObserver(onLayoutChange);
  handle.resizeObserver.observe(view.dom);
  handle.classObserver = new MutationObserver(() => {
    // 阅读模式收窄内容区后布局要等一帧才稳定
    requestAnimationFrame(() => requestAnimationFrame(onLayoutChange));
  });
  handle.classObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });
  handle.cleanupListeners = () => {
    window.removeEventListener('scroll', onLayoutChange, { capture: true });
    window.removeEventListener('resize', onLayoutChange);
  };

  return handle;
}

/**
 * Tiptap 创建时 view.dom 可能还在游离的临时容器里（EditorContent 随后才搬入
 * .mk-editor）。DOM 落地后把 overlay 跟到编辑器当前容器，确保它始终处于
 * 对应 tab-pane 内。
 */
function ensureOverlayHost(handle: OverlayHandle): void {
  const host = handle.view.dom.parentElement ?? document.body;
  if (handle.root.parentElement !== host) {
    host.appendChild(handle.root);
  }
}

function destroyOverlay(handle: OverlayHandle): void {
  if (handle.raf !== null) cancelAnimationFrame(handle.raf);
  handle.raf = null;
  handle.cleanupListeners?.();
  handle.resizeObserver?.disconnect();
  handle.classObserver?.disconnect();
  handle.root.remove();
}

export const SelectionBackground = Extension.create({
  name: 'selectionBackground',

  addProseMirrorPlugins() {
    let overlay: OverlayHandle | null = null;

    return [
      new Plugin<DecorationSet>({
        key: selectionBackgroundKey,
        state: {
          init: (_config: unknown, state) => buildSelectionDecorations(state.doc, state.selection),
          apply: (tr: Transaction, old: DecorationSet) => {
            if (!tr.selectionSet && !tr.docChanged) return old;
            return buildSelectionDecorations(tr.doc, tr.selection);
          },
        },
        view(editorView: EditorView) {
          overlay = createOverlay(editorView);
          scheduleRender(overlay);
          return {
            update(view, prevState) {
              if (!overlay) return;
              overlay.view = view;
              if (
                view.state.selection.eq(prevState.selection) &&
                view.state.doc.eq(prevState.doc)
              ) {
                return;
              }
              scheduleRender(overlay);
            },
            destroy() {
              if (overlay) destroyOverlay(overlay);
              overlay = null;
            },
          };
        },
        props: {
          decorations(state) {
            return selectionBackgroundKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
