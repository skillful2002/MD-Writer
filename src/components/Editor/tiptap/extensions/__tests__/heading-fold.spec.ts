// @vitest-environment happy-dom
/**
 * 标题折叠回归。
 *
 * 两层：
 *   1. fold-model 纯函数：章节切分、稳定 key、隐藏区间合并、可见性、修剪。
 *   2. 真实 Editor：装 HeadingFold 扩展，点击 gutter 按钮折叠/展开，断言
 *      被折叠块是否带 mk-fold-hidden、按钮 widget 是否出现、以及持久化回调。
 */
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { createEditorExtensions } from '../../editor-extensions';
import type { SlashMenuController } from '../../editor-extensions';
import type { SlashCommandItem } from '../slash-commands';
import {
  collectHeadingSections,
  computeAllFoldKeys,
  computeHeadingKeys,
  computeHiddenRanges,
  isHeadingVisible,
  pruneFoldedKeys,
  resolveFoldedPositions,
} from '../fold-model';
import {
  collapseAllHeadings,
  expandAllHeadings,
  expandHeadingForPos,
  headingFoldKey,
} from '../heading-fold';
import { createMarkdownCompatSchema } from '../../markdown/compat-schema';

const schema = createMarkdownCompatSchema();

function h(level: number, text: string) {
  return schema.nodes.heading.create({ level }, [schema.text(text)]);
}
function p(text: string) {
  return schema.nodes.paragraph.create(null, [schema.text(text)]);
}
function docOf(...blocks: ReturnType<typeof p>[]) {
  return schema.nodes.doc.create(null, blocks);
}

describe('fold-model：章节切分', () => {
  it('按层级切分：H1 管到下一个 H1，H2 管到下一个 H1/H2', () => {
    // H1 a / p1 / H2 b / p2 / H2 c / p3 / H1 d / p4
    const doc = docOf(h(1, 'a'), p('p1'), h(2, 'b'), p('p2'), h(2, 'c'), p('p3'), h(1, 'd'), p('p4'));
    const sections = collectHeadingSections(doc);
    expect(sections.map((s) => `${s.level}:${s.text}`)).toEqual(['1:a', '2:b', '2:c', '1:d']);
    // H1 a 的内容到 H1 d 之前
    const a = sections[0];
    const d = sections[3];
    expect(a.contentEnd).toBe(d.pos);
    // H2 b 的内容到 H2 c 之前
    expect(sections[1].contentEnd).toBe(sections[2].pos);
  });

  it('相邻同级标题之间无内容时区间为空（contentEnd === 下一标题起点）', () => {
    // 两个同级 H1 相邻：前者没有管辖内容。
    const doc = docOf(h(1, 'a'), h(1, 'b'), p('x'));
    const sections = collectHeadingSections(doc);
    expect(sections[0].contentEnd).toBe(sections[1].pos);
    // 低层级标题属于高层级的内容：H1 a 的区间覆盖到文档末尾。
    const nested = docOf(h(1, 'a'), h(2, 'b'), p('x'));
    const nestedSections = collectHeadingSections(nested);
    expect(nestedSections[0].contentEnd).toBe(nested.content.size);
  });
});

describe('fold-model：稳定 key', () => {
  it('同名同层级按出现顺序编号', () => {
    const doc = docOf(h(2, 'Title'), h(2, 'Title'), h(2, 'Title'));
    const keys = [...computeHeadingKeys(doc).values()];
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
    expect(keys[0].endsWith('␟0')).toBe(true);
    expect(keys[2].endsWith('␟2')).toBe(true);
  });

  it('编辑其它段落不影响标题 key（位置漂移仍稳定）', () => {
    const before = docOf(h(1, 'A'), p('x'));
    const after = docOf(p('新增段落'), h(1, 'A'), p('x'));
    const beforeKey = [...computeHeadingKeys(before).values()][0];
    const afterKey = [...computeHeadingKeys(after).values()][0];
    expect(afterKey).toBe(beforeKey);
  });
});

describe('fold-model：隐藏区间', () => {
  it('折叠 H1 隐藏其下全部块，但保留标题', () => {
    const doc = docOf(h(1, 'a'), p('p1'), h(2, 'b'), p('p2'));
    const foldedPos = new Set([0]);
    const ranges = computeHiddenRanges(doc, foldedPos);
    expect(ranges).toHaveLength(1);
    expect(ranges[0].from).toBe(doc.firstChild!.nodeSize); // 标题之后
    expect(ranges[0].to).toBe(doc.content.size);
  });

  it('嵌套折叠合并为一个连续区间', () => {
    // H1 a / p1 / H2 b / p2 —— 只有两个标题
    const doc = docOf(h(1, 'a'), p('p1'), h(2, 'b'), p('p2'));
    const sections = collectHeadingSections(doc);
    // 同时折叠 H1(a) 与 H2(b)
    const folded = new Set([sections[0].pos, sections[1].pos]);
    const ranges = computeHiddenRanges(doc, folded);
    expect(ranges).toHaveLength(1);
    expect(ranges[0].to).toBe(doc.content.size);
  });

  it('被外层折叠覆盖的标题不可见', () => {
    const doc = docOf(h(1, 'a'), p('p1'), h(2, 'b'), p('p2'));
    const sections = collectHeadingSections(doc);
    const folded = new Set([sections[0].pos]);
    const ranges = computeHiddenRanges(doc, folded);
    expect(isHeadingVisible(sections[0].pos, ranges)).toBe(true);
    expect(isHeadingVisible(sections[1].pos, ranges)).toBe(false);
  });

  it('无折叠时无隐藏区间', () => {
    const doc = docOf(h(1, 'a'), p('p1'));
    expect(computeHiddenRanges(doc, new Set())).toEqual([]);
  });
});

describe('fold-model：解析与修剪', () => {
  it('resolveFoldedPositions 忽略文档中不存在的 key', () => {
    const doc = docOf(h(1, 'a'), p('x'));
    const key = [...computeHeadingKeys(doc).values()][0];
    const positions = resolveFoldedPositions(doc, new Set([key, '1␟不存在␟0']));
    expect([...positions]).toEqual([0]);
  });

  it('pruneFoldedKeys 删除已不存在的 key', () => {
    const doc = docOf(h(1, 'a'), p('x'));
    const key = [...computeHeadingKeys(doc).values()][0];
    const pruned = pruneFoldedKeys(doc, new Set([key, 'stale-key']));
    expect([...pruned]).toEqual([key]);
  });
});

// ── 真实 Editor ───────────────────────────────────────────────

let editor: Editor | null = null;
let mount: HTMLElement | null = null;

function mountEditor(onChange?: (keys: string[]) => void, initialKeys: string[] = []): Editor {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  editor = new Editor({
    element: mount,
    extensions: createEditorExtensions({
      slashMenuRef: ref<SlashMenuController | null>(null),
      slashMenuItems: ref<SlashCommandItem[]>([]),
      slashMenuCommand: ref<(item: SlashCommandItem) => void>(() => {}),
      initialFoldedKeys: () => initialKeys,
      onFoldedKeysChange: onChange,
    }),
    content: '<h1>A</h1><p>p1</p><h2>B</h2><p>p2</p>',
  });
  return editor;
}

function foldState(ed: Editor) {
  return headingFoldKey.getState(ed.state)!;
}

function clickToggle(ed: Editor, key: string) {
  const toggle = ed.view.dom.querySelector(
    `.mk-fold-toggle[data-fold-key="${CSS.escape(key)}"]`,
  ) as HTMLElement | null;
  if (!toggle) throw new Error(`toggle not found: ${key}`);
  toggle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  if (mount) mount.remove();
  mount = null;
});

describe('真实 Editor：标题折叠', () => {
  it('初始无折叠，标题 gutter 渲染折叠按钮', () => {
    const ed = mountEditor();
    expect(foldState(ed).foldedKeys.size).toBe(0);
    expect(ed.view.dom.querySelectorAll('.mk-fold-toggle').length).toBe(2);
  });

  it('点击 H1 折叠按钮 → 隐藏 H1 以下块，按钮转为折叠态', () => {
    const ed = mountEditor();
    const keys = [...computeHeadingKeys(ed.state.doc).values()];
    clickToggle(ed, keys[0]);

    expect(foldState(ed).foldedKeys.has(keys[0])).toBe(true);
    // 被隐藏的块带 mk-fold-hidden 类
    const hidden = ed.view.dom.querySelectorAll('.mk-fold-hidden');
    expect(hidden.length).toBeGreaterThan(0);
    // 外层折叠覆盖了 H2，H2 的按钮不应再出现
    const toggles = ed.view.dom.querySelectorAll('.mk-fold-toggle');
    expect(toggles.length).toBe(1);
  });

  it('折叠态与展开态通过 data-folded / aria-expanded 明确区分', () => {
    const ed = mountEditor();
    const keys = [...computeHeadingKeys(ed.state.doc).values()];

    // 展开态
    const expandedToggle = ed.view.dom.querySelector(
      `.mk-fold-toggle[data-fold-key="${CSS.escape(keys[0])}"]`,
    ) as HTMLElement;
    expect(expandedToggle.dataset.folded).toBe('false');
    expect(expandedToggle.getAttribute('aria-expanded')).toBe('true');

    // 折叠后同一标题按钮转为折叠态
    clickToggle(ed, keys[0]);
    const foldedToggle = ed.view.dom.querySelector(
      `.mk-fold-toggle[data-fold-key="${CSS.escape(keys[0])}"]`,
    ) as HTMLElement;
    expect(foldedToggle.dataset.folded).toBe('true');
    expect(foldedToggle.getAttribute('aria-expanded')).toBe('false');
    // 图标始终用同一 ▾ 字形，靠 CSS 旋转表达方向（折叠态旋转 -90° 成 ▶）
    expect(foldedToggle.querySelector('.mk-fold-caret')?.textContent).toBe('▾');
  });

  it('再次点击展开，恢复全部块', () => {
    const ed = mountEditor();
    const keys = [...computeHeadingKeys(ed.state.doc).values()];
    clickToggle(ed, keys[0]);
    clickToggle(ed, keys[0]);
    expect(foldState(ed).foldedKeys.size).toBe(0);
    expect(ed.view.dom.querySelectorAll('.mk-fold-hidden').length).toBe(0);
  });

  it('折叠状态变化触发 onChange 持久化回调', async () => {
    const onChange = vi.fn();
    const ed = mountEditor(onChange);
    const keys = [...computeHeadingKeys(ed.state.doc).values()];
    clickToggle(ed, keys[0]);
    // view.update 在 dispatch 后同步触发
    expect(onChange).toHaveBeenCalledWith([keys[0]]);
  });

  it('初始折叠 key 生效（从持久化恢复）', () => {
    const probe = new Editor({
      element: document.createElement('div'),
      extensions: createEditorExtensions({
        slashMenuRef: ref<SlashMenuController | null>(null),
        slashMenuItems: ref<SlashCommandItem[]>([]),
        slashMenuCommand: ref<(item: SlashCommandItem) => void>(() => {}),
      }),
      content: '<h1>A</h1><p>p1</p>',
    });
    const key = [...computeHeadingKeys(probe.state.doc).values()][0];
    probe.destroy();

    const ed = mountEditor(undefined, [key]);
    expect(foldState(ed).foldedKeys.has(key)).toBe(true);
    // H1 A 之下有 p1、H2 B、p2 三个块被隐藏。
    expect(ed.view.dom.querySelectorAll('.mk-fold-hidden').length).toBe(3);
  });

  it('折叠时若光标落在被隐藏区，选区收回到标题', () => {
    const ed = mountEditor();
    // 光标放在 p2（最后一个段落内）
    const lastParaPos = ed.state.doc.content.size - 2;
    ed.commands.setTextSelection(lastParaPos);
    const keys = [...computeHeadingKeys(ed.state.doc).values()];
    clickToggle(ed, keys[0]);
    // 选区应落在 H1 标题内，而不是被隐藏的块里
    expect(ed.state.selection.from).toBeLessThanOrEqual(
      ed.state.doc.firstChild!.nodeSize,
    );
  });
});

describe('fold-model：computeAllFoldKeys', () => {
  it('只包含有内容的标题', () => {
    // H1 a 有内容；H2 b 无内容（后面直接是 H1 c）；H1 c 有内容
    const doc = docOf(h(1, 'a'), p('p1'), h(2, 'b'), h(1, 'c'), p('p2'));
    const keys = computeAllFoldKeys(doc);
    const all = computeHeadingKeys(doc);
    const sections = collectHeadingSections(doc);
    // H2 b 的 contentEnd === 下一标题起点 → 无内容，不计入
    const bPos = sections.find((s) => s.text === 'b')!.pos;
    expect(keys).not.toContain(all.get(bPos));
    expect(keys.length).toBe(2);
  });
});

describe('真实 Editor：收起 / 展开全部', () => {
  it('collapseAllHeadings 折叠所有有内容的标题', () => {
    const ed = mountEditor();
    const tr = collapseAllHeadings(ed.state);
    expect(tr).not.toBeNull();
    ed.view.dispatch(tr!);
    const folded = foldState(ed).foldedKeys;
    // 两个标题都有内容（H1 A 管辖到 H2，H2 B 管辖到 p2）
    expect(folded.size).toBe(2);
    expect(ed.view.dom.querySelectorAll('.mk-fold-hidden').length).toBeGreaterThan(0);
  });

  it('expandAllHeadings 清空折叠集合', () => {
    const ed = mountEditor();
    ed.view.dispatch(collapseAllHeadings(ed.state)!);
    expect(foldState(ed).foldedKeys.size).toBe(2);
    ed.view.dispatch(expandAllHeadings(ed.state)!);
    expect(foldState(ed).foldedKeys.size).toBe(0);
    expect(ed.view.dom.querySelectorAll('.mk-fold-hidden').length).toBe(0);
  });

  it('收起全部后选区不落在隐藏块内', () => {
    const ed = mountEditor();
    // 光标放在 p2 内
    ed.commands.setTextSelection(ed.state.doc.content.size - 2);
    ed.view.dispatch(collapseAllHeadings(ed.state)!);
    // 折叠后 H1 A 的区间覆盖全部，光标应收回到文档靠前位置（标题 A 内）
    expect(ed.state.selection.from).toBeLessThanOrEqual(ed.state.doc.firstChild!.nodeSize);
  });

  it('折叠后通过命令 id editor.foldAll / editor.unfoldAll 可操作', async () => {
    const ed = mountEditor();
    const { executeEditorCommand } = await import('../../editor-commands');
    expect(executeEditorCommand(ed, 'editor.foldAll')).toBe(true);
    expect(foldState(ed).foldedKeys.size).toBe(2);
    expect(executeEditorCommand(ed, 'editor.unfoldAll')).toBe(true);
    expect(foldState(ed).foldedKeys.size).toBe(0);
  });
});

describe('真实 Editor：大纲点击展开定位', () => {
  it('目标标题被祖先折叠覆盖时，expandHeadingForPos 展开祖先', () => {
    const ed = mountEditor();
    const sections = collectHeadingSections(ed.state.doc);
    const keys = computeHeadingKeys(ed.state.doc);
    // 折叠 H1 A（覆盖 H2 B 与 p2）
    const aKey = keys.get(sections[0].pos)!;
    clickToggle(ed, aKey);
    expect(foldState(ed).foldedKeys.has(aKey)).toBe(true);

    // 大纲点击 H2 B 的位置 → 应展开覆盖它的 H1 A
    const bPos = sections[1].pos;
    const tr = expandHeadingForPos(ed.state, bPos);
    expect(tr).not.toBeNull();
    ed.view.dispatch(tr!);
    expect(foldState(ed).foldedKeys.has(aKey)).toBe(false);
    // H2 B 现在可见
    expect(ed.view.dom.querySelectorAll('.mk-fold-hidden').length).toBe(0);
  });

  it('目标标题自身折叠时，expandHeadingForPos 展开自身', () => {
    const ed = mountEditor();
    const sections = collectHeadingSections(ed.state.doc);
    const keys = computeHeadingKeys(ed.state.doc);
    const aKey = keys.get(sections[0].pos)!;
    clickToggle(ed, aKey);
    // 点击标题 A 自身位置
    const tr = expandHeadingForPos(ed.state, sections[0].pos);
    expect(tr).not.toBeNull();
    ed.view.dispatch(tr!);
    expect(foldState(ed).foldedKeys.has(aKey)).toBe(false);
  });

  it('目标未被折叠时返回 null（不做无谓事务）', () => {
    const ed = mountEditor();
    const sections = collectHeadingSections(ed.state.doc);
    expect(expandHeadingForPos(ed.state, sections[1].pos)).toBeNull();
  });
});
