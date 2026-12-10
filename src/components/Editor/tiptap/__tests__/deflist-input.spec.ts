// @vitest-environment happy-dom
/**
 * 定义列表输入链路回归：纯转换函数 + 真实 Editor。
 *
 * 锁住两条不变量：
 *   1. 转换只在「相邻两个顶层 paragraph、后者以 `: ` 开头且前缀后有内容」时发生，
 *      一次 replaceWith 重建 dl > dt + dd，术语与定义内容（含行内 mark）不丢失；
 *   2. 只输入 `: `（无内容）时保持普通 paragraph，不生成空 dt/dd——这是 IME
 *      composition 不落在空块上的前提，编排层断言见 markdown-input-ime.spec.ts。
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';
import { convertPendingDefinitionList } from '../extensions/markdown-input';
import { createMarkdownCompatSchema } from '../markdown/compat-schema';

const schema = createMarkdownCompatSchema();
const bold = schema.marks.bold.create();

function p(text?: string): PMNode {
  return schema.nodes.paragraph.create(null, text ? [schema.text(text)] : []);
}
function docOf(...blocks: PMNode[]): PMNode {
  return schema.nodes.doc.create(null, blocks);
}
function convert(doc: PMNode): PMNode | null {
  const state = EditorState.create({ schema, doc });
  const tr = convertPendingDefinitionList(state.tr, state.doc);
  return tr ? tr.doc : null;
}

describe('convertPendingDefinitionList 纯函数', () => {
  it('把 `术语` + `: 定义` 转成 dl > dt + dd，并删掉字面前缀', () => {
    const out = convert(docOf(p('术语'), p(': 定义')));
    expect(out).not.toBeNull();

    const dl = out!.firstChild!;
    expect(out!.childCount).toBe(1);
    expect(dl.type.name).toBe('definitionList');
    expect(dl.childCount).toBe(2);
    expect(dl.child(0).type.name).toBe('definitionTerm');
    expect(dl.child(0).textContent).toBe('术语');
    expect(dl.child(1).type.name).toBe('definitionDescription');
    expect(dl.child(1).textContent).toBe('定义');
    expect(dl.child(1).firstChild!.type.name).toBe('paragraph');
  });

  it('只有 `: ` 前缀、后面没有内容时不转换', () => {
    expect(convert(docOf(p('术语'), p(': ')))).toBeNull();
  });

  it('`:  ` 后面只有空白时不转换', () => {
    expect(convert(docOf(p('术语'), p(':  ')))).toBeNull();
  });

  it('单个 `: 内容` 段落（无术语前驱）不转换', () => {
    expect(convert(docOf(p(': 内容')))).toBeNull();
  });

  it('前一个块是 heading / 非 paragraph 时不转换', () => {
    const h = schema.nodes.heading.create({ level: 2 }, [schema.text('标题')]);
    expect(convert(docOf(h, p(': 定义')))).toBeNull();
  });

  it('术语段落为空时不转换', () => {
    expect(convert(docOf(p(), p(': 定义')))).toBeNull();
  });

  it('术语带行内 mark 时原样保留', () => {
    const term = schema.nodes.paragraph.create(null, [schema.text('术语', [bold])]);
    const out = convert(docOf(term, p(': 定义')));
    expect(out).not.toBeNull();
    expect(out!.firstChild!.child(0).firstChild!.marks.map((m) => m.type.name)).toEqual(['bold']);
  });

  it('定义内容带行内 mark 时原样保留', () => {
    const desc = schema.nodes.paragraph.create(null, [
      schema.text(': '),
      schema.text('定义', [bold]),
    ]);
    const out = convert(docOf(p('术语'), desc));
    expect(out).not.toBeNull();
    const para = out!.firstChild!.child(1).firstChild!;
    expect(para.textContent).toBe('定义');
    expect(para.firstChild!.marks.map((m) => m.type.name)).toEqual(['bold']);
  });
});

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
    content: '<p>术语</p><p></p>',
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

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

describe('真实 Editor 输入链路', () => {
  it('逐字符输入 `: 定义` 后转成定义列表', () => {
    const ed = mountEditor();
    ed.commands.setTextSelection(5);
    typeText(ed, ': 定义');

    const dl = ed.state.doc.firstChild!;
    expect(dl.type.name).toBe('definitionList');
    expect(dl.child(0).textContent).toBe('术语');
    expect(dl.child(1).textContent).toBe('定义');
  });

  it('一次性插入 `: 中华人民共和国`（模拟 IME 上屏）后术语与中文各归其位', () => {
    const ed = mountEditor();
    ed.view.dispatch(ed.state.tr.insertText(': 中华人民共和国', 5));

    const dl = ed.state.doc.firstChild!;
    expect(dl.type.name).toBe('definitionList');
    expect(dl.childCount).toBe(2);
    expect(dl.child(0).textContent).toBe('术语');
    expect(dl.child(1).textContent).toBe('中华人民共和国');
  });

  it('只输入 `: ` 时仍是两个普通段落，不生成空 dt/dd', () => {
    const ed = mountEditor();
    ed.view.dispatch(ed.state.tr.insertText(': ', 5));

    expect(ed.state.doc.childCount).toBe(2);
    expect(ed.state.doc.child(0).type.name).toBe('paragraph');
    expect(ed.state.doc.child(1).type.name).toBe('paragraph');
    expect(ed.state.doc.child(1).textContent).toBe(': ');
  });
});
