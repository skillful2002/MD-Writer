// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { Editor } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import {
  SELECTION_ANCHOR_CLASS,
  SelectionBackground,
  buildSelectionDecorations,
} from '../selection-background';

/**
 * 选中背景扩展单元测试：用最小 schema 验证 decoration 范围精确覆盖选区相交的
 * 文本块（含 codeBlock、frontmatter）。这些 inline decoration 只是「测量锚点」，
 * 插件据此量出选中行盒；仅整行选中的行盒才会铺满编辑区（见 .mk-selection-row）。
 *
 * 文档坐标（doc: frontmatter | heading | p1 | codeBlock | p2）：
 *   frontmatter content 1..12   heading content 14..19
 *   p1 content 21..41          codeBlock content 43..66
 *   p2 content 68..87           doc.nodeSize = 90
 */

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*' },
    codeBlock: { group: 'block', content: 'text*' },
    frontmatter: { group: 'block', content: 'text*' },
    text: { group: 'text' },
  },
});

function buildDoc() {
  return schema.node('doc', null, [
    schema.node('frontmatter', null, schema.text('title: demo')),
    schema.node('heading', null, schema.text('Title')),
    schema.node('paragraph', null, schema.text('first paragraph line')),
    schema.node('codeBlock', null, schema.text('const a = 1;\nconst b = 2;')),
    schema.node('paragraph', null, schema.text('last paragraph line')),
  ]);
}

// 筛选出 inline 类型的 decoration（Decoration#inline 为 true）
function inlineDecorations(
  set: ReturnType<typeof buildSelectionDecorations>,
  from: number,
  to: number,
) {
  return set.find(from, to).filter((d) => (d as unknown as { inline: boolean }).inline);
}

describe('selection background decorations', () => {
  it('covers full text of each selected block (paragraph, codeBlock, frontmatter)', () => {
    const doc = buildDoc();
    // 选中 heading 之后到 last paragraph 之前的整块区域
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 14, 87),
    });
    const set = buildSelectionDecorations(doc, state.selection);

    const found = inlineDecorations(set, 0, doc.nodeSize);
    expect(found.length).toBe(4); // heading + p1 + codeBlock + p2（不含 frontmatter）
    for (const d of found) {
      expect((d as unknown as { type: { attrs: { class: string } } }).type.attrs.class).toBe(
        SELECTION_ANCHOR_CLASS,
      );
    }
    const ranges = found.map((d) => `${d.from}-${d.to}`);
    expect(ranges).toEqual(['14-19', '21-41', '43-68', '70-87']);
  });

  it('keeps a partial intra-paragraph selection precise (no full-line flag)', () => {
    const doc = buildDoc();
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 23, 25),
    });
    const set = buildSelectionDecorations(doc, state.selection);

    const found = inlineDecorations(set, 21, 41);
    expect(found.length).toBe(1);
    const [d] = found;
    // decoration 精确覆盖选区本身（不延伸到段落末尾），也不标记整行铺满。
    expect(d.from).toBe(23);
    expect(d.to).toBe(25);
    expect(
      (d as unknown as { type: { attrs: Record<string, string> } }).type.attrs[
        'data-mk-whole-line'
      ],
    ).toBeUndefined();
  });

  it('returns empty set for collapsed selection', () => {
    const doc = buildDoc();
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 10),
    });
    const set = buildSelectionDecorations(doc, state.selection);
    expect(set.find(0, doc.nodeSize).length).toBe(0);
  });

  it('flags a selection that reaches a block end (including the newline)', () => {
    const doc = buildDoc();
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 23, 41),
    });
    const set = buildSelectionDecorations(doc, state.selection);
    const found = inlineDecorations(set, 21, 41);
    expect(found.length).toBe(1);
    expect(
      (found[0] as unknown as { type: { attrs: Record<string, string> } }).type.attrs[
        'data-mk-whole-line'
      ],
    ).toBe('true');
  });

  it('spans multiple blocks when selection crosses them', () => {
    const doc = buildDoc();
    // 从 p1 中间选到 codeBlock 中间
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 23, 52),
    });
    const set = buildSelectionDecorations(doc, state.selection);

    const found = inlineDecorations(set, 0, doc.nodeSize);
    expect(found.length).toBe(2); // p1 整块 + codeBlock 相交部分
    const ranges = found.map((d) => `${d.from}-${d.to}`);
    expect(ranges).toEqual(['23-41', '43-52']);
  });
});

describe('selection background overlay / 多标签', () => {
  const editors: Editor[] = [];
  const panes: HTMLElement[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    editors.splice(0).forEach((editor) => editor.destroy());
    panes.splice(0).forEach((pane) => pane.remove());
  });

  function makeEditor(content: string): { pane: HTMLElement; editor: Editor } {
    // 模拟真实结构：tab-pane > mk-editor > ProseMirror dom
    // 非活动 pane 由 CSS 加 visibility:hidden，overlay 必须继承它。
    const pane = document.createElement('div');
    pane.className = 'tab-pane';
    const mount = document.createElement('div');
    mount.className = 'mk-editor';
    pane.appendChild(mount);
    document.body.appendChild(pane);
    panes.push(pane);

    const editor = new Editor({
      element: mount,
      extensions: [StarterKit, SelectionBackground],
      content,
    });
    editors.push(editor);
    return { pane, editor };
  }

  function selectRange(editor: Editor, from: number, to: number) {
    editor.commands.setTextSelection({ from, to });
    // 插件的 overlay 在 requestAnimationFrame 中重绘。
    return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  it('overlay 留在自己的 tab-pane 内，不写内联 visibility，不浮到别的标签上', async () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      overflowY: 'visible',
      paddingRight: '24px',
    } as CSSStyleDeclaration);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 40,
      bottom: 240,
      left: 0,
      right: 300,
      width: 300,
      height: 200,
    } as DOMRect);

    const a = makeEditor('<p>first tab</p>');
    const b = makeEditor('<p>second tab</p>');

    await selectRange(a.editor, 1, 6);
    const overlayA = a.pane.querySelector<HTMLElement>('.mk-selection-overlay');
    expect(overlayA).not.toBeNull();
    expect(overlayA!.closest('.tab-pane')).toBe(a.pane);
    expect(overlayA!.style.visibility).toBe('');
    expect(a.pane.querySelectorAll('.mk-selection-row').length).toBeGreaterThan(0);

    // 切到 B 并选中内容：B 的 overlay 归属 B，A 的 overlay 仍留在 A 的 pane。
    await selectRange(b.editor, 1, 7);
    const overlayB = b.pane.querySelector<HTMLElement>('.mk-selection-overlay');
    expect(overlayB).not.toBeNull();
    expect(overlayB).not.toBe(overlayA);
    expect(overlayB!.closest('.tab-pane')).toBe(b.pane);
    expect(overlayB!.style.visibility).toBe('');
    expect(overlayA!.parentElement).toBe(a.pane.querySelector('.mk-editor'));
    expect(a.pane.contains(overlayB)).toBe(false);

    // 销毁 B 只移除 B 的 overlay，A 不受影响。
    b.editor.destroy();
    expect(b.pane.querySelector('.mk-selection-overlay')).toBeNull();
    expect(a.pane.querySelector('.mk-selection-overlay')).not.toBeNull();
  });
});
