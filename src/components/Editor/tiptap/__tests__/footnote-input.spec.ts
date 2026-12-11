// @vitest-environment happy-dom
/**
 * 脚注输入链路回归：纯转换函数 + 真实 Editor。
 *
 * 锁住两条不变量：
 *   1. 打字路径 `[^1]` 先被 footnoteRef 输入规则转成原子节点，`: 内容` 留在
 *      段落文本里；「前缀后有内容且输入稳定」时整体转成 footnoteBlock，
 *      内容（含行内 mark）不丢失；
 *   2. 只有 `[^1]: `（无内容）时保持普通段落，不生成空脚注块——IME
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
import { convertPendingFootnote } from '../extensions/markdown-input';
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
  const tr = convertPendingFootnote(state.tr, state.doc);
  return tr ? tr.doc : null;
}

/** 形态 A 段落：[footnoteRef(label), text(": 内容")] */
function pendingParaA(label: string, text: string): PMNode {
  return schema.nodes.paragraph.create(null, [
    schema.nodes.footnoteRef.create({ label }),
    schema.text(text),
  ]);
}

describe('convertPendingFootnote 纯函数', () => {
  it('形态 A：footnoteRef + `: 内容` 转成 footnoteBlock，删掉字面前缀', () => {
    const out = convert(docOf(pendingParaA('1', ': 这是内容')));
    expect(out).not.toBeNull();

    const block = out!.firstChild!;
    expect(out!.childCount).toBe(1);
    expect(block.type.name).toBe('footnoteBlock');
    expect(block.attrs.label).toBe('1');
    expect(block.childCount).toBe(1);
    expect(block.firstChild!.type.name).toBe('paragraph');
    expect(block.textContent).toBe('这是内容');
  });

  it('形态 B：纯文本 `[^foo]: 内容` 段落同样转换', () => {
    const out = convert(docOf(p('[^foo]: 内容')));
    expect(out).not.toBeNull();
    expect(out!.firstChild!.type.name).toBe('footnoteBlock');
    expect(out!.firstChild!.attrs.label).toBe('foo');
    expect(out!.firstChild!.textContent).toBe('内容');
  });

  it('`: ` 后只有空白（`:  `）不转换', () => {
    expect(convert(docOf(pendingParaA('1', ':  ')))).toBeNull();
    expect(convert(docOf(p('[^1]:   ')))).toBeNull();
  });

  it('只有 `[^1]: ` 前缀、没有内容时不转换', () => {
    expect(convert(docOf(pendingParaA('1', ': ')))).toBeNull();
    expect(convert(docOf(p('[^1]: ')))).toBeNull();
    expect(convert(docOf(p('[^1]:')))).toBeNull();
  });

  it('非顶层块（引用块内）不转换', () => {
    const inner = docOf(pendingParaA('1', ': 内容'));
    const bq = schema.nodes.blockquote.create(null, inner);
    expect(convert(docOf(bq))).toBeNull();
  });

  it('内容带行内 mark 时原样保留', () => {
    const para = schema.nodes.paragraph.create(null, [
      schema.nodes.footnoteRef.create({ label: 'x' }),
      schema.text(': 内容', [bold]),
    ]);
    const out = convert(docOf(para));
    expect(out).not.toBeNull();
    const inner = out!.firstChild!.firstChild!;
    expect(inner.firstChild!.marks.map((m) => m.type.name)).toEqual(['bold']);
  });

  it('引用与定义之间隔着普通段落时各自独立转换', () => {
    const out = convert(
      docOf(pendingParaA('1', ': 第一段'), p('中间段落'), pendingParaA('2', ': 第二段')),
    );
    expect(out).not.toBeNull();
    expect(out!.childCount).toBe(3);
    expect(out!.child(0).type.name).toBe('footnoteBlock');
    expect(out!.child(0).attrs.label).toBe('1');
    expect(out!.child(2).type.name).toBe('footnoteBlock');
    expect(out!.child(2).attrs.label).toBe('2');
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
  it('逐字符输入 `[^1]: 内容` 后转成脚注块', () => {
    const ed = mountEditor();
    typeText(ed, '[^1]: 这是脚注内容');

    const block = ed.state.doc.firstChild!;
    expect(block.type.name).toBe('footnoteBlock');
    expect(block.attrs.label).toBe('1');
    expect(block.textContent).toBe('这是脚注内容');
    // StarterKit 的 TrailingNode 会在文档末尾非段落块后补一个空段落（框架标准行为）
    const rest: string[] = [];
    ed.state.doc.forEach((n, i) => {
      if (i > 0) rest.push(`${n.type.name}:${JSON.stringify(n.textContent)}`);
    });
    expect(rest).toEqual(['paragraph:""']);
  });

  it('一次性插入 `[^1]: 中华人民共和国`（模拟 IME 上屏）后转换正确', () => {
    const ed = mountEditor();
    ed.view.dispatch(ed.state.tr.insertText('[^1]: 中华人民共和国', 1));

    const block = ed.state.doc.firstChild!;
    expect(block.type.name).toBe('footnoteBlock');
    expect(block.attrs.label).toBe('1');
    expect(block.textContent).toBe('中华人民共和国');
  });

  it('只输入 `[^1]: ` 时仍是普通段落，不生成空脚注块', () => {
    const ed = mountEditor();
    typeText(ed, '[^1]: ');

    expect(ed.state.doc.childCount).toBe(1);
    expect(ed.state.doc.firstChild!.type.name).toBe('paragraph');
    // 引用已转成节点，`: ` 留在段落文本里
    const para = ed.state.doc.firstChild!;
    expect(para.childCount).toBe(2);
    expect(para.firstChild!.type.name).toBe('footnoteRef');
    expect(para.lastChild!.text).toBe(': ');
  });

  it('脚注内容里继续打中文（模拟 IME 后续输入）落在脚注块内', () => {
    const ed = mountEditor();
    typeText(ed, '[^1]: ');
    typeText(ed, '中文内容');

    const block = ed.state.doc.firstChild!;
    expect(block.type.name).toBe('footnoteBlock');
    expect(block.textContent).toBe('中文内容');
  });
});
