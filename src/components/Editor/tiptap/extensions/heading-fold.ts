/**
 * 标题折叠扩展
 *
 * 在标题左侧 gutter 里渲染一个折叠按钮：点击即折叠该标题「管辖区间」内的全部块，
 * 只保留标题本身；再次点击展开。折叠状态按「层级 + 文本 + 同名序号」的稳定 key
 * 保存，因此增删其它段落不会让折叠错位。
 *
 * 实现要点：
 *   - 折叠集合存于插件 state（Set<string>），通过 meta 事务更新；
 *   - 隐藏用 Decoration.node + CSS `display:none`，不改文档结构，序列化不受影响；
 *   - 折叠按钮用 Decoration.widget 放在标题内首字符前（绝对定位到 gutter），
 *     不进入文档、不参与序列化；
 *   - 若折叠时选区正落在将被隐藏的区间里，把选区收到标题末尾，避免光标悬空；
 *   - 文档变化后按新标题集合修剪陈旧 key，避免无限增长。
 *
 * 几何计算全部委托给 fold-model.ts 的纯函数，本文件只负责 ProseMirror 接线。
 */
import { Extension } from '@tiptap/vue-3';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
  collectHeadingSections,
  computeAllFoldKeys,
  computeHeadingKeys,
  computeHiddenRanges,
  isHeadingVisible,
  pruneFoldedKeys,
  resolveFoldedPositions,
} from './fold-model';

export const headingFoldKey = new PluginKey<HeadingFoldState>('headingFold');

export interface HeadingFoldState {
  foldedKeys: Set<string>;
}

type FoldMeta = { type: 'toggle'; key: string } | { type: 'set'; keys: string[] };

function setFoldMeta(tr: EditorState['tr'], meta: FoldMeta) {
  return tr.setMeta(headingFoldKey, meta);
}

/** 计算折叠后应隐藏的块位置集合（用于判断选区是否落入隐藏区）。 */
function hiddenBlockPositions(doc: PMNode, foldedKeys: ReadonlySet<string>): Set<number> {
  const foldedPositions = resolveFoldedPositions(doc, foldedKeys);
  const ranges = computeHiddenRanges(doc, foldedPositions);
  const hidden = new Set<number>();
  if (ranges.length === 0) return hidden;
  doc.forEach((node, offset) => {
    const end = offset + node.nodeSize;
    for (const range of ranges) {
      if (offset >= range.from && end <= range.to) {
        hidden.add(offset);
        break;
      }
    }
  });
  return hidden;
}

/**
 * 切换某个标题的折叠状态。折叠时若选区落在将被隐藏的区间里，把选区收到标题末尾。
 * 返回新的事务；无变化时返回 null。
 */
export function toggleHeadingFold(
  state: EditorState,
  key: string,
): import('@tiptap/pm/state').Transaction | null {
  const current = headingFoldKey.getState(state);
  const foldedKeys = new Set(current?.foldedKeys ?? []);
  const folding = !foldedKeys.has(key);

  if (folding) foldedKeys.add(key);
  else foldedKeys.delete(key);

  const tr = setFoldMeta(state.tr, { type: 'set', keys: [...foldedKeys] });

  if (folding) {
    // 找到该 key 对应的标题位置。
    const keys = computeHeadingKeys(state.doc);
    let headingPos = -1;
    for (const [pos, headingKey] of keys) {
      if (headingKey === key) {
        headingPos = pos;
        break;
      }
    }
    if (headingPos >= 0) {
      const hidden = hiddenBlockPositions(state.doc, foldedKeys);
      const { from } = state.selection;
      for (const pos of hidden) {
        const node = state.doc.nodeAt(pos);
        if (!node) continue;
        if (from >= pos && from <= pos + node.nodeSize) {
          const headingNode = state.doc.nodeAt(headingPos);
          const headingEnd = headingPos + (headingNode ? headingNode.nodeSize : 1) - 1;
          tr.setSelection(TextSelection.near(tr.doc.resolve(headingEnd)));
          break;
        }
      }
    }
  }

  return tr.docChanged || tr.selectionSet || tr.getMeta(headingFoldKey) ? tr : null;
}

/** 收起全部：折叠所有「有内容」的标题。 */
export function collapseAllHeadings(
  state: EditorState,
): import('@tiptap/pm/state').Transaction | null {
  const keys = computeAllFoldKeys(state.doc);
  return setAllFolded(state, keys);
}

/** 展开全部：清空折叠集合。 */
export function expandAllHeadings(
  state: EditorState,
): import('@tiptap/pm/state').Transaction | null {
  return setAllFolded(state, []);
}

/** 展开指定标题（按 key）：用于大纲点击时先把目标标题（及其必要祖先）展开。 */
export function expandHeadingByKey(
  state: EditorState,
  key: string,
): import('@tiptap/pm/state').Transaction | null {
  const current = headingFoldKey.getState(state);
  if (!current || !current.foldedKeys.has(key)) return null;
  const next = new Set(current.foldedKeys);
  next.delete(key);
  return setFoldMeta(state.tr, { type: 'set', keys: [...next] });
}

/**
 * 按「标题位置」展开：让大纲点击的标题重新可见。
 *
 * 大纲点击时目标标题可能被两种情况隐藏：
 *   1. 目标标题自身被折叠 —— 展开它；
 *   2. 某个祖先标题被折叠、覆盖了目标标题的位置 —— 展开该祖先。
 * 只需让目标「可见」，不强制展开它的子孙，避免一点就把整棵树铺开。
 *
 * 实现：按当前折叠集合算出隐藏区间，凡是覆盖到 pos 的折叠标题全部展开。
 */
export function expandHeadingForPos(
  state: EditorState,
  pos: number,
): import('@tiptap/pm/state').Transaction | null {
  const current = headingFoldKey.getState(state);
  if (!current || current.foldedKeys.size === 0) return null;

  const sections = collectHeadingSections(state.doc);
  const keys = computeHeadingKeys(state.doc);
  const foldedPositions = resolveFoldedPositions(state.doc, current.foldedKeys);

  const next = new Set(current.foldedKeys);
  let changed = false;

  for (const section of sections) {
    if (!foldedPositions.has(section.pos)) continue;
    const from = section.pos + section.size;
    const to = section.contentEnd;
    // 目标位于该折叠标题的隐藏区间内，或目标就是这个标题本身 → 展开它。
    if ((pos >= from && pos < to) || pos === section.pos) {
      const key = keys.get(section.pos);
      if (key && next.has(key)) {
        next.delete(key);
        changed = true;
      }
    }
  }

  if (!changed) return null;
  return setFoldMeta(state.tr, { type: 'set', keys: [...next] });
}

/**
 * 把折叠集合整体替换为给定 keys；若折叠后选区落入隐藏区，把选区收回标题末尾。
 * 折叠全部时通常会隐藏大量内容，统一做一次选区修正。
 */
function setAllFolded(
  state: EditorState,
  keys: string[],
): import('@tiptap/pm/state').Transaction | null {
  const tr = setFoldMeta(state.tr, { type: 'set', keys });

  if (keys.length > 0) {
    const hidden = hiddenBlockPositions(state.doc, new Set(keys));
    const { from } = state.selection;
    const inHidden = [...hidden].some((pos) => {
      const node = state.doc.nodeAt(pos);
      return node ? from >= pos && from <= pos + node.nodeSize : false;
    });
    if (inHidden) {
      // 光标落在被隐藏的内容里：收到文档里第一个「可见块」内。
      const firstVisible = firstVisibleBlockPos(state.doc, hidden);
      if (firstVisible !== null) {
        tr.setSelection(TextSelection.near(tr.doc.resolve(firstVisible)));
      }
    }
  }

  return tr;
}

/** 找文档中第一个未被隐藏的顶层块的内容起点；找不到返回 null。 */
function firstVisibleBlockPos(doc: PMNode, hidden: ReadonlySet<number>): number | null {
  let result: number | null = null;
  doc.forEach((_node, offset) => {
    if (result !== null) return;
    if (!hidden.has(offset)) {
      result = offset + 1;
    }
  });
  return result;
}

/**
 * 构造 gutter 折叠按钮。
 *
 * 图标方向由 CSS 旋转控制（统一用 ▾ 字形，折叠时 rotate(-90deg) 变成 ▶），
 * 配合颜色与背景胶囊让「已折叠 / 已展开」一眼可辨：
 *   - 展开：▾ 暗色，低调；
 *   - 折叠：▶ 主色 + 浅色胶囊背景，明显提示「这里有被收起的内容」。
 */
function buildToggle(level: number, folded: boolean, key: string): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mk-fold-toggle';
  button.dataset.foldKey = key;
  button.dataset.foldLevel = String(level);
  button.dataset.folded = folded ? 'true' : 'false';
  button.setAttribute('contenteditable', 'false');
  button.setAttribute('aria-label', folded ? '展开标题' : '折叠标题');
  button.setAttribute('aria-expanded', folded ? 'false' : 'true');
  button.setAttribute('title', folded ? '展开' : '折叠');

  const caret = document.createElement('span');
  caret.className = 'mk-fold-caret';
  // 统一用向下三角；折叠态靠 CSS transform: rotate(-90deg) 转成向右三角。
  caret.textContent = '▾';

  const label = document.createElement('span');
  label.className = 'mk-fold-level';
  label.textContent = `H${level}`;

  button.append(caret, label);
  return button;
}

function buildDecorations(state: EditorState): DecorationSet {
  const foldState = headingFoldKey.getState(state);
  const foldedKeys = foldState?.foldedKeys ?? new Set<string>();
  if (foldedKeys.size === 0) {
    // 仍需渲染按钮（未折叠），但无需隐藏任何块。
    return buildToggleDecorations(state.doc, foldedKeys, []);
  }

  const foldedPositions = resolveFoldedPositions(state.doc, foldedKeys);
  const ranges = computeHiddenRanges(state.doc, foldedPositions);
  return buildToggleDecorations(state.doc, foldedKeys, ranges);
}

function buildToggleDecorations(
  doc: PMNode,
  foldedKeys: ReadonlySet<string>,
  ranges: ReturnType<typeof computeHiddenRanges>,
): DecorationSet {
  const decorations: Decoration[] = [];
  const keys = computeHeadingKeys(doc);

  // 隐藏被折叠区间内的块（跳过标题自身）。
  if (ranges.length > 0) {
    doc.forEach((node, offset) => {
      const end = offset + node.nodeSize;
      for (const range of ranges) {
        if (offset >= range.from && end <= range.to) {
          decorations.push(Decoration.node(offset, end, { class: 'mk-fold-hidden' }));
          break;
        }
      }
    });
  }

  // 每个可见标题渲染折叠按钮；被外层折叠覆盖的标题按钮随内容一起隐藏。
  for (const section of collectHeadingSections(doc)) {
    if (!isHeadingVisible(section.pos, ranges)) continue;
    const key = keys.get(section.pos);
    if (!key) continue;
    const folded = foldedKeys.has(key);
    // mk-fold-heading：让 CSS 用折叠按钮替换默认的 H 徽标；折叠时再加 collapsed。
    const classes = ['mk-fold-heading'];
    if (folded) classes.push('mk-fold-collapsed');
    decorations.push(
      Decoration.node(section.pos, section.pos + section.size, {
        class: classes.join(' '),
      }),
    );
    decorations.push(
      Decoration.widget(section.pos + 1, () => buildToggle(section.level, folded, key), {
        side: -1,
        // key 必须包含折叠态：否则折叠前后 widget key 不变，ProseMirror 会复用
        // 旧 DOM，按钮的 data-folded / 图标不会更新。
        key: `fold-${key}-${folded ? 'c' : 'e'}`,
      }),
    );
  }

  return DecorationSet.create(doc, decorations);
}

export interface HeadingFoldOptions {
  /** 初始折叠 key（打开文档时从持久化存储读取）。 */
  getInitialKeys: () => string[];
  /** 折叠集合变化时回调（用于持久化）。 */
  onChange?: (keys: string[]) => void;
  /** 是否启用（缺省启用）。 */
  isEnabled?: () => boolean;
}

export const HeadingFold = Extension.create<HeadingFoldOptions>({
  name: 'headingFold',

  addOptions() {
    return {
      getInitialKeys: () => [],
      onChange: undefined,
      isEnabled: () => true,
    };
  },

  addProseMirrorPlugins() {
    const isEnabled = this.options.isEnabled ?? (() => true);
    const initialKeys = this.options.getInitialKeys?.() ?? [];
    const onChange = this.options.onChange;

    return [
      new Plugin<HeadingFoldState>({
        key: headingFoldKey,

        state: {
          init: () => ({ foldedKeys: new Set(initialKeys) }),
          apply(tr, value) {
            const meta = tr.getMeta(headingFoldKey) as FoldMeta | undefined;
            let foldedKeys = value.foldedKeys;

            if (meta?.type === 'set') {
              foldedKeys = new Set(meta.keys);
            } else if (meta?.type === 'toggle') {
              foldedKeys = new Set(value.foldedKeys);
              if (foldedKeys.has(meta.key)) foldedKeys.delete(meta.key);
              else foldedKeys.add(meta.key);
            }

            if (tr.docChanged) {
              foldedKeys = pruneFoldedKeys(tr.doc, foldedKeys);
            }

            return { foldedKeys };
          },
        },

        view() {
          let lastSerialized = JSON.stringify([...initialKeys].sort());
          return {
            update(nextView, prevState) {
              if (!isEnabled()) return;
              const next = headingFoldKey.getState(nextView.state);
              const prev = headingFoldKey.getState(prevState);
              if (!next || !prev || next.foldedKeys === prev.foldedKeys) return;
              const serialized = JSON.stringify([...next.foldedKeys].sort());
              if (serialized === lastSerialized) return;
              lastSerialized = serialized;
              onChange?.([...next.foldedKeys]);
            },
          };
        },

        props: {
          decorations(state) {
            if (!isEnabled()) return DecorationSet.empty;
            return buildDecorations(state);
          },

          handleDOMEvents: {
            mousedown(view, event) {
              if (!isEnabled()) return false;
              const target = event.target as HTMLElement | null;
              const toggle = target?.closest?.('.mk-fold-toggle') as HTMLElement | null;
              if (!toggle) return false;
              event.preventDefault();
              const key = toggle.dataset.foldKey;
              if (!key) return false;
              const tr = toggleHeadingFold(view.state, key);
              if (tr) view.dispatch(tr);
              return true;
            },
          },
        },
      }),
    ];
  },
});
