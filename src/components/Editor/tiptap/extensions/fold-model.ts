/**
 * 标题折叠核心模型（纯函数）
 *
 * Markdown 标题天然形成「章节」：一个 H1 管辖它之后、下一个同级或更高级标题之前的
 * 全部内容；H2 管辖它之后、下一个 H1/H2 之前的内容，依此类推。折叠某个标题即隐藏
 * 它「管辖区间」内的所有块，只保留标题本身。
 *
 * 本文件只做几何计算，不接触 ProseMirror / DOM，便于单测穷举层级组合。
 * 真正的隐藏由 heading-fold.ts 用 Decoration 完成。
 */
import type { Node as PMNode } from '@tiptap/pm/model';

const HEADING_RE = /^heading$/;
/**
 * 稳定 key 的分隔符。用可打印字符而非控制字符：key 会写进 `data-fold-key` 属性，
 * 而 HTML dataset 会把控制字符（如 \u0001）静默丢弃，导致点击时匹配不到标题。
 * `␟`（␟，SYMBOL FOR UNIT SEPARATOR）可打印且正文几乎不会出现，安全用作分隔。
 */
const KEY_SEP = '␟';

export interface FoldSection {
  /** 标题块在文档中的绝对位置 */
  pos: number;
  /** 标题层级 1..6 */
  level: number;
  /** 标题纯文本（用于稳定 key） */
  text: string;
  /** 该标题自身节点大小 */
  size: number;
  /** 管辖内容结束位置（绝对，独占）：标题之后到下一个同级/更高级标题之前 */
  contentEnd: number;
}

/** 是否为标题块。 */
export function isHeadingNode(node: PMNode): boolean {
  return HEADING_RE.test(node.type.name);
}

function headingLevel(node: PMNode): number {
  const level = Number(node.attrs.level);
  return Number.isFinite(level) && level >= 1 && level <= 6 ? level : 1;
}

/**
 * 把文档顶层块切成「标题章节」列表。
 * 非标题块、被包在容器里的标题都不参与（只按顶层标题折叠）。
 */
export function collectHeadingSections(doc: PMNode): FoldSection[] {
  const blocks: { node: PMNode; pos: number; size: number }[] = [];
  doc.forEach((node, offset) => {
    blocks.push({ node, pos: offset, size: node.nodeSize });
  });

  const sections: FoldSection[] = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!isHeadingNode(block.node)) continue;

    const level = headingLevel(block.node);
    // 向下找第一个「同级或更高级」的标题，其起点即本标题管辖内容的终点。
    let contentEnd = doc.content.size;
    for (let j = i + 1; j < blocks.length; j += 1) {
      const next = blocks[j];
      if (isHeadingNode(next.node) && headingLevel(next.node) <= level) {
        contentEnd = next.pos;
        break;
      }
    }

    sections.push({
      pos: block.pos,
      level,
      text: block.node.textContent,
      size: block.size,
      contentEnd,
    });
  }

  return sections;
}

/**
 * 为每个标题生成稳定 key：`层级\u0001文本\u0001同名序号`。
 *
 * 不用绝对位置作 key —— 编辑会让位置漂移，折叠状态就会错位。用「层级 + 文本 +
 * 同名第几个」既能在普通编辑（增删其它段落）后保持稳定，也能容纳同名标题
 * （同名同层级按出现顺序编号）。
 */
export function computeHeadingKeys(doc: PMNode): Map<number, string> {
  const sections = collectHeadingSections(doc);
  const seen = new Map<string, number>();
  const keys = new Map<number, string>();

  for (const section of sections) {
    const base = `${section.level}${KEY_SEP}${section.text}`;
    const index = seen.get(base) ?? 0;
    seen.set(base, index + 1);
    keys.set(section.pos, `${base}${KEY_SEP}${index}`);
  }

  return keys;
}

/**
 * 给定折叠集合（稳定 key），返回当前文档中仍有效的折叠标题位置列表。
 * 折叠集合里已不存在于文档的 key 会被忽略（不报错）。
 */
export function resolveFoldedPositions(
  doc: PMNode,
  foldedKeys: ReadonlySet<string>,
): Set<number> {
  const keys = computeHeadingKeys(doc);
  const positions = new Set<number>();
  for (const [pos, key] of keys) {
    if (foldedKeys.has(key)) positions.add(pos);
  }
  return positions;
}

export interface HiddenRange {
  from: number;
  to: number;
}

/**
 * 计算需要隐藏的块范围。
 *
 * 关键点：**嵌套折叠要合并**。若 H1 与它下面的 H2 都被折叠，H1 的区间已覆盖 H2，
 * 合并后只产生一个连续范围；且 H2 的标题本身也在 H1 隐藏区内，此时不能再为 H2
 * 单独渲染折叠按钮（按钮应随标题一起隐藏）。
 *
 * 返回的范围按起点升序、互不重叠，供 Decoration 直接套用。
 */
export function computeHiddenRanges(
  doc: PMNode,
  foldedPositions: ReadonlySet<number>,
): HiddenRange[] {
  if (foldedPositions.size === 0) return [];

  const sections = collectHeadingSections(doc);
  const raw: HiddenRange[] = [];
  for (const section of sections) {
    if (!foldedPositions.has(section.pos)) continue;
    const from = section.pos + section.size;
    if (section.contentEnd > from) {
      raw.push({ from, to: section.contentEnd });
    }
  }

  raw.sort((a, b) => a.from - b.from);
  const merged: HiddenRange[] = [];
  for (const range of raw) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      last.to = Math.max(last.to, range.to);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * 判断某个折叠标题是否可见（未被更外层折叠覆盖）。
 * 外层折叠区间覆盖了本标题的位置 → 本标题不可见，其折叠按钮也应隐藏。
 */
export function isHeadingVisible(
  headingPos: number,
  hiddenRanges: readonly HiddenRange[],
): boolean {
  for (const range of hiddenRanges) {
    if (headingPos >= range.from && headingPos < range.to) return false;
    if (range.from > headingPos) break;
  }
  return true;
}

/**
 * 文档变化后修剪折叠集合：只保留新文档中仍存在的 key，避免陈旧 key 无限增长。
 */
export function pruneFoldedKeys(doc: PMNode, foldedKeys: ReadonlySet<string>): Set<string> {
  const existing = new Set(computeHeadingKeys(doc).values());
  const next = new Set<string>();
  for (const key of foldedKeys) {
    if (existing.has(key)) next.add(key);
  }
  return next;
}

/**
 * 收集「所有可折叠标题」的 key —— 即管辖内容非空的标题。
 *
 * 「收起全部」不应折叠那些没有内容的标题（如文末孤立标题），否则会渲染出
 * 一个点了没反应的折叠按钮，徒增噪音。这里只返回 contentEnd 大于标题结束位置的标题。
 */
export function computeAllFoldKeys(doc: PMNode): string[] {
  const keys = computeHeadingKeys(doc);
  const result: string[] = [];
  for (const section of collectHeadingSections(doc)) {
    if (section.contentEnd <= section.pos + section.size) continue;
    const key = keys.get(section.pos);
    if (key) result.push(key);
  }
  return result;
}
