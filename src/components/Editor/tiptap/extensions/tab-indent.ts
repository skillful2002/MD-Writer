/**
 * Tab 缩进扩展
 *
 * 背景：编辑器此前没有注册 Tab 的按键处理，浏览器默认行为把焦点移到下一个
 * 可聚焦元素——代码块头部语言按钮是 <button>，于是 Tab 表现为「在代码段之间
 * 跳转」。这里接管 Tab，恢复正常的编辑语义：
 *
 *  - 无选区：Tab 在光标处插入「Tab 宽度」配置的空格（2 或 4）；
 *  - 有选区：Tab 在选区涉及的所有行行首插入该数量的空格；
 *  - Shift+Tab：反向——行首删除至多该数量的空格；行首无空格则该行不动。
 *
 * 两个让位场景：
 *  - 表格单元格内不接管（保留 TipTap 表格的 Tab/Shift+Tab 单元格导航）；
 *  - AI ghost 补全存在时不接管（Tab 语义为「接受补全」，交给 ghost 插件）。
 */
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { Node } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import type { Selection } from '@tiptap/pm/state';
import { AiGhostTextKey } from './ai-ghost-text';

export interface TabIndentOptions {
  /** 当前 Tab 宽度（空格数），来自设置面板，运行时读取。 */
  tabWidth: () => number;
}

/** 收集文本块内与 [from, to) 相交的行（doc 坐标）。
 *  文本块可能是多行（代码块等）：按 `\n` 切行，hardBreak 也算行边界；
 *  行内原子（图片/行内公式等）不改变行边界。 */
function collectLinesInBlock(
  node: Node,
  blockStart: number,
  from: number,
  to: number,
): Array<{ from: number; to: number }> {
  const blockEnd = blockStart + node.content.size;
  const lines: Array<{ from: number; to: number }> = [];
  let lineStart = blockStart;
  const pushLine = (lineFrom: number, lineTo: number) => {
    if (lineTo > from && lineFrom < to) lines.push({ from: lineFrom, to: lineTo });
  };
  node.forEach((child, offset) => {
    const childStart = blockStart + offset;
    if (child.isText) {
      const text = child.text ?? '';
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) {
          pushLine(lineStart, childStart + i);
          lineStart = childStart + i + 1;
        }
      }
    } else if (child.type.name === 'hardBreak') {
      pushLine(lineStart, childStart);
      lineStart = childStart + child.nodeSize;
    }
  });
  pushLine(lineStart, blockEnd);
  return lines;
}

/** 收集选区（from..to）覆盖的所有行（跨文本块；文本块即文档中的一行）。 */
function collectBlocks(
  doc: Node,
  from: number,
  to: number,
): Array<{ from: number; to: number }> {
  const lines: Array<{ from: number; to: number }> = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const blockStart = pos + 1;
    if (blockStart + node.content.size < from || blockStart > to) return false;
    lines.push(...collectLinesInBlock(node, blockStart, from, to));
    return false; // 文本块内部不会再嵌套文本块
  });
  return lines;
}

/** 光标（doc 坐标 pos）所在的行（blockStart 为该文本块内容的 doc 坐标起点）。 */
function cursorLine(
  node: Node,
  blockStart: number,
  pos: number,
): { from: number; to: number } | null {
  let lineStart = blockStart;
  let found = false;
  node.forEach((child, offset) => {
    if (found) return false;
    const childStart = blockStart + offset;
    if (child.isText) {
      const text = child.text ?? '';
      for (let i = 0; i < text.length; i++) {
        if (childStart + i >= pos) {
          found = true;
          return false;
        }
        if (text.charCodeAt(i) === 10) lineStart = childStart + i + 1;
      }
    } else if (child.type.name === 'hardBreak') {
      if (childStart >= pos) {
        found = true;
        return false;
      }
      lineStart = childStart + child.nodeSize;
    }
  });
  return { from: lineStart, to: blockStart + node.content.size };
}

/** 选区（起点或终点）是否位于表格单元格内。 */
function isInTableCell(selection: Selection): boolean {
  for (const $pos of [selection.$from, selection.$to]) {
    for (let depth = $pos.depth; depth >= 1; depth--) {
      const name = $pos.node(depth).type.name;
      if (name === 'tableCell' || name === 'tableHeader') return true;
      if (depth === 1) break; // 已到顶层块，不可能再嵌套表格
    }
  }
  return false;
}

export const TabIndent = Extension.create<TabIndentOptions>({
  name: 'tabIndent',

  addOptions() {
    return { tabWidth: () => 4 };
  },

  addProseMirrorPlugins() {
    return [tabIndentPlugin(this.options.tabWidth)];
  },
});

/** 插件工厂：供扩展注册与单元测试直接构造（同 markdownInputPlugin 的可测性模式）。 */
export function tabIndentPlugin(getTabWidth: () => number): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view: EditorView, event: KeyboardEvent) {
        if (event.key !== 'Tab' || event.isComposing) return false;

        // AI ghost 补全存在时，Tab = 接受补全，交回 ghost 插件处理。
        const ghost = AiGhostTextKey.getState(view.state);
        if (ghost?.ghostText) return false;

        const { state } = view;
        const { selection } = state;

        // 表格单元格内：保留表格的 Tab/Shift+Tab 单元格导航。
        if (isInTableCell(selection)) return false;

        const tabWidth = Math.max(1, Math.floor(getTabWidth() || 1));
        const { from, to, empty } = selection;
        let lines: Array<{ from: number; to: number }> = [];
        if (empty) {
          // 无选区：Shift+Tab 作用于光标所在行。
          const parent = selection.$from.parent;
          if (parent.isTextblock) {
            const line = cursorLine(parent, selection.$from.before() + 1, from);
            if (line) lines = [line];
          }
        } else {
          lines = collectBlocks(state.doc, from, to);
        }

        event.preventDefault();

        if (event.shiftKey) {
          // Shift+Tab：行首删除至多 tabWidth 个空格；行首无空格则该行不动。
          // 倒序删除，避免行首位置随删除漂移。
          const tr = state.tr;
          let changed = false;
          for (let i = lines.length - 1; i >= 0; i--) {
            const line = lines[i];
            const text = state.doc.textBetween(line.from, line.to, undefined, '\uFFFC');
            const leading = text.match(/^ */)?.[0]?.length ?? 0;
            const remove = Math.min(leading, tabWidth);
            if (remove > 0) {
              tr.delete(line.from, line.from + remove);
              changed = true;
            }
          }
          if (changed) view.dispatch(tr);
          return true;
        }

        if (empty) {
          // 无选区：在光标处插入空格。
          view.dispatch(state.tr.insertText(' '.repeat(tabWidth), from));
          return true;
        }

        // 有选区：在所有涉及行的行首插入空格。
        // 倒序插入，避免行首位置随前一次插入偏移。
        const tr = state.tr;
        const spaces = ' '.repeat(tabWidth);
        for (let i = lines.length - 1; i >= 0; i--) {
          tr.insertText(spaces, lines[i].from);
        }
        view.dispatch(tr);
        return true;
      },
    },
  });
}
