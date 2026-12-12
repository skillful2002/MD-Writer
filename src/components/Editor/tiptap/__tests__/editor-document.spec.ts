// @vitest-environment happy-dom
/**
 * 回归：打开文件后按 Cmd/Ctrl+Z 不应把整篇内容撤成空白。
 *
 * 打开文件的真实时序是「标签先创建（content 为空）→ 编辑器挂载 → 异步读盘
 * → 内容灌进编辑器」。灌入走的是整篇替换事务，若记进 undo 历史，用户第一次
 * 撤销就会把文件内容清空。这里用真实 history 插件固化「替换不入历史」的行为。
 */
import { ref } from 'vue';
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';
import { parseMarkdown } from '../markdown/parser';
import {
  handleHistoryShortcut,
  replaceDocumentAndResetHistory,
  replaceDocumentWithoutHistory,
} from '../editor-document';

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
    content: '<p></p>',
  });
  return editor;
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

const MD = '第一章\n\n正文内容\n';

function loadFile(ed: Editor): void {
  replaceDocumentWithoutHistory(ed, parseMarkdown(ed.schema, MD).toJSON());
}

describe('replaceDocumentWithoutHistory', () => {
  it('空白编辑器载入文件后没有可撤销步骤，撤销不会清空内容', () => {
    const ed = mountEditor();
    loadFile(ed);

    expect(ed.state.doc.textContent).toContain('正文内容');
    expect(ed.can().undo()).toBe(false);

    ed.commands.undo();
    expect(ed.state.doc.textContent).toContain('正文内容');
    expect(ed.state.doc.textContent).toContain('第一章');
  });

  it('载入后用户自己的编辑仍可撤销，且撤销只退回载入后的状态', () => {
    const ed = mountEditor();
    loadFile(ed);
    const loadedText = ed.state.doc.textContent;

    ed.commands.insertContentAt(1, 'X');
    expect(ed.state.doc.textContent).not.toBe(loadedText);
    expect(ed.can().undo()).toBe(true);

    ed.commands.undo();
    expect(ed.state.doc.textContent).toBe(loadedText);
    // 替换本身不在历史里，退回到载入状态后就再没有可撤销的步骤
    expect(ed.can().undo()).toBe(false);
  });

  it('内容未变化时不派发事务，返回 false', () => {
    const ed = mountEditor();
    loadFile(ed);

    expect(replaceDocumentWithoutHistory(ed, parseMarkdown(ed.schema, MD).toJSON())).toBe(false);
  });
});

describe('replaceDocumentAndResetHistory', () => {
  it('覆盖恢复后撤销栈为空，撤销不会退回恢复前的内容', () => {
    const ed = mountEditor();
    loadFile(ed);
    // 用户编辑一步，此时撤销栈里有内容
    ed.commands.insertContentAt(1, 'X');
    expect(ed.can().undo()).toBe(true);

    replaceDocumentAndResetHistory(ed, parseMarkdown(ed.schema, '恢复后的内容\n').toJSON());

    expect(ed.state.doc.textContent).toContain('恢复后的内容');
    // 撤销栈被清空：这是与 replaceDocumentWithoutHistory 的关键区别
    expect(ed.can().undo()).toBe(false);
    ed.commands.undo();
    expect(ed.state.doc.textContent).toContain('恢复后的内容');
    expect(ed.state.doc.textContent).not.toContain('正文内容');
  });

  it('内容与当前一致时也要重建状态（否则撤销栈清不掉）', () => {
    const ed = mountEditor();
    loadFile(ed);
    ed.commands.insertContentAt(1, 'X');
    ed.commands.undo();
    ed.commands.insertContentAt(1, 'Y');
    expect(ed.can().undo()).toBe(true);

    // 目标内容与当前文档相同，仍应返回 true 并清空撤销栈
    expect(replaceDocumentAndResetHistory(ed, ed.state.doc.toJSON())).toBe(true);
    expect(ed.can().undo()).toBe(false);
  });

  it('销毁后的编辑器直接返回 false', () => {
    const ed = mountEditor();
    ed.destroy();
    expect(replaceDocumentAndResetHistory(ed, { type: 'doc', content: [] })).toBe(false);
  });
});

describe('handleHistoryShortcut', () => {
  const cmdZ = { key: 'z', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };

  it('没有可撤销步骤时仍返回 true（吃掉按键，阻止浏览器原生撤销）', () => {
    const ed = mountEditor();
    loadFile(ed);
    const before = ed.state.doc.textContent;

    expect(handleHistoryShortcut(ed, cmdZ)).toBe(true);
    expect(ed.state.doc.textContent).toBe(before);
  });

  it('有用户编辑时正常撤销一步', () => {
    const ed = mountEditor();
    loadFile(ed);
    const loadedText = ed.state.doc.textContent;
    ed.commands.insertContentAt(1, 'Y');
    expect(ed.state.doc.textContent).not.toBe(loadedText);

    expect(handleHistoryShortcut(ed, cmdZ)).toBe(true);
    expect(ed.state.doc.textContent).toBe(loadedText);
  });

  it('不干预其他按键', () => {
    const ed = mountEditor();
    expect(handleHistoryShortcut(ed, { ...cmdZ, key: 'a' })).toBe(false);
    expect(handleHistoryShortcut(ed, { ...cmdZ, metaKey: false })).toBe(false);
    expect(handleHistoryShortcut(ed, { ...cmdZ, altKey: true })).toBe(false);
  });
});
