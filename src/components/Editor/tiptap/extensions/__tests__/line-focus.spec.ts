// @vitest-environment happy-dom
/**
 * 代码块当前行高亮回归。
 *
 * 长行软换行后，一个逻辑行会占多个视觉行：高亮需覆盖该逻辑行的所有视觉行，
 * 且不能多出一行（coordsAtPos(lineEnd) 会落到下一行，正是「多一行」的根因）。
 * 这里用 DOM Range 的行盒矩形驱动测量，并验证 overlay 的最终 top/height。
 */
import { Editor } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CustomCodeBlock } from '../code-block';
import { LineFocus } from '../line-focus';

const LINE_HEIGHT = 20;
const PADDING_TOP = 12;
const PRE_TOP = 40;

function stubComputedStyle() {
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    lineHeight: `${LINE_HEIGHT}px`,
    paddingTop: `${PADDING_TOP}px`,
    overflowY: 'visible',
  } as CSSStyleDeclaration);
}

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 300,
    width: 300,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function makeEditor(content: string): HTMLElement {
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const editor = new Editor({
    element: mount,
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      CustomCodeBlock,
      LineFocus.configure({ isEnabled: () => true }),
    ],
    content,
  });
  editors.push(editor);
  return mount;
}

const editors: Editor[] = [];
const mounts: HTMLElement[] = [];

function stubRangeRects(rows: Array<{ top: number; bottom: number }>) {
  vi.spyOn(document, 'createRange').mockReturnValue({
    setStart: () => {},
    setEnd: () => {},
    getClientRects: () => rows.map((r) => rect(r.top, r.bottom - r.top)),
  } as unknown as Range);
}

function refresh(editor: Editor) {
  editor.view.dispatch(editor.state.tr.setMeta('test-refresh', true));
}

describe('LineFocus 代码块 overlay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    editors.splice(0).forEach((editor) => editor.destroy());
    mounts.splice(0).forEach((mount) => mount.remove());
    document.querySelectorAll('.mk-code-line-highlight').forEach((el) => el.remove());
  });

  it('第一行未换行时只覆盖一行，不多出一行', () => {
    stubComputedStyle();
    const mount = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mount);
    const editor = editors[editors.length - 1];
    const pre = editor.view.dom.querySelector('pre')!;
    pre.getBoundingClientRect = () => rect(PRE_TOP, 200);
    // 第一行 line1 只有一个视觉行盒 52..72。
    stubRangeRects([{ top: 52, bottom: 72 }]);

    editor.commands.setTextSelection(3);
    refresh(editor);

    const overlay = document.body.querySelector<HTMLElement>('.mk-code-line-highlight');
    expect(overlay).not.toBeNull();
    expect(overlay!.style.top).toBe('52px');
    expect(overlay!.style.height).toBe('20px');
  });

  it('第二行未换行时只覆盖一行，不会因前置换行多出一行', () => {
    stubComputedStyle();
    const mount = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mount);
    const editor = editors[editors.length - 1];
    const pre = editor.view.dom.querySelector('pre')!;
    pre.getBoundingClientRect = () => rect(PRE_TOP, 200);
    stubRangeRects([{ top: 72, bottom: 92 }]);

    editor.commands.setTextSelection(9);
    refresh(editor);

    const overlay = document.body.querySelector<HTMLElement>('.mk-code-line-highlight');
    expect(overlay).not.toBeNull();
    expect(overlay!.style.top).toBe('72px');
    expect(overlay!.style.height).toBe('20px');
  });

  it('逻辑行自身软换行时覆盖全部视觉行', () => {
    stubComputedStyle();
    const mount = makeEditor('<pre><code>long line\nnext</code></pre>');
    mounts.push(mount);
    const editor = editors[editors.length - 1];
    const pre = editor.view.dom.querySelector('pre')!;
    pre.getBoundingClientRect = () => rect(PRE_TOP, 200);
    // 当前逻辑行两个视觉行盒：52..72 与 72..92。
    stubRangeRects([
      { top: 52, bottom: 72 },
      { top: 72, bottom: 92 },
    ]);

    editor.commands.setTextSelection(4);
    refresh(editor);

    const overlay = document.body.querySelector<HTMLElement>('.mk-code-line-highlight');
    expect(overlay).not.toBeNull();
    expect(overlay!.style.top).toBe('52px');
    expect(overlay!.style.height).toBe('40px');
  });

  it('前置逻辑行软换行时，定位以当前行的真实矩形为准', () => {
    stubComputedStyle();
    const mount = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mount);
    const editor = editors[editors.length - 1];
    const pre = editor.view.dom.querySelector('pre')!;
    pre.getBoundingClientRect = () => rect(PRE_TOP, 200);
    // 第一个逻辑行占了两个视觉行，第二行从 92 开始。
    stubRangeRects([{ top: 92, bottom: 112 }]);

    editor.commands.setTextSelection(7);
    refresh(editor);

    const overlay = document.body.querySelector<HTMLElement>('.mk-code-line-highlight');
    expect(overlay).not.toBeNull();
    expect(overlay!.style.top).toBe('92px');
    expect(overlay!.style.height).toBe('20px');
  });
});
