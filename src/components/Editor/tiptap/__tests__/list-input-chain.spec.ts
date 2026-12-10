// @vitest-environment happy-dom
/**
 * 列表输入链路的集成回归：用真实 Editor + createEditorExtensions 驱动
 * handleTextInput，锁住两条配置/编排不变量——
 *
 *   1. StarterKit 的列表 input rules 已清空：输入 `1. ` / `- ` 后是 pending
 *      paragraph（保留字面前缀），**不会**立即生成一个空的 listItem。这正是
 *      中文 IME 上屏产生「1. 拼音」「2. 中文」两个列表项的温床。
 *   2. 前缀后有了内容，markdownInput 的 appendTransaction 会把它转成
 *      真正的 orderedList/bulletList，且只有一个列表项。
 *
 * 状态机层的 composition 不变量另见 extensions/__tests__/markdown-input-ime.spec.ts。
 */
import { ref } from 'vue';
import { Editor } from '@tiptap/vue-3';
import type { Node as PMNode } from '@tiptap/pm/model';
import { afterEach, describe, expect, it } from 'vitest';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';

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

/** 走真实的 handleTextInput 路径（input rules 会在这里触发）。 */
function typeText(ed: Editor, text: string) {
  const view = ed.view;
  for (const ch of text) {
    const from = view.state.selection.from;
    const handled = view.someProp('handleTextInput', (fn) =>
      fn(view, from, from, ch, () => view.state.tr.insertText(ch, from)),
    );
    if (!handled) view.dispatch(view.state.tr.insertText(ch, from));
  }
}

function findNode(doc: PMNode, name: string): PMNode | null {
  let found: PMNode | null = null;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === name) {
      found = node;
      return false;
    }
    return true;
  });
  return found;
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

describe('列表输入链路（真实 Editor）', () => {
  it('(1) 列表节点仍在 schema 中（StarterKit 只清空了 input rules）', () => {
    const ed = mountEditor();
    expect(!!ed.schema.nodes.orderedList).toBe(true);
    expect(!!ed.schema.nodes.bulletList).toBe(true);
    expect(!!ed.schema.nodes.listItem).toBe(true);
  });

  it('(2) 输入 `1. ` 后保持 pending paragraph，不生成空 listItem', () => {
    const ed = mountEditor();
    typeText(ed, '1. ');

    const first = ed.state.doc.firstChild!;
    expect(first.type.name).toBe('paragraph');
    expect(first.textContent).toBe('1. ');
    expect(findNode(ed.state.doc, 'orderedList')).toBeNull();
    expect(findNode(ed.state.doc, 'listItem')).toBeNull();
  });

  it('(3) `1. abc` 转成单个有序列表项，内容无前缀残留', () => {
    const ed = mountEditor();
    typeText(ed, '1. abc');

    const list = findNode(ed.state.doc, 'orderedList');
    expect(list).not.toBeNull();
    expect(list!.attrs.start).toBe(1);
    expect(list!.childCount).toBe(1);
    expect(list!.firstChild!.textContent).toBe('abc');
  });

  it('(4) `- 内容` 转成 bulletList，start 编号不串到无序列表', () => {
    const ed = mountEditor();
    typeText(ed, '- 项目');

    const list = findNode(ed.state.doc, 'bulletList');
    expect(list).not.toBeNull();
    expect(list!.childCount).toBe(1);
    expect(list!.firstChild!.textContent).toBe('项目');
    expect(findNode(ed.state.doc, 'orderedList')).toBeNull();
  });

  it('(5) `3. 内容` 起始编号保持', () => {
    const ed = mountEditor();
    typeText(ed, '3. 内容');

    const list = findNode(ed.state.doc, 'orderedList');
    expect(list).not.toBeNull();
    expect(list!.attrs.start).toBe(3);
    expect(list!.firstChild!.textContent).toBe('内容');
  });
});
