/**
 * 缩写扩展
 *
 * - Abbr：行内 mark（attrs.title 为全称），渲染为带虚线下划线的 `abbr`，
 *   悬停显示全称；文本本身可正常编辑与选取；
 * - AbbreviationBlock：块容器，对应定义行 `*[标签]: 全称`，渲染为词条式
 *   的定义块（标签 + 全称），全称内容走正常块渲染。
 *
 * Markdown 语法由 markdown/plugins/abbr.ts 插件负责解析与序列化，
 * 本扩展负责编辑器内的渲染，以及**编辑期的实时 mark 化**：
 * 解析链路只在「打开 / 粘贴」时给正文整词包 abbr mark，打字期间不生效，
 * 于是用户看到的引用一直是普通文本，直到重开文档。这里用 appendTransaction
 * 把当前文档里的定义收集起来，给正文中的整词补上/摘掉 abbr mark，
 * 与解析链路共用 `findAbbrSpans` 的边界规则，两边结果一致。
 */
import { Mark, Node, mergeAttributes } from '@tiptap/vue-3';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import type { MarkType, Node as PMNode } from '@tiptap/pm/model';
import { findAbbrSpans } from '../markdown/abbr-match';

export const Abbr = Mark.create({
  name: 'abbr',

  addAttributes() {
    return {
      title: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'abbr' }];
  },

  renderHTML({ mark, HTMLAttributes }) {
    const title = (mark.attrs.title as string) || '';
    return [
      'abbr',
      mergeAttributes(HTMLAttributes, {
        class: 'mk-abbr',
        // 原生 title 留着做兜底（例如导出到浏览器预览），编辑区里由悬停浮层
        // 即时显示同一段全称——浏览器自带提示要等约 1 秒才出现，样式也不可控。
        title,
        'data-abbr-title': title,
        style:
          'text-decoration:underline dotted var(--primary-color,#6366f1);text-decoration-skip-ink:none;color:var(--primary-color,#6366f1);background-color:rgba(99,102,241,0.08);cursor:help;',
      }),
      0,
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('abbrHoverCard'),
        props: {
          handleDOMEvents: {
            mouseover: (_view, event) => {
              const abbr = findAbbrElement(event.target);
              if (!abbr) {
                hideAbbrCard();
                return false;
              }
              const title = abbr.dataset.abbrTitle || '';
              if (!title) return false;
              showAbbrCard(abbr, title);
              return false;
            },
            mouseout: (_view, event) => {
              const abbr = findAbbrElement(event.target);
              if (!abbr) return false;
              // 移到同一个引用内部时不重算
              const next = event.relatedTarget;
              if (next instanceof globalThis.Node && abbr.contains(next)) return false;
              hideAbbrCard();
              return false;
            },
            mousedown: () => {
              hideAbbrCard();
              return false;
            },
            // 单击引用 → 滚动并定位到同 label 的定义块（与脚注引用的交互一致）。
            // 用 click 而不是 mousedown，避免拖选文本时被当成跳转。
            click: (view, event) => {
              const abbr = findAbbrElement(event.target);
              if (!abbr) return false;
              const title = abbr.dataset.abbrTitle || '';
              if (!title) return false;
              const pos = findDefinitionPos(view.state.doc, title, abbr.textContent || '');
              if (pos < 0) return false;
              const tr = view.state.tr.setSelection(
                TextSelection.near(view.state.doc.resolve(pos + 1)),
              );
              tr.scrollIntoView();
              view.dispatch(tr);
              return true;
            },
          },
        },
      }),
    ];
  },
});

/** 事件目标向上找最近的缩写引用元素 */
function findAbbrElement(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof globalThis.Node)) return null;
  const el = target instanceof HTMLElement ? target : target.parentElement;
  return el?.closest<HTMLElement>('abbr.mk-abbr') ?? null;
}

/**
 * 找到某个引用对应的定义块位置。
 * 优先按「标签 = 引用文字」匹配（同一全称可能被多个标签共用），
 * 其次按全称匹配；找不到返回 -1。
 */
function findDefinitionPos(doc: PMNode, title: string, label: string): number {
  let byLabel = -1;
  let byTitle = -1;
  doc.descendants((node, pos) => {
    if (node.type.name !== 'abbreviationBlock') return true;
    const nodeLabel = (node.attrs.label as string) || '';
    const nodeTitle = node.firstChild?.textContent ?? '';
    if (byLabel < 0 && label && nodeLabel === label) byLabel = pos;
    if (byTitle < 0 && nodeTitle === title) byTitle = pos;
    return byLabel < 0 || byTitle < 0;
  });
  return byLabel >= 0 ? byLabel : byTitle;
}

// ── 悬停浮层 ──────────────────────────────────────────────────
//
// 编辑区里用一个轻量浮层代替原生 title：鼠标移上去立刻显示「全称」，
// 点击引用滚动到对应定义块。浮层用 fixed 定位挂在 body 上，
// 避免被编辑区的 overflow 裁掉。

let card: HTMLElement | null = null;
let cardHideTimer: ReturnType<typeof setTimeout> | null = null;

function ensureCard(): HTMLElement {
  if (card && card.isConnected) return card;
  const el = document.createElement('div');
  el.className = 'mk-abbr-card';
  el.setAttribute('role', 'tooltip');
  document.body.appendChild(el);
  card = el;
  return el;
}

function showAbbrCard(anchor: HTMLElement, title: string) {
  if (cardHideTimer) {
    clearTimeout(cardHideTimer);
    cardHideTimer = null;
  }
  const el = ensureCard();
  el.textContent = title;
  el.style.visibility = 'hidden';
  el.style.display = 'block';

  const rect = anchor.getBoundingClientRect();
  const cardRect = el.getBoundingClientRect();
  const gap = 8;
  const margin = 8;
  // 默认在引用上方；空间不够则翻到下方
  let top = rect.top - cardRect.height - gap;
  if (top < margin) top = rect.bottom + gap;
  let left = rect.left + rect.width / 2 - cardRect.width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - cardRect.width - margin));

  el.style.top = `${Math.round(top)}px`;
  el.style.left = `${Math.round(left)}px`;
  el.style.visibility = 'visible';
}

function hideAbbrCard() {
  if (cardHideTimer) clearTimeout(cardHideTimer);
  cardHideTimer = setTimeout(() => {
    if (card) {
      card.style.display = 'none';
      card.textContent = '';
    }
  }, 80);
}

/** 组件销毁时清掉浮层，避免残留到别的窗口 */
export function destroyAbbrCard() {
  if (cardHideTimer) {
    clearTimeout(cardHideTimer);
    cardHideTimer = null;
  }
  card?.remove();
  card = null;
}

/** 不允许挂 abbr mark 的节点：代码、公式、frontmatter 等「字面文本」区域 */
const SKIP_NODES = new Set(['codeBlock', 'frontmatter', 'mathBlock', 'mermaidBlock', 'mathInline']);

/** 收集文档里的缩写定义：abbreviationBlock 的 label → 首个定义的全称 */
export function collectAbbrDefs(doc: PMNode): Map<string, string> {
  const defs = new Map<string, string>();
  doc.descendants((node) => {
    if (node.type.name !== 'abbreviationBlock') return true;
    const label = (node.attrs.label as string) || '';
    if (!label || defs.has(label)) return false;
    // 全称 = 定义块内全部文本（与解析链路的 title 口径一致：取首行/首段文本）
    const title = node.firstChild?.textContent ?? '';
    if (title.trim()) defs.set(label, title);
    return false;
  });
  return defs;
}

function sameDefs(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [label, title] of a) {
    if (b.get(label) !== title) return false;
  }
  return true;
}

/** 从本次事务里取出「新文档」中受影响的位置区间（用于缩小扫描范围） */
function changedRanges(transactions: readonly Transaction[]): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  for (const tr of transactions) {
    if (!tr.docChanged) continue;
    tr.mapping.maps.forEach((map) => {
      map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        ranges.push({ from: newStart, to: newEnd });
      });
    });
  }
  return ranges;
}

/**
 * 给文档正文补 / 摘 abbr mark。
 *
 * 只在「定义集合变了」或「文档真的改了」时才动文档：前者全文重扫，
 * 后者只扫受影响文本块（按事务的 StepMap 收窄），避免每次按键都遍历整篇。
 */
export function applyAbbrMarks(
  transactions: readonly Transaction[],
  oldState: EditorState,
  state: EditorState,
  markType: MarkType,
): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged)) return null;

  const defs = collectAbbrDefs(state.doc);
  if (defs.size === 0) {
    // 没有定义：把历史遗留的 abbr mark 摘干净（删掉定义行后引用不该继续带下划线）
    return stripAllAbbrMarks(state, markType);
  }

  const defsChanged = !sameDefs(collectAbbrDefs(oldState.doc), defs);
  const ranges = defsChanged ? null : changedRanges(transactions);

  const tr = state.tr;
  let changed = false;

  state.doc.descendants((node, pos) => {
    if (node.isBlock && SKIP_NODES.has(node.type.name)) return false;
    // 定义块整体跳过：那里的文字是全称，不该被自己的标签包上引用 mark。
    // 注意必须放在 isTextblock 判断之前——abbreviationBlock 不是 textblock，
    // 先判 textblock 会让它 return true 继续下钻。
    if (node.type.name === 'abbreviationBlock') return false;
    if (!node.isTextblock) return true;

    const blockFrom = pos + 1;
    const blockTo = blockFrom + node.content.size;
    if (ranges && !ranges.some((r) => r.to >= blockFrom && r.from <= blockTo)) return false;

    changed = reconcileBlock(tr, markType, defs, blockFrom, node) || changed;
    return false;
  });

  return changed ? tr.setMeta('addToHistory', false) : null;
}

/**
 * 对齐一个文本块内的 abbr mark。
 *
 * 文本被 atom（公式、脚注引用等）与行内代码切成若干「纯文本段」，
 * 每段独立跑整词匹配——跨过 atom 的伪匹配不会被误标。
 */
function reconcileBlock(
  tr: Transaction,
  markType: MarkType,
  defs: Map<string, string>,
  blockFrom: number,
  block: PMNode,
): boolean {
  let changed = false;

  // 1. 切分纯文本段（绝对位置区间）
  const runs: { from: number; to: number }[] = [];
  let runFrom = -1;
  block.forEach((child, offset) => {
    const isPlainText =
      child.isText && !child.marks.some((m) => m.type.name === 'code');
    if (isPlainText) {
      if (runFrom < 0) runFrom = offset;
      return;
    }
    if (runFrom >= 0) {
      runs.push({ from: blockFrom + runFrom, to: blockFrom + offset });
      runFrom = -1;
    }
  });
  if (runFrom >= 0) runs.push({ from: blockFrom + runFrom, to: blockFrom + block.content.size });

  for (const run of runs) {
    const text = tr.doc.textBetween(run.from, run.to, '');
    const spans = findAbbrSpans(text, defs);

    // 期望区间：绝对位置 + 全称
    const wanted = spans.map((s) => ({
      from: run.from + s.start,
      to: run.from + s.end,
      title: s.title,
    }));

    // 2. 逐文本节点比对，不一致就「先摘后补」这一段
    let cursor = run.from;
    tr.doc.nodesBetween(run.from, run.to, (child, childPos) => {
      if (!child.isText) return true;
      const nodeFrom = Math.max(childPos, run.from);
      const nodeTo = Math.min(childPos + child.nodeSize, run.to);
      if (nodeFrom >= nodeTo) return true;
      cursor = nodeTo;

      const covered = wanted.filter((w) => w.from <= nodeTo && w.to >= nodeFrom);
      const existing = child.marks.find((m) => m.type.name === markType.name);
      const exactlyOne = covered.length === 1 && covered[0].from <= nodeFrom && covered[0].to >= nodeTo;
      if (existing && exactlyOne && existing.attrs.title === covered[0].title) return true;

      if (existing) {
        tr.removeMark(nodeFrom, nodeTo, markType);
        changed = true;
      }
      for (const w of covered) {
        const from = Math.max(w.from, nodeFrom);
        const to = Math.min(w.to, nodeTo);
        if (from < to) {
          tr.addMark(from, to, markType.create({ title: w.title }));
          changed = true;
        }
      }
      return true;
    });
    void cursor;
  }

  return changed;
}

/** 摘掉全文所有 abbr mark（定义全部删除后的清理） */
function stripAllAbbrMarks(state: EditorState, markType: MarkType): Transaction | null {
  let has = false;
  state.doc.descendants((node) => {
    if (has) return false;
    if (node.isText && node.marks.some((m) => m.type.name === markType.name)) has = true;
    return true;
  });
  if (!has) return null;
  const tr = state.tr.removeMark(0, state.doc.content.size, markType);
  return tr.setMeta('addToHistory', false);
}

export const AbbreviationBlock = Node.create({
  name: 'abbreviationBlock',
  group: 'block',
  // 多段全称（`*[X]: 首段` + 4 空格缩进续段）需要 block*，粘贴路径也依赖它。
  // 「Enter 后正文被吞进定义块」的问题由下面的 Enter 快捷键解决（块尾跳出），
  // 不靠收窄 content 表达——那样会把多段定义变成非法结构。
  content: 'block*',
  defining: true,

  addKeyboardShortcuts() {
    return {
      // 定义块内按 Enter：在块后另起一个普通段落，而不是在块内继续分段。
      // （defining 节点的默认行为是留在块内，正文会被当成全称的一部分。）
      Enter: () => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        let depth = -1;
        for (let d = $from.depth; d > 0; d -= 1) {
          if ($from.node(d).type.name === this.name) {
            depth = d;
            break;
          }
        }
        if (depth < 0) return false;

        const block = $from.node(depth);
        const blockPos = $from.before(depth);
        // 只在「块尾」跳出：光标在最后一段的末尾。块内还有后续内容时仍按普通
        // 分段处理，否则没法在多段全称里换行（粘贴进来的多段定义也一样）。
        const atEnd =
          $from.parentOffset >= $from.parent.content.size &&
          $from.index(depth) === block.childCount - 1;
        if (!atEnd) return false;

        const paragraph = state.schema.nodes.paragraph;
        if (!paragraph) return false;
        const insertAt = blockPos + block.nodeSize;
        const tr = state.tr.insert(insertAt, paragraph.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1)));
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },

  addAttributes() {
    return {
      label: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="abbreviation-block"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = (node.attrs.label as string) || '';
    // content hole 必须是所在元素的唯一子节点，故包进独立 body div
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'abbreviation-block',
        class: 'mk-abbreviation-block',
        style:
          'margin:0.5em 0 1em;padding:0.4em 0.75em;border-left-width:3px;border-left-style:solid;border-left-color:var(--primary-color,#6366f1);background-color:var(--callout-bg,rgba(99,102,241,0.05));border-radius:0 4px 4px 0;font-size:0.9em;',
      }),
      [
        'span',
        {
          class: 'mk-abbreviation-label',
          style:
            'color:var(--primary-color,#6366f1);font-weight:600;margin-right:0.5em;white-space:nowrap;',
        },
        `${label}:`,
      ],
      ['div', { class: 'mk-abbreviation-body' }, 0],
    ];
  },
});
