import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type Selection } from '@tiptap/pm/state';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

/**
 * 当前行高亮扩展：
 * - 编辑模式：光标所在块加 `mk-line-focus` 柔和背景高亮（默认常开）。
 *   代码块除外 —— 代码块内按「行」高亮（见 updateCodeLineOverlay）。
 * - 阅读模式（html.focus-mode）：其余块加 `mk-line-dim` 淡化，突出当前行。
 *
 * 代码块、图片、表格、公式、Mermaid、Callout 等富内容块不参与淡化，
 * 保持清晰可读。
 */

export interface LineFocusOptions {
  /** 是否启用当前行高亮（运行时读取，支持设置面板实时开关）。 */
  isEnabled: () => boolean;
}

const lineFocusKey = new PluginKey<DecorationSet>('lineFocus');

/** 设置开关变化时强制重建装饰（无需真实编辑事务）。 */
export function refreshLineFocus(view: EditorView): void {
  view.dispatch(view.state.tr.setMeta(lineFocusKey, { refresh: true }));
}

/** 参与「阅读模式淡化」排除的富内容块类型。 */
const DIM_EXCLUDED_TYPES = new Set([
  'codeBlock',
  'image',
  'imageBlock',
  'table',
  'tableCell',
  'tableHeader',
  'tableRow',
  'mermaidBlock',
  'mathBlock',
  'callout',
]);

function buildDecorations(
  doc: import('@tiptap/pm/model').Node,
  selection: Selection,
  dimOthers: boolean,
): DecorationSet {
  const cursorPos = selection.from;
  if (!dimOthers) {
    // 编辑模式：只高亮光标所在块（代码块由行级 overlay 处理）。
    // 有选区时不加块背景：选区自身已有高亮，叠加会盖住选区范围。
    if (!selection.empty) return DecorationSet.empty;
    const $pos = doc.resolve(cursorPos);
    if ($pos.depth === 0) return DecorationSet.empty;
    const blockPos = $pos.before($pos.depth);
    const node = doc.nodeAt(blockPos);
    if (!node || node.type.name === 'codeBlock') return DecorationSet.empty;
    return DecorationSet.create(doc, [
      Decoration.node(blockPos, blockPos + node.nodeSize, { class: 'mk-line-focus' }),
    ]);
  }

  // 阅读模式：高亮当前块 + 淡化其余简单块。
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.isText || node.type.name === 'hardBreak') return true;
    if (node.isLeaf && node.type.name !== 'image') return true;
    if (DIM_EXCLUDED_TYPES.has(node.type.name)) return true;

    if (pos <= cursorPos && cursorPos < pos + node.nodeSize) {
      if (!selection.empty) return false;
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'mk-line-focus' }));
    } else {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'mk-line-dim' }));
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * 代码块内「当前行」高亮：ProseMirror 的 code_block 是一个整体节点，
 * 行与行之间没有节点边界，无法用 decoration 做行级高亮。
 *
 * 高亮条用 fixed 定位挂在 body 上，坐标直接取自 pre 的视口矩形，
 * 不依赖任何定位上下文。原因有两个：
 * - 不能挂进 pre：pre 在 PM 的 DOM 同步范围内，多余的子节点会被清掉
 *   （高亮「出现后消失」）。
 * - 不能挂滚动容器用 absolute：容器是 position: static，overlay 会相对
 *   更外层祖先定位，位置整体偏移且滚动时不跟内容走。
 * fixed 方案下滚动与尺寸变化由 scroll / resize 监听驱动重算。
 */
const codeLineOverlay: {
  el: HTMLElement | null;
  targetPos: number | null;
} = { el: null, targetPos: null };
let currentView: EditorView | null = null;
let lastCursorPos = -1;
let listening = false;

function clearCodeLineOverlay() {
  codeLineOverlay.el?.remove();
  codeLineOverlay.el = null;
  codeLineOverlay.targetPos = null;
}

function repositionOverlay() {
  if (!currentView) return;
  updateCodeLineOverlay(currentView, currentView.state, true);
}

/** 找到编辑器的滚动容器（mk-editor 或首个 overflowY auto/scroll 的祖先）。 */
function findScroller(): HTMLElement | null {
  if (!currentView) return null;
  let el: HTMLElement | null = currentView.dom.parentElement;
  while (el && el !== document.body) {
    const ov = getComputedStyle(el).overflowY;
    if (ov === 'auto' || ov === 'scroll') return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * 滚动、窗口尺寸、以及「阅读模式切换」都会让 fixed 坐标失效：
 * 阅读模式收窄内容区会让文本重排，代码块整体位移，但窗口尺寸并未变化，
 * 所以除了 scroll/resize 还要盯住布局 —— 用 ResizeObserver 观察代码块自身，
 * 并监听 html 的 class 变化（focus-mode 切换）。
 */
let layoutObserver: ResizeObserver | null = null;
let observedPre: HTMLElement | null = null;
let classObserver: MutationObserver | null = null;

function ensureListeners(pre: HTMLElement) {
  if (!listening) {
    listening = true;
    window.addEventListener('scroll', repositionOverlay, { capture: true, passive: true });
    window.addEventListener('resize', repositionOverlay, { passive: true });
    layoutObserver = new ResizeObserver(() => repositionOverlay());
    classObserver = new MutationObserver(() => {
      // 布局在这一帧之后才稳定，等两帧再量
      requestAnimationFrame(() => requestAnimationFrame(repositionOverlay));
    });
    classObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  // 代码块重渲染后是新的 DOM 节点，需要改观察目标
  if (observedPre !== pre) {
    if (observedPre) layoutObserver?.unobserve(observedPre);
    observedPre = pre;
    layoutObserver?.observe(pre);
  }
}

function updateCodeLineOverlay(view: EditorView | null, state: EditorState, force = false) {
  const cursorPos = state.selection.from;
  if (!force && cursorPos === lastCursorPos && codeLineOverlay.el?.isConnected) {
    return;
  }
  lastCursorPos = cursorPos;

  // 选区存在时当前行由选区背景负责，隐藏代码块光标行高亮，避免两套高亮叠加。
  if (!state.selection.empty) {
    clearCodeLineOverlay();
    return;
  }

  const $pos = state.doc.resolve(cursorPos);
  let targetPos: number | null = null;
  if ($pos.depth > 0) {
    const blockPos = $pos.before($pos.depth);
    if (state.doc.nodeAt(blockPos)?.type.name === 'codeBlock') targetPos = blockPos;
  }

  if (codeLineOverlay.targetPos !== targetPos || !codeLineOverlay.el) {
    clearCodeLineOverlay();
    if (targetPos === null || !view) return;
    codeLineOverlay.targetPos = targetPos;
  }

  const node = state.doc.nodeAt(targetPos!);
  const shell = view!.nodeDOM(targetPos!);
  const pre = shell instanceof HTMLElement ? shell.querySelector('pre') : null;
  if (!node || !pre) return;

  if (!codeLineOverlay.el) {
    const overlay = document.createElement('div');
    overlay.className = 'mk-code-line-highlight';
    document.body.appendChild(overlay);
    codeLineOverlay.el = overlay;
  }
  ensureListeners(pre);

  // 光标在 code_block 内容中的偏移 → 行号（内容从 blockPos + 1 开始）。
  const offset = Math.max(0, cursorPos - targetPos! - 1);
  const lineIndex = node.textContent.slice(0, offset).split('\n').length - 1;

  const style = getComputedStyle(pre);
  const lineHeight = parseFloat(style.lineHeight) || 20;
  const paddingTop = parseFloat(style.paddingTop) || 0;

  const preRect = pre.getBoundingClientRect();
  const lineTop = preRect.top + paddingTop + lineIndex * lineHeight;
  const lineBottom = lineTop + lineHeight;
  const overlay = codeLineOverlay.el!;
  overlay.style.position = 'fixed';
  // 只用 pre 的可见区域做基准：pre 内部横向滚动时高亮条不应跟着移动。
  overlay.style.left = `${preRect.left}px`;
  overlay.style.width = `${preRect.width}px`;

  // fixed 元素不参与任何祖先的 overflow 裁剪，所以裁剪边界要自己算：
  // 代码块可能被滚动容器（工具栏下方）切掉一部分，高亮条必须跟着被切掉，
  // 否则会浮在工具栏上；整行都在可视区外时直接隐藏。
  const viewport = findScroller();
  const viewTop = viewport ? viewport.getBoundingClientRect().top + viewport.clientTop : 0;
  const viewBottom = viewport ? viewTop + viewport.clientHeight : window.innerHeight;
  const clipTop = Math.max(preRect.top, viewTop);
  const clipBottom = Math.min(preRect.bottom, viewBottom);

  const visibleTop = Math.max(lineTop, clipTop);
  const visibleBottom = Math.min(lineBottom, clipBottom);
  const visible = clipBottom > clipTop && visibleBottom > visibleTop && preRect.width > 0;
  if (!visible) {
    overlay.style.visibility = 'hidden';
    return;
  }
  overlay.style.visibility = 'visible';
  overlay.style.top = `${visibleTop}px`;
  overlay.style.height = `${visibleBottom - visibleTop}px`;
}

export const LineFocus = Extension.create<LineFocusOptions>({
  name: 'lineFocus',

  addOptions() {
    return { isEnabled: () => true };
  },

  addProseMirrorPlugins() {
    const isEnabled = this.options.isEnabled;
    if (!isEnabled()) return [];

    const isFocusMode = () => document.documentElement.classList.contains('focus-mode');

    return [
      new Plugin<DecorationSet>({
        key: lineFocusKey,
        state: {
          init: (_config: unknown, state: EditorState) =>
            isEnabled()
              ? buildDecorations(state.doc, state.selection, isFocusMode())
              : DecorationSet.empty,
          apply: (tr: Transaction, _old: DecorationSet) => {
            if (!isEnabled()) return DecorationSet.empty;
            if (tr.getMeta(lineFocusKey)) {
              return buildDecorations(tr.doc, tr.selection, isFocusMode());
            }
            if (!tr.selectionSet && !tr.docChanged) return _old;
            // 文档变化时基于新文档整体重建，避免映射遗漏。
            return buildDecorations(tr.doc, tr.selection, isFocusMode());
          },
        },
        view(editorView: EditorView) {
          currentView = editorView;
          return {
            destroy() {
              currentView = null;
              clearCodeLineOverlay();
              layoutObserver?.disconnect();
              layoutObserver = null;
              classObserver?.disconnect();
              classObserver = null;
              observedPre = null;
              listening = false;
            },
          };
        },
        props: {
          decorations(state) {
            if (!isEnabled()) {
              clearCodeLineOverlay();
              return DecorationSet.empty;
            }
            updateCodeLineOverlay(currentView, state);
            return lineFocusKey.getState(state)!;
          },
        },
      }),
    ];
  },
});
