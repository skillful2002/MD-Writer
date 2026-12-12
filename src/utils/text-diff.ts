/**
 * 历史版本并排对比（S2 / T14）。
 *
 * 纯函数，不依赖 Vue，便于在 node 环境单测。
 *
 * 为什么不用 AI Dock 里那份 `diffLines`（`src/components/AI/AiDock.vue`）：
 * 它按「行号一一对应」比较，插入一行会让后续所有行都被标成差异，
 * 对「整段增删」的历史版本对比完全失真。这里改用 jsdiff 求最短编辑脚本，
 * 再按 `docs/DATA_SAFETY_DEV_PLAN.md` §11.4 把连续删除块与连续新增块配对成
 * 「修改行」，得到可读的左右对齐结构。
 */
import { diffArrays } from 'diff';

/** 单行的差异类型：相同 / 修改（左右都有内容但不同）/ 仅左 / 仅右。 */
export type DiffLineType = 'same' | 'changed' | 'added' | 'removed';

export interface DiffRow {
  /** 左栏（历史版本）文本；该侧无内容时为 null。 */
  left: string | null;
  /** 右栏（当前文档）文本；该侧无内容时为 null。 */
  right: string | null;
  /** 左栏行号（1 基）；该侧无内容时为 null。 */
  lineNoLeft: number | null;
  /** 右栏行号（1 基）；该侧无内容时为 null。 */
  lineNoRight: number | null;
  type: DiffLineType;
}

export interface DiffStats {
  /** 仅右栏有内容的行数。 */
  added: number;
  /** 仅左栏有内容的行数。 */
  removed: number;
  /** 左右配对成修改的行数。 */
  changed: number;
  /** 完全相同（含被折叠掉的）的行数。 */
  same: number;
}

export interface SideBySideDiff {
  rows: DiffRow[];
  stats: DiffStats;
  /** 是否因文件过大而折叠了相同行。 */
  collapsed: boolean;
  /** 折叠掉的相同行数，用于提示文案；未折叠时为 0。 */
  hiddenSameRows: number;
  /** 第一个差异行在 `rows` 中的下标；无差异时为 -1。 */
  firstChangeIndex: number;
}

export interface BuildDiffOptions {
  /**
   * 是否折叠相同行。缺省按体量自动判定（超过行数或字节阈值就折叠）。
   * 传 `false` 可强制展开全部。
   */
  collapse?: boolean;
  /** 折叠时每个差异块前后保留的上下文行数，默认 3。 */
  context?: number;
}

/** 超过该行数自动折叠相同行。 */
export const MAX_FULL_RENDER_LINES = 5000;
/** 超过该字符量自动折叠相同行（左右文本长度之和）。 */
export const MAX_FULL_RENDER_BYTES = 1024 * 1024;
/** 折叠时每段差异前后保留的上下文行数。 */
export const COLLAPSE_CONTEXT_LINES = 3;

/** 体积是否超过自动折叠阈值，供 UI 决定「仅差异 / 全部内容」的初始档位。 */
export function shouldCollapseBySize(oldText: string, newText: string): boolean {
  const oldLines = toLines(oldText);
  const newLines = toLines(newText);
  const totalLines = Math.max(oldLines.length, newLines.length);
  return totalLines > MAX_FULL_RENDER_LINES || oldText.length + newText.length > MAX_FULL_RENDER_BYTES;
}

/**
 * 文本 → 行数组，供 `diffArrays` 使用。
 *
 * 两件事：
 * 1. 行尾统一成 `\n`——历史快照是磁盘原始字节（可能是 CRLF），当前内容来自编辑器
 *    序列化（LF），不统一会让整篇都被判成差异。
 * 2. 末尾的换行符只是最后一行的终止符，不算多出一行；但再多一个 `\n` 就是真实的空行，
 *    必须保留。按字符切片做归一化会把这两种情况混为一谈，所以这里先切行再丢尾。
 */
function toLines(text: string): string[] {
  if (text === '') return [];
  const unified = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = unified.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * 折叠相同行：只保留差异行及其前后 `context` 行。
 *
 * 不插入「省略占位行」——行号跳号本身已经能让用户感知中间有内容被跳过，
 * 额外占位行只会把差异挤散。
 */
function collapseSameRows(rows: DiffRow[], context: number): DiffRow[] {
  if (rows.length === 0) return rows;
  const keep = new Uint8Array(rows.length);
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index]!.type === 'same') continue;
    const start = Math.max(0, index - context);
    const end = Math.min(rows.length - 1, index + context);
    for (let cursor = start; cursor <= end; cursor += 1) keep[cursor] = 1;
  }
  return rows.filter((_, index) => keep[index] === 1);
}

/**
 * 生成并排对齐的差异行。
 *
 * 配对规则（§11.4）：连续的删除块后紧跟连续的新增块时，按顺序两两配成 `changed`，
 * 多出来的一侧各自留成 `removed` / `added`。其余未变化行原样成对输出。
 */
export function buildSideBySideDiff(
  oldText: string,
  newText: string,
  options: BuildDiffOptions = {},
): SideBySideDiff {
  const oldLines = toLines(oldText);
  const newLines = toLines(newText);
  const chunks = diffArrays(oldLines, newLines);
  const rows: DiffRow[] = [];

  let lineNoLeft = 0;
  let lineNoRight = 0;
  let index = 0;

  while (index < chunks.length) {
    const chunk = chunks[index]!;

    if (!chunk.added && !chunk.removed) {
      for (const line of chunk.value) {
        lineNoLeft += 1;
        lineNoRight += 1;
        rows.push({
          left: line,
          right: line,
          lineNoLeft,
          lineNoRight,
          type: 'same',
        });
      }
      index += 1;
      continue;
    }

    // 收集一段连续的删除块（jsdiff 会把相邻删除合并，但仍按块循环更稳）
    const removedLines: string[] = [];
    while (index < chunks.length && chunks[index]!.removed) {
      removedLines.push(...chunks[index]!.value);
      index += 1;
    }
    // 紧跟其后的连续新增块
    const addedLines: string[] = [];
    while (index < chunks.length && chunks[index]!.added) {
      addedLines.push(...chunks[index]!.value);
      index += 1;
    }

    const pairCount = Math.min(removedLines.length, addedLines.length);
    for (let cursor = 0; cursor < pairCount; cursor += 1) {
      lineNoLeft += 1;
      lineNoRight += 1;
      rows.push({
        left: removedLines[cursor]!,
        right: addedLines[cursor]!,
        lineNoLeft,
        lineNoRight,
        type: 'changed',
      });
    }
    for (let cursor = pairCount; cursor < removedLines.length; cursor += 1) {
      lineNoLeft += 1;
      rows.push({
        left: removedLines[cursor]!,
        right: null,
        lineNoLeft,
        lineNoRight: null,
        type: 'removed',
      });
    }
    for (let cursor = pairCount; cursor < addedLines.length; cursor += 1) {
      lineNoRight += 1;
      rows.push({
        left: null,
        right: addedLines[cursor]!,
        lineNoLeft: null,
        lineNoRight,
        type: 'added',
      });
    }
  }

  const stats: DiffStats = { added: 0, removed: 0, changed: 0, same: 0 };
  for (const row of rows) {
    stats[row.type] += 1;
  }

  const totalLines = Math.max(oldLines.length, newLines.length);
  const totalChars = oldText.length + newText.length;
  const shouldCollapse =
    options.collapse ?? (totalLines > MAX_FULL_RENDER_LINES || totalChars > MAX_FULL_RENDER_BYTES);

  const visibleRows = shouldCollapse
    ? collapseSameRows(rows, options.context ?? COLLAPSE_CONTEXT_LINES)
    : rows;

  const firstChangeIndex = visibleRows.findIndex((row) => row.type !== 'same');

  return {
    rows: visibleRows,
    stats,
    collapsed: shouldCollapse,
    hiddenSameRows: shouldCollapse ? rows.length - visibleRows.length : 0,
    firstChangeIndex,
  };
}

/** 是否存在差异（只看统计，不看 rows）。 */
export function hasDifferences(stats: DiffStats): boolean {
  return stats.added > 0 || stats.removed > 0 || stats.changed > 0;
}
