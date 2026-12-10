// @vitest-environment happy-dom
/**
 * 「整列对齐」命令的集成回归。
 *
 * Markdown 的对齐是列级语义（分隔行 `:---` / `:---:` / `---:`），因此点击工具条
 * 后必须把该列**所有行**的单元格 align 一起更新，否则编辑器视觉与导出结果不一致。
 * 这里用真实 Editor + createEditorExtensions 驱动 runBubbleMenuAction，锁住：
 *   1. 只有目标列变化，其它列不受影响；
 *   2. 序列化出的分隔行能被解析器重新识别；
 *   3. 清除对齐后回到纯 `---`。
 */
import { ref } from 'vue';
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';
import { canRunTableCommand, runBubbleMenuAction } from '../editor-commands';
import { parseMarkdown } from '../markdown/parser';
import { serializeMarkdown } from '../markdown/serializer';

const TABLE_HTML = [
  '<table><tbody>',
  '<tr><th>A</th><th>B</th></tr>',
  '<tr><td>1</td><td>2</td></tr>',
  '<tr><td>3</td><td>4</td></tr>',
  '</tbody></table>',
].join('');

let editor: Editor | null = null;
let mount: HTMLElement | null = null;

function mountEditor(): Editor {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  editor = new Editor({
    element: mount,
    extensions: createEditorExtensions({
      slashMenuRef: ref<SlashMenuController | null>(null),
      slashMenuItems: ref<SlashCommandItem[]>([]),
      slashMenuCommand: ref<(item: SlashCommandItem) => void>(() => {}),
    }),
    content: TABLE_HTML,
  });
  return editor;
}

/** 把光标放到表头文字为 target 的单元格内。 */
function putCursorInCell(ed: Editor, target: string) {
  let cursor = -1;
  ed.state.doc.descendants((node, pos) => {
    if (cursor >= 0) return false;
    if (node.type.name === 'tableHeader' && node.textContent === target) {
      cursor = pos + 2; // cell 开标签 + paragraph 开标签
      return false;
    }
    return true;
  });
  expect(cursor).toBeGreaterThan(0);
  ed.commands.setTextSelection(cursor);
}

/** 读取每一行第 colIndex 列的 align。 */
function columnAligns(ed: Editor, colIndex: number): (string | null)[] {
  const result: (string | null)[] = [];
  const table = ed.state.doc.firstChild!;
  table.forEach((row) => {
    let idx = 0;
    row.forEach((cell) => {
      if (idx === colIndex) result.push(cell.attrs.align ?? null);
      idx += 1;
    });
  });
  return result;
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

describe('整列对齐命令', () => {
  it('(1) 表格内可执行，列居中只改目标列', () => {
    const ed = mountEditor();
    putCursorInCell(ed, 'B');

    expect(canRunTableCommand(ed, 'table.setColumnAlign.center')).toBe(true);
    runBubbleMenuAction(ed, 'table.setColumnAlign.center');

    expect(columnAligns(ed, 1)).toEqual(['center', 'center', 'center']);
    expect(columnAligns(ed, 0)).toEqual([null, null, null]);
  });

  it('(2) 序列化出的分隔行含 :---:，重新解析后对齐保持', () => {
    const ed = mountEditor();
    putCursorInCell(ed, 'B');
    runBubbleMenuAction(ed, 'table.setColumnAlign.center');

    const md = serializeMarkdown(ed.state.doc);
    const sep = md.split('\n')[1];
    const cells = sep.trim().slice(1, -1).split('|').map((s) => s.trim());
    expect(cells[0]).not.toContain(':'); // 第一列仍是纯 ---
    expect(cells[1]).toMatch(/^:-+:$/); // 第二列居中

    const reparsed = parseMarkdown(ed.schema, md);
    const aligns: (string | null)[] = [];
    reparsed.firstChild!.firstChild!.forEach((cell) => aligns.push(cell.attrs.align ?? null));
    expect(aligns).toEqual([null, 'center']);
  });

  it('(3) 左/右对齐与清除对齐', () => {
    const ed = mountEditor();
    putCursorInCell(ed, 'B');

    runBubbleMenuAction(ed, 'table.setColumnAlign.right');
    expect(columnAligns(ed, 1)).toEqual(['right', 'right', 'right']);
    expect(serializeMarkdown(ed.state.doc).split('\n')[1]).toMatch(/-+:/);

    runBubbleMenuAction(ed, 'table.setColumnAlign.left');
    expect(columnAligns(ed, 1)).toEqual(['left', 'left', 'left']);
    expect(serializeMarkdown(ed.state.doc).split('\n')[1]).toMatch(/:-+/);

    runBubbleMenuAction(ed, 'table.setColumnAlign.none');
    expect(columnAligns(ed, 1)).toEqual([null, null, null]);
    expect(serializeMarkdown(ed.state.doc).split('\n')[1]).not.toContain(':');
  });

  it('(4) 光标在第一列时不影响第二列', () => {
    const ed = mountEditor();
    putCursorInCell(ed, 'A');
    runBubbleMenuAction(ed, 'table.setColumnAlign.center');

    expect(columnAligns(ed, 0)).toEqual(['center', 'center', 'center']);
    expect(columnAligns(ed, 1)).toEqual([null, null, null]);
  });
});
