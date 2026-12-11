// @vitest-environment happy-dom
/**
 * 自动配对括号 / 引号回归。
 *
 * 分两层：
 *   1. 纯决策函数 `decideAutoPair` / `isMatchedPair`：穷举所有分支（补全、跳过、
 *      收尾引号、包裹、代码上下文、引号开关）。
 *   2. 真实 Editor 输入链路：装 AutoPair 扩展，用 handleTextInput / handleKeyDown
 *      模拟真实按键，断言文档与选区。
 */
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import { createEditorExtensions } from '../../editor-extensions';
import type { SlashMenuController } from '../../editor-extensions';
import type { SlashCommandItem } from '../slash-commands';
import { decideAutoPair, isMatchedPair } from '../auto-pair';

describe('decideAutoPair 纯函数', () => {
  const base = { charBefore: '', charAfter: '', hasSelection: false, inCode: false };

  it('行首输入左括号 → 补全右半', () => {
    expect(decideAutoPair({ ...base, ch: '(' })).toEqual({
      kind: 'insert-pair',
      open: '(',
      close: ')',
    });
    expect(decideAutoPair({ ...base, ch: '[' })).toEqual({
      kind: 'insert-pair',
      open: '[',
      close: ']',
    });
    expect(decideAutoPair({ ...base, ch: '{' })).toEqual({
      kind: 'insert-pair',
      open: '{',
      close: '}',
    });
  });

  it('输入右括号且后面紧邻同一右括号 → 跳过', () => {
    expect(decideAutoPair({ ...base, ch: ')', charAfter: ')' })).toEqual({ kind: 'skip' });
    expect(decideAutoPair({ ...base, ch: ']', charAfter: ']' })).toEqual({ kind: 'skip' });
    expect(decideAutoPair({ ...base, ch: '}', charAfter: '}' })).toEqual({ kind: 'skip' });
  });

  it('输入右括号但后面不是同一字符 → 正常输入', () => {
    expect(decideAutoPair({ ...base, ch: ')', charAfter: 'x' })).toEqual({ kind: 'none' });
    expect(decideAutoPair({ ...base, ch: ')', charAfter: '' })).toEqual({ kind: 'none' });
  });

  it('引号：前面是单词字符 → 当作收尾引号，只插一个', () => {
    expect(decideAutoPair({ ...base, ch: '"', charBefore: 'a' })).toEqual({
      kind: 'insert-single',
      text: '"',
    });
    expect(decideAutoPair({ ...base, ch: "'", charBefore: '你' })).toEqual({
      kind: 'insert-single',
      text: "'",
    });
  });

  it('引号：前面是空白/行首 → 补全一对', () => {
    expect(decideAutoPair({ ...base, ch: '"', charBefore: ' ' })).toEqual({
      kind: 'insert-pair',
      open: '"',
      close: '"',
    });
    expect(decideAutoPair({ ...base, ch: "'", charBefore: '' })).toEqual({
      kind: 'insert-pair',
      open: "'",
      close: "'",
    });
  });

  it('引号：后面已紧邻同一引号 → 跳过', () => {
    expect(decideAutoPair({ ...base, ch: '"', charAfter: '"' })).toEqual({ kind: 'skip' });
  });

  it('quotes=false 时引号不处理', () => {
    expect(decideAutoPair({ ...base, ch: '"', quotes: false })).toEqual({ kind: 'none' });
    expect(decideAutoPair({ ...base, ch: "'", quotes: false })).toEqual({ kind: 'none' });
  });

  it('有选区时左括号/引号 → 包裹', () => {
    expect(decideAutoPair({ ...base, ch: '(', hasSelection: true })).toEqual({
      kind: 'wrap',
      open: '(',
      close: ')',
    });
    expect(decideAutoPair({ ...base, ch: '"', hasSelection: true })).toEqual({
      kind: 'wrap',
      open: '"',
      close: '"',
    });
  });

  it('有选区时右括号 → 不接管，交给默认替换', () => {
    expect(decideAutoPair({ ...base, ch: ')', hasSelection: true })).toEqual({ kind: 'none' });
  });

  it('代码上下文内一律不处理', () => {
    expect(decideAutoPair({ ...base, ch: '(', inCode: true })).toEqual({ kind: 'none' });
    expect(decideAutoPair({ ...base, ch: '"', inCode: true })).toEqual({ kind: 'none' });
    expect(decideAutoPair({ ...base, ch: ')', charAfter: ')', inCode: true })).toEqual({
      kind: 'none',
    });
  });

  it('普通字符不处理', () => {
    expect(decideAutoPair({ ...base, ch: 'a' })).toEqual({ kind: 'none' });
    expect(decideAutoPair({ ...base, ch: '。' })).toEqual({ kind: 'none' });
  });

  it('刻意排除 Markdown 行内定界符', () => {
    for (const ch of ['`', '*', '_', '~', '^', '=', '|', '<']) {
      expect(decideAutoPair({ ...base, ch })).toEqual({ kind: 'none' });
    }
  });
});

describe('isMatchedPair', () => {
  it('识别成对括号与同形引号', () => {
    expect(isMatchedPair('(', ')')).toBe(true);
    expect(isMatchedPair('[', ']')).toBe(true);
    expect(isMatchedPair('{', '}')).toBe(true);
    expect(isMatchedPair('"', '"')).toBe(true);
    expect(isMatchedPair("'", "'")).toBe(true);
  });

  it('不成对时返回 false', () => {
    expect(isMatchedPair('(', ']')).toBe(false);
    expect(isMatchedPair('a', ')')).toBe(false);
    expect(isMatchedPair('(', '')).toBe(false);
  });
});

// ── 真实 Editor 输入链路 ──────────────────────────────────────

let editor: Editor | null = null;
let mount: HTMLElement | null = null;

function mountEditor(autoPairEnabled = true, content = '<p></p>'): Editor {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  editor = new Editor({
    element: mount,
    extensions: createEditorExtensions({
      slashMenuRef: ref<SlashMenuController | null>(null),
      slashMenuItems: ref<SlashCommandItem[]>([]),
      slashMenuCommand: ref<(item: SlashCommandItem) => void>(() => {}),
      autoPair: () => autoPairEnabled,
    }),
    content,
  });
  return editor;
}

/** 走真实的 handleTextInput 路径（与 AutoPair 的 props 一致，含选区范围）。 */
function typeText(ed: Editor, text: string) {
  const view = ed.view;
  for (const ch of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp('handleTextInput', (fn) =>
      fn(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)),
    );
    if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to));
  }
}

/** 模拟 Backspace：优先交给 handleKeyDown，未被接管则手动删除一个字符。 */
function pressBackspace(ed: Editor): void {
  const view = ed.view;
  const event = new KeyboardEvent('keydown', { key: 'Backspace' });
  const handled = view.someProp('handleKeyDown', (fn) => fn(view, event));
  if (!handled) {
    const { from, empty } = view.state.selection;
    if (empty && from > 1) view.dispatch(view.state.tr.delete(from - 1, from));
  }
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

describe('真实 Editor：自动配对', () => {
  it('输入 ( 自动补 )，光标停在中间', () => {
    const ed = mountEditor();
    typeText(ed, '(');
    expect(ed.state.doc.textContent).toBe('()');
    expect(ed.state.selection.from).toBe(2); // 段落起始 1 + 左括号
  });

  it('输入 [ 自动补 ]', () => {
    const ed = mountEditor();
    typeText(ed, '[');
    expect(ed.state.doc.textContent).toBe('[]');
  });

  it('输入 { 自动补 }', () => {
    const ed = mountEditor();
    typeText(ed, '{');
    expect(ed.state.doc.textContent).toBe('{}');
  });

  it('输入左括号后再输入右括号 → 跳过，不重复', () => {
    const ed = mountEditor();
    typeText(ed, '()');
    expect(ed.state.doc.textContent).toBe('()');
    expect(ed.state.selection.from).toBe(3); // 越过右括号
  });

  it('输入左括号、内容、右括号 → 内容被包住且右括号不重复', () => {
    const ed = mountEditor();
    typeText(ed, '(abc)');
    expect(ed.state.doc.textContent).toBe('(abc)');
  });

  it('行首输入引号自动补一对', () => {
    const ed = mountEditor();
    typeText(ed, '"');
    expect(ed.state.doc.textContent).toBe('""');
  });

  it('单词后输入引号 → 只插一个（收尾引号）', () => {
    const ed = mountEditor();
    typeText(ed, 'a"');
    expect(ed.state.doc.textContent).toBe('a"');
  });

  it('空对中间按 Backspace → 一次删掉左右两半', () => {
    const ed = mountEditor();
    typeText(ed, '(');
    expect(ed.state.doc.textContent).toBe('()');
    pressBackspace(ed);
    expect(ed.state.doc.textContent).toBe('');
  });

  it('非空对中间按 Backspace → 只删左半', () => {
    const ed = mountEditor();
    typeText(ed, '(a');
    expect(ed.state.doc.textContent).toBe('(a)');
    pressBackspace(ed); // 删掉 a
    expect(ed.state.doc.textContent).toBe('()');
    pressBackspace(ed); // 此时是空对，删掉两半
    expect(ed.state.doc.textContent).toBe('');
  });

  it('关闭开关时不配对', () => {
    const ed = mountEditor(false);
    typeText(ed, '(');
    expect(ed.state.doc.textContent).toBe('(');
  });

  it('代码块内不配对', () => {
    const ed = mountEditor(true, '<pre><code>abc</code></pre>');
    // 光标放到代码块内容末尾（codeBlock 起始 0，内容从 1 开始，abc 占 1..4）
    ed.commands.setTextSelection(4);
    typeText(ed, '(');
    expect(ed.state.doc.firstChild!.type.name).toBe('codeBlock');
    expect(ed.state.doc.firstChild!.textContent).toBe('abc(');
  });

  it('选区上输入左括号 → 包裹选区并保持选中原文本', () => {
    const ed = mountEditor();
    typeText(ed, 'hello');
    // 选中 hello（段落起始 1，长度 5）
    ed.commands.setTextSelection({ from: 1, to: 6 });
    typeText(ed, '(');
    expect(ed.state.doc.textContent).toBe('(hello)');
    // 包裹后选区应仍覆盖 hello（from=2, to=7）
    expect(ed.state.selection.from).toBe(2);
    expect(ed.state.selection.to).toBe(7);
  });
});
