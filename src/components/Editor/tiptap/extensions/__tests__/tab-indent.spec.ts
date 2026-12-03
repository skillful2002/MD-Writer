// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditorState, TextSelection, Plugin } from '@tiptap/pm/state';
import { EditorView } from '@tiptap/pm/view';

import { createMarkdownCompatSchema } from '../../markdown/compat-schema';
import { AiGhostTextKey } from '../ai-ghost-text';
import { tabIndentPlugin } from '../tab-indent';

describe('TabIndent handleKeyDown（真实 EditorView 端到端）', () => {
  const schema = createMarkdownCompatSchema();
  let view: EditorView | null = null;
  let mount: HTMLElement | null = null;

  beforeEach(() => {
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });
  afterEach(() => {
    if (view && !view.isDestroyed) view.destroy();
    view = null;
    if (mount) mount.remove();
    mount = null;
  });

  /** 把多行文本按段落建文档；光标初始在第一行行首。 */
  function mountDoc(content: string, tabWidth = 4): EditorView {
    const doc = schema.nodes.doc.create(
      null,
      content.split('\n').map((text) => schema.nodes.paragraph.create(null, schema.text(text))),
    );
    const state = EditorState.create({
      schema,
      doc,
      selection: TextSelection.create(doc, 1),
      plugins: [tabIndentPlugin(() => tabWidth)],
    });
    view = new EditorView(mount!, { state });
    return view;
  }

  function pressTab(shiftKey = false): boolean {
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    return Boolean(view!.someProp('handleKeyDown', (f) => f(view!, event)));
  }

  it('无选区时在光标处插入 4 个空格', () => {
    const v = mountDoc('hello world');
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 6)));
    expect(pressTab()).toBe(true);
    expect(v.state.doc.textContent).toBe('hello     world');
    // 光标落在插入的空格之后
    expect(v.state.selection.from).toBe(10);
  });

  it('按设置中的 Tab 宽度（2）插入对应数量空格', () => {
    const v = mountDoc('hello', 2);
    expect(pressTab()).toBe(true);
    expect(v.state.doc.textContent).toBe('  hello');
  });

  it('有选区时在所有涉及行的行首插入空格', () => {
    const v = mountDoc('aaa\nbbbb');
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 2, 7)));
    expect(pressTab()).toBe(true);
    expect(v.state.doc.textBetween(0, v.state.doc.content.size, '\n')).toBe('    aaa\n    bbbb');
  });

  it('Shift+Tab 删除行首至多 4 个空格', () => {
    const v = mountDoc('    indented\nno-space');
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 2, 20)));
    expect(pressTab(true)).toBe(true);
    expect(v.state.doc.textBetween(0, v.state.doc.content.size, '\n')).toBe('indented\nno-space');
  });

  it('行首无空格时 Shift+Tab 不执行任何动作', () => {
    const v = mountDoc('plain line');
    expect(pressTab(true)).toBe(true);
    expect(v.state.doc.textContent).toBe('plain line');
  });

  it('Shift+Tab 只删除存在的空格（行首 2 个空格时删 2 个）', () => {
    const v = mountDoc('  two');
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 1, 6)));
    expect(pressTab(true)).toBe(true);
    expect(v.state.doc.textContent).toBe('two');
  });

  it('代码块内多行选区按行缩进（而非整块一次）', () => {
    const codeBlock = schema.nodes.codeBlock.create(null, schema.text('line1\nline2\nline3'));
    const doc = schema.nodes.doc.create(null, [codeBlock]);
    const state = EditorState.create({
      schema,
      doc,
      // 选区从 line2 中部到 line3 中部。
      selection: TextSelection.create(doc, 10, 16),
      plugins: [tabIndentPlugin(() => 4)],
    });
    view = new EditorView(mount!, { state });
    expect(pressTab()).toBe(true);
    expect(view.state.doc.textBetween(0, view.state.doc.content.size, '\n')).toBe(
      'line1\n    line2\n    line3',
    );
  });

  it('代码块内光标在行尾时 Shift+Tab 缩进该行', () => {
    const codeBlock = schema.nodes.codeBlock.create(null, schema.text('    indented'));
    const doc = schema.nodes.doc.create(null, [codeBlock]);
    const state = EditorState.create({
      schema,
      doc,
      selection: TextSelection.create(doc, 13), // 行尾
      plugins: [tabIndentPlugin(() => 4)],
    });
    view = new EditorView(mount!, { state });
    expect(pressTab(true)).toBe(true);
    expect(view.state.doc.textContent).toBe('indented');
  });

  it('表格单元格内不接管 Tab（保留单元格导航）', () => {
    const table = schema.nodes.table.create(null, [
      schema.nodes.tableRow.create(null, [
        schema.nodes.tableCell.create(null, [
          schema.nodes.paragraph.create(null, schema.text('cell text')),
        ]),
      ]),
    ]);
    const doc = schema.nodes.doc.create(null, [table]);
    const state = EditorState.create({
      schema,
      doc,
      selection: TextSelection.create(doc, 6),
      plugins: [tabIndentPlugin(() => 4)],
    });
    view = new EditorView(mount!, { state });

    expect(pressTab()).toBe(false);
    expect(view.state.doc.eq(doc)).toBe(true);
  });

  it('AI ghost 补全存在时不接管 Tab（交给 ghost 插件接受补全）', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, schema.text('code')),
    ]);
    // 用同一 PluginKey 注册一个带 ghost 状态的替身插件，验证让位逻辑。
    const ghostStatePlugin = new Plugin({
      key: AiGhostTextKey,
      state: {
        init: () => ({ ghostText: 'suggestion', ghostPos: 4, requestSeq: 0, timer: null }),
        apply(_tr, value) {
          return value;
        },
      },
    });
    const state = EditorState.create({
      schema,
      doc,
      selection: TextSelection.create(doc, 1),
      plugins: [tabIndentPlugin(() => 4), ghostStatePlugin],
    });
    view = new EditorView(mount!, { state });

    expect(pressTab()).toBe(false);
    expect(view.state.doc.textContent).toBe('code');
  });
});
