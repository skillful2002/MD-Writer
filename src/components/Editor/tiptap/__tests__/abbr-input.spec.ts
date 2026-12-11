// @vitest-environment happy-dom
/**
 * 缩写输入链路回归：纯转换函数 + 真实 Editor。
 *
 * 锁住两条不变量：
 *   1. 打字路径 `*[标签]: 全称` 在「前缀后有内容且输入稳定」时整体转成
 *      abbreviationBlock（label attr + 全称段落），字面前缀删除；
 *   2. 只有 `*[标签]: `（无内容）时保持普通段落，不生成空定义块——IME
 *      composition 不落在空块上的前提。
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';
import { convertPendingAbbreviation } from '../extensions/markdown-input';
import { createMarkdownCompatSchema } from '../markdown/compat-schema';

const schema = createMarkdownCompatSchema();

function p(text?: string): PMNode {
  return schema.nodes.paragraph.create(null, text ? [schema.text(text)] : []);
}

function docOf(...blocks: PMNode[]): PMNode {
  return schema.nodes.doc.create(null, blocks);
}

function convert(doc: PMNode): PMNode | null {
  const state = EditorState.create({ schema, doc });
  const tr = convertPendingAbbreviation(state.tr, state.doc);
  return tr ? tr.doc : null;
}

describe('convertPendingAbbreviation 纯函数', () => {
  it('`*[HTML]: 全称` 段落转成 abbreviationBlock，删掉字面前缀', () => {
    const out = convert(docOf(p('*[HTML]: Hyper Text Markup Language')));
    expect(out).not.toBeNull();

    const block = out!.firstChild!;
    expect(out!.childCount).toBe(1);
    expect(block.type.name).toBe('abbreviationBlock');
    expect(block.attrs.label).toBe('HTML');
    expect(childTypes(block)).toEqual(['paragraph']);
    expect(block.textContent).toBe('Hyper Text Markup Language');
  });

  it('标签含连字符/数字同样转换', () => {
    const out = convert(docOf(p('*[W3C-2020]: 某某标准')));
    expect(out!.firstChild!.type.name).toBe('abbreviationBlock');
    expect(out!.firstChild!.attrs.label).toBe('W3C-2020');
  });

  it('`: ` 后只有空白不转换', () => {
    expect(convert(docOf(p('*[HTML]:   ')))).toBeNull();
  });

  it('只有前缀、没有内容时不转换', () => {
    expect(convert(docOf(p('*[HTML]: ')))).toBeNull();
    expect(convert(docOf(p('*[HTML]:')))).toBeNull();
  });

  it('空全称（`:` 后直接行尾）不转换', () => {
    expect(convert(docOf(p('*[HTML]:')))).toBeNull();
  });

  it('非顶层块（引用块内）不转换', () => {
    const bq = schema.nodes.blockquote.create(null, docOf(p('*[HTML]: 全称')));
    expect(convert(docOf(bq))).toBeNull();
  });

  it('普通段落不受影响', () => {
    expect(convert(docOf(p('普通文本')))).toBeNull();
  });

  it('多个 pending 定义各自独立转换', () => {
    const out = convert(
      docOf(p('*[HTML]: Hyper Text Markup Language'), p('中间段落'), p('*[W3C]: World Wide Web Consortium')),
    );
    expect(out!.childCount).toBe(3);
    expect(out!.child(0).type.name).toBe('abbreviationBlock');
    expect(out!.child(0).attrs.label).toBe('HTML');
    expect(out!.child(2).type.name).toBe('abbreviationBlock');
    expect(out!.child(2).attrs.label).toBe('W3C');
  });
});

function childTypes(node: PMNode): string[] {
  const types: string[] = [];
  node.forEach((child) => types.push(child.type.name));
  return types;
}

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

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

describe('真实 Editor 输入链路', () => {
  it('逐字符输入 `*[HTML]: 全称` 后转成缩写定义块', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: Hyper Text Markup Language');

    const block = ed.state.doc.firstChild!;
    expect(block.type.name).toBe('abbreviationBlock');
    expect(block.attrs.label).toBe('HTML');
    expect(block.textContent).toBe('Hyper Text Markup Language');
    // StarterKit 的 TrailingNode 会在文档末尾非段落块后补一个空段落（框架标准行为）
    const rest: string[] = [];
    ed.state.doc.forEach((n, i) => {
      if (i > 0) rest.push(`${n.type.name}:${JSON.stringify(n.textContent)}`);
    });
    expect(rest).toEqual(['paragraph:""']);
  });

  it('一次性插入 `*[HTML]: 中华人民共和国`（模拟 IME 上屏）后转换正确', () => {
    const ed = mountEditor();
    ed.view.dispatch(ed.state.tr.insertText('*[HTML]: 中华人民共和国', 1));

    const block = ed.state.doc.firstChild!;
    expect(block.type.name).toBe('abbreviationBlock');
    expect(block.attrs.label).toBe('HTML');
    expect(block.textContent).toBe('中华人民共和国');
  });

  it('只输入 `*[HTML]: ` 时仍是普通段落，不生成空定义块', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: ');

    expect(ed.state.doc.childCount).toBe(1);
    expect(ed.state.doc.firstChild!.type.name).toBe('paragraph');
    expect(ed.state.doc.firstChild!.textContent).toBe('*[HTML]: ');
  });

  it('定义块内继续打中文（模拟 IME 后续输入）落在定义块里', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: ');
    typeText(ed, '中文全称');

    const block = ed.state.doc.firstChild!;
    expect(block.type.name).toBe('abbreviationBlock');
    expect(block.textContent).toBe('中文全称');
  });
});
