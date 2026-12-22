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
    expect(overlay!.style.top).toBe('50px');
    expect(overlay!.style.height).toBe('24px');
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
    expect(overlay!.style.top).toBe('70px');
    expect(overlay!.style.height).toBe('24px');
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
    expect(overlay!.style.top).toBe('50px');
    expect(overlay!.style.height).toBe('44px');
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
    expect(overlay!.style.top).toBe('90px');
    expect(overlay!.style.height).toBe('24px');
  });

  it('两个编辑器各有独立 overlay：旧 tab 不会被最后打开的 tab 抢走高亮', () => {
    stubComputedStyle();

    // tab A：第二行，52 + 20 = 72
    const mountA = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mountA);
    const editorA = editors[editors.length - 1];
    const preA = editorA.view.dom.querySelector('pre')!;
    preA.getBoundingClientRect = () => rect(PRE_TOP, 200);
    stubRangeRects([{ top: 72, bottom: 92 }]);
    editorA.commands.setTextSelection(9);
    refresh(editorA);

    // tab B：第一行，52
    const mountB = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mountB);
    const editorB = editors[editors.length - 1];
    const preB = editorB.view.dom.querySelector('pre')!;
    preB.getBoundingClientRect = () => rect(PRE_TOP, 200);
    stubRangeRects([{ top: 52, bottom: 72 }]);
    editorB.commands.setTextSelection(3);
    refresh(editorB);

    const overlayA = mountA.querySelector<HTMLElement>('.mk-code-line-highlight');
    const overlayB = mountB.querySelector<HTMLElement>('.mk-code-line-highlight');
    expect(overlayA).not.toBeNull();
    expect(overlayB).not.toBeNull();
    expect(overlayA).not.toBe(overlayB);
    expect(overlayA!.style.top).toBe('70px');
    expect(overlayB!.style.top).toBe('50px');
    // overlay 挂在各自的编辑器容器里，不是 body：隐藏 tab 时会被一起隐藏。
    expect(overlayA!.parentElement).toBe(mountA);
    expect(overlayB!.parentElement).toBe(mountB);
    expect(document.body.querySelectorAll('.mk-code-line-highlight')).toHaveLength(2);
    // 关键：overlay 不能内联设置 visibility，否则会覆盖父级 tab-pane 的
    // visibility:hidden，导致隐藏 tab 的高亮条浮在活动 tab 上。
    expect(overlayA!.style.visibility).toBe('');
    expect(overlayB!.style.visibility).toBe('');

    // 关闭 tab B 只销毁它自己的 overlay，A 不受影响。
    editorB.destroy();
    expect(mountB.querySelector('.mk-code-line-highlight')).toBeNull();
    expect(mountA.querySelector('.mk-code-line-highlight')).not.toBeNull();
  });

  it('非活动 tab-pane 内的 overlay 不内联 visibility，随 pane 一起隐藏', () => {
    stubComputedStyle();

    // 模拟真实 DOM：tab-pane > mk-editor(editor 容器)
    const pane = document.createElement('div');
    pane.className = 'tab-pane';
    const mount = document.createElement('div');
    pane.appendChild(mount);
    document.body.appendChild(pane);
    mounts.push(pane);

    const editor = new Editor({
      element: mount,
      extensions: [
        StarterKit.configure({ codeBlock: false }),
        CustomCodeBlock,
        LineFocus.configure({ isEnabled: () => true }),
      ],
      content: '<pre><code>line1\nline2</code></pre>',
    });
    editors.push(editor);
    const pre = editor.view.dom.querySelector('pre')!;
    pre.getBoundingClientRect = () => rect(PRE_TOP, 200);
    stubRangeRects([{ top: 52, bottom: 72 }]);

    editor.commands.setTextSelection(3);
    refresh(editor);

    const overlay = mount.querySelector<HTMLElement>('.mk-code-line-highlight');
    expect(overlay).not.toBeNull();
    // overlay 必须在 pane 内部，且不能内联 visibility——否则会覆盖
    // .tab-pane:not(.is-active) 的 visibility:hidden，浮到活动 tab 上。
    expect(overlay!.closest('.tab-pane')).toBe(pane);
    expect(overlay!.style.visibility).toBe('');
  });

  it('窗口滚动后各 overlay 仍留在自己的编辑器容器内', async () => {
    stubComputedStyle();

    const mountA = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mountA);
    const editorA = editors[editors.length - 1];
    const preA = editorA.view.dom.querySelector('pre')!;
    preA.getBoundingClientRect = () => rect(PRE_TOP, 200);

    const mountB = makeEditor('<pre><code>line1\nline2</code></pre>');
    mounts.push(mountB);
    const editorB = editors[editors.length - 1];
    const preB = editorB.view.dom.querySelector('pre')!;
    preB.getBoundingClientRect = () => rect(PRE_TOP + 60, 200);
    stubRangeRects([{ top: 52, bottom: 72 }]);

    editorA.commands.setTextSelection(3);
    editorB.commands.setTextSelection(3);
    refresh(editorA);
    refresh(editorB);

    window.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    expect(mountA.querySelector('.mk-code-line-highlight')).not.toBeNull();
    expect(mountB.querySelector('.mk-code-line-highlight')).not.toBeNull();
    // 滚动只重算各自的 view，不会把 tab B 的 overlay 挪到 body 或 A 上。
    expect(document.body.querySelectorAll('.mk-code-line-highlight')).toHaveLength(2);
  });
});
