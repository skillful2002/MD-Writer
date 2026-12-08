import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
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
  cursorPos: number,
  dimOthers: boolean,
): DecorationSet {
  if (!dimOthers) {
    // 编辑模式：只高亮光标所在块（代码块由行级 overlay 处理）。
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
 * 这里在代码块 <pre> 内维护一个绝对定位的高亮条，随光标行移动。
 */
const codeLineOverlays = new Map<number, HTMLElement>();
let currentView: EditorView | null = null;
let lastCursorPos = -1;

function clearCodeLineOverlays() {
  codeLineOverlays.forEach((el) => el.remove());
  codeLineOverlays.clear();
}

function updateCodeLineOverlay(view: EditorView | null, state: EditorState) {
  const cursorPos = state.selection.from;
  if (cursorPos === lastCursorPos) return;
  lastCursorPos = cursorPos;

  const $pos = state.doc.resolve(cursorPos);
  let targetPos: number | null = null;
  if ($pos.depth > 0) {
    const blockPos = $pos.before($pos.depth);
    if (state.doc.nodeAt(blockPos)?.type.name === 'codeBlock') targetPos = blockPos;
  }

  for (const [pos, el] of Array.from(codeLineOverlays)) {
    if (pos !== targetPos) {
      el.remove();
      codeLineOverlays.delete(pos);
    }
  }
  if (targetPos === null || !view) return;

  const node = state.doc.nodeAt(targetPos);
  const shell = view.nodeDOM(targetPos);
  const pre = shell instanceof HTMLElement ? shell.querySelector('pre') : null;
  if (!node || !pre) return;

  pre.style.position = 'relative';

  // 光标在 code_block 内容中的偏移 → 行号（内容从 blockPos + 1 开始）。
  const offset = Math.max(0, cursorPos - targetPos - 1);
  const lineIndex = node.textContent.slice(0, offset).split('\n').length - 1;

  const style = getComputedStyle(pre);
  const lineHeight = parseFloat(style.lineHeight) || 20;
  const paddingTop = parseFloat(style.paddingTop) || 0;

  let overlay = codeLineOverlays.get(targetPos);
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'mk-code-line-highlight';
    pre.appendChild(overlay);
    codeLineOverlays.set(targetPos, overlay);
  }
  overlay.style.top = `${paddingTop + lineIndex * lineHeight}px`;
  overlay.style.height = `${lineHeight}px`;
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
              ? buildDecorations(state.doc, state.selection.from, isFocusMode())
              : DecorationSet.empty,
          apply: (tr: Transaction, _old: DecorationSet) => {
            if (!isEnabled()) return DecorationSet.empty;
            if (tr.getMeta(lineFocusKey)) {
              return buildDecorations(tr.doc, tr.selection.from, isFocusMode());
            }
            if (!tr.selectionSet && !tr.docChanged) return _old;
            // 文档变化时基于新文档整体重建，避免映射遗漏。
            return buildDecorations(tr.doc, tr.selection.from, isFocusMode());
          },
        },
        view(editorView: EditorView) {
          currentView = editorView;
          return {
            destroy() {
              currentView = null;
              clearCodeLineOverlays();
            },
          };
        },
        props: {
          decorations(state) {
            if (!isEnabled()) {
              clearCodeLineOverlays();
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
