import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type Selection, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const selectionBackgroundKey = new PluginKey<DecorationSet>('selectionBackground');

/**
 * 选中背景扩展：
 * WebKit（Tauri 在 macOS 上用的就是 WKWebView）的 ::selection 背景只绘制
 * 字形内容区，行距空隙会露出编辑器底色，多行选中时呈「条纹」。这里以 inline
 * decoration 重绘选区背景——inline 元素背景配合 padding 与
 * box-decoration-break:clone 可覆盖整个行盒（CSS 见 editor.css 的
 * .mk-selection-bg），行间背景与选中内容背景一致。
 * ::selection 的背景在 CSS 中被置为透明，避免与 decoration 双重着色。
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
    if (!node.isTextblock && node.type.name !== 'codeBlock' && node.type.name !== 'frontmatter') {
      return true;
    }
    const start = Math.max(from, pos + 1);
    const end = Math.min(to, pos + node.nodeSize - 1);
    if (start < end) {
      decorations.push(Decoration.inline(start, end, { class: 'mk-selection-bg' }));
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

export const SelectionBackground = Extension.create({
  name: 'selectionBackground',

  addProseMirrorPlugins() {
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
        props: {
          decorations(state) {
            return selectionBackgroundKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
