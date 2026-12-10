// @vitest-environment happy-dom
/**
 * 定义列表在**真实 Editor schema** 下的集成回归：
 *
 *   1. createEditorExtensions 注册了 dl/dt/dd 三个节点，content 表达式
 *      `(definitionTerm definitionDescription+)+` 能被 ProseMirror 接受；
 *   2. parseMarkdown 用真实 schema 产出的文档可直接 setContent，渲染出
 *      <dl>/<dt>/<dd>，并序列化回等价 Markdown；
 *   3. 第一版是纯解析路线——输入 `: ` 仍是普通段落，不产生 definitionList
 *      （不注册 input rule，避免 IME 在空块上错位）。
 */
import { ref } from 'vue';
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';
import { parseMarkdown } from '../markdown/parser';
import { serializeMarkdown } from '../markdown/serializer';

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

const MD = 'HTML\n: 超文本标记语言\n: 用于描述网页结构\n';

describe('定义列表（真实 Editor）', () => {
  it('schema 注册了 dl / dt / dd 三个节点', () => {
    const ed = mountEditor();
    expect(!!ed.schema.nodes.definitionList).toBe(true);
    expect(!!ed.schema.nodes.definitionTerm).toBe(true);
    expect(!!ed.schema.nodes.definitionDescription).toBe(true);
    expect(ed.schema.nodes.definitionList.contentMatch.matchType(
      ed.schema.nodes.definitionTerm,
    )).toBeTruthy();
  });

  it('parseMarkdown 的文档可加载进编辑器并渲染成 dl/dt/dd', () => {
    const ed = mountEditor();
    const doc = parseMarkdown(ed.schema, MD);
    ed.commands.setContent(doc.toJSON());

    expect(ed.state.doc.firstChild?.type.name).toBe('definitionList');
    expect(ed.view.dom.querySelector('dl')).not.toBeNull();
    expect(ed.view.dom.querySelectorAll('dt')).toHaveLength(1);
    expect(ed.view.dom.querySelectorAll('dd')).toHaveLength(2);
  });

  it('编辑器文档序列化回等价 Markdown', () => {
    const ed = mountEditor();
    ed.commands.setContent(parseMarkdown(ed.schema, MD).toJSON());
    const doc = ed.state.doc;
    // StarterKit 3 的 TrailingNode 会在非 paragraph 结尾的文档末尾补一个空
    // paragraph（对表格/代码块等同样如此），序列化成一行 NBSP。这是编辑器
    // 既有行为，不属于定义列表的往返结果，这里显式识别后只取定义列表本身。
    expect(doc.lastChild?.type.name).toBe('paragraph');
    expect(doc.lastChild?.childCount).toBe(0);
    const deflistOnly = ed.schema.topNodeType.create(null, doc.firstChild!);
    expect(serializeMarkdown(deflistOnly)).toBe(MD);
  });

  it('输入 `: ` 仍是普通段落（未注册 input rule）', () => {
    const ed = mountEditor();
    const view = ed.view;
    for (const ch of ': 定义') {
      const pos = view.state.selection.from;
      const handled = view.someProp('handleTextInput', (fn) =>
        fn(view, pos, pos, ch, () => view.state.tr.insertText(ch, pos)),
      );
      if (!handled) view.dispatch(view.state.tr.insertText(ch, pos));
    }
    expect(ed.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(ed.state.doc.textContent).toContain(': 定义');
    expect(ed.state.doc.firstChild?.type.name).not.toBe('definitionList');
  });
});
