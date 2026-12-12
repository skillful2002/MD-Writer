import { describe, expect, it } from 'vitest';
import {
  buildSideBySideDiff,
  hasDifferences,
  MAX_FULL_RENDER_BYTES,
  MAX_FULL_RENDER_LINES,
  shouldCollapseBySize,
  type DiffRow,
} from '../text-diff';

/** 左栏文本序列（空侧记为 null）。 */
function leftTexts(rows: DiffRow[]): Array<string | null> {
  return rows.map((row) => row.left);
}

/** 右栏文本序列（空侧记为 null）。 */
function rightTexts(rows: DiffRow[]): Array<string | null> {
  return rows.map((row) => row.right);
}

describe('buildSideBySideDiff', () => {
  it('marks identical documents as unchanged', () => {
    const text = '# 标题\n\n正文\n';
    const result = buildSideBySideDiff(text, text);

    expect(result.stats).toEqual({ added: 0, removed: 0, changed: 0, same: 3 });
    expect(hasDifferences(result.stats)).toBe(false);
    expect(result.firstChangeIndex).toBe(-1);
    expect(result.rows.every((row) => row.type === 'same')).toBe(true);
  });

  it('does not mark later lines as changed when a line is inserted', () => {
    // 这正是 AI Dock 旧「按行号一一对应」算法会失效的场景：
    // 插入一行后，后续所有行都会错位成差异。
    const result = buildSideBySideDiff('a\nc\nd\n', 'a\nb\nc\nd\n');

    expect(result.stats).toEqual({ added: 1, removed: 0, changed: 0, same: 3 });
    expect(result.rows.map((row) => row.type)).toEqual([
      'same',
      'added',
      'same',
      'same',
    ]);
    expect(leftTexts(result.rows)).toEqual(['a', null, 'c', 'd']);
    expect(rightTexts(result.rows)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('marks a deleted line on the left side only', () => {
    const result = buildSideBySideDiff('a\nb\nc\n', 'a\nc\n');

    expect(result.stats).toEqual({ added: 0, removed: 1, changed: 0, same: 2 });
    const removed = result.rows.find((row) => row.type === 'removed');
    expect(removed).toMatchObject({ left: 'b', right: null, lineNoLeft: 2, lineNoRight: null });
  });

  it('pairs a single replacement as one changed row', () => {
    const result = buildSideBySideDiff('a\nb\nc\n', 'a\nx\nc\n');

    expect(result.stats).toEqual({ added: 0, removed: 0, changed: 1, same: 2 });
    expect(result.rows[1]).toMatchObject({
      left: 'b',
      right: 'x',
      lineNoLeft: 2,
      lineNoRight: 2,
      type: 'changed',
    });
  });

  it('pairs equal counts inside a block and leaves the surplus as removed', () => {
    // 删 3 行、增 2 行 → 前两对成 changed，第三行只剩左侧。
    const result = buildSideBySideDiff('a\nx\ny\nz\nb\n', 'a\np\nq\nb\n');

    expect(result.stats).toEqual({ added: 0, removed: 1, changed: 2, same: 2 });
    expect(result.rows.map((row) => row.type)).toEqual([
      'same',
      'changed',
      'changed',
      'removed',
      'same',
    ]);
    expect(leftTexts(result.rows)).toEqual(['a', 'x', 'y', 'z', 'b']);
    expect(rightTexts(result.rows)).toEqual(['a', 'p', 'q', null, 'b']);
  });

  it('leaves the surplus as added when the new side is longer', () => {
    const result = buildSideBySideDiff('a\nx\nb\n', 'a\np\nq\nr\nb\n');

    expect(result.stats).toEqual({ added: 2, removed: 0, changed: 1, same: 2 });
    expect(leftTexts(result.rows)).toEqual(['a', 'x', null, null, 'b']);
    expect(rightTexts(result.rows)).toEqual(['a', 'p', 'q', 'r', 'b']);
  });

  it('handles empty text on either side', () => {
    const empty = buildSideBySideDiff('', '');
    expect(empty.rows).toEqual([]);
    expect(hasDifferences(empty.stats)).toBe(false);

    const fromEmpty = buildSideBySideDiff('', 'a\nb\n');
    expect(fromEmpty.stats).toEqual({ added: 2, removed: 0, changed: 0, same: 0 });
    expect(leftTexts(fromEmpty.rows)).toEqual([null, null]);

    const toEmpty = buildSideBySideDiff('a\nb\n', '');
    expect(toEmpty.stats).toEqual({ added: 0, removed: 2, changed: 0, same: 0 });
    expect(rightTexts(toEmpty.rows)).toEqual([null, null]);
  });

  it('ignores trailing newline and CRLF differences', () => {
    expect(hasDifferences(buildSideBySideDiff('a\nb', 'a\nb\n').stats)).toBe(false);
    expect(hasDifferences(buildSideBySideDiff('a\r\nb\r\n', 'a\nb\n').stats)).toBe(false);
  });

  it('keeps a real trailing blank line as a difference', () => {
    const result = buildSideBySideDiff('a\nb\n', 'a\nb\n\n');
    expect(result.stats.added).toBe(1);
  });

  it('keeps line numbers continuous on both sides', () => {
    const result = buildSideBySideDiff('l1\nl2\nl3\nl4\n', 'l1\nnew\nl3\nl4\nl5\n');

    const leftNumbers = result.rows
      .map((row) => row.lineNoLeft)
      .filter((value): value is number => value !== null);
    const rightNumbers = result.rows
      .map((row) => row.lineNoRight)
      .filter((value): value is number => value !== null);

    expect(leftNumbers).toEqual([1, 2, 3, 4]);
    expect(rightNumbers).toEqual([1, 2, 3, 4, 5]);
  });

  it('reports the index of the first difference', () => {
    const result = buildSideBySideDiff('a\nb\nc\n', 'a\nb\nz\n');
    expect(result.firstChangeIndex).toBe(2);
    expect(result.rows[2]!.type).toBe('changed');
  });

  it('collapses unchanged rows for oversized documents', () => {
    const lines = Array.from({ length: MAX_FULL_RENDER_LINES + 1000 }, (_, i) => `line ${i}`);
    const changedLines = [...lines];
    changedLines[3000] = 'changed line';

    const result = buildSideBySideDiff(lines.join('\n'), changedLines.join('\n'));

    expect(result.collapsed).toBe(true);
    // 1 行差异 + 前后各 3 行上下文
    expect(result.rows).toHaveLength(7);
    expect(result.rows[3]!.type).toBe('changed');
    expect(result.hiddenSameRows).toBe(lines.length - 7);
    // 统计仍然按完整文档计算
    expect(result.stats.changed).toBe(1);
    expect(result.stats.same).toBe(lines.length - 1);
  });

  it('honours a custom context size and an explicit expand request', () => {
    const lines = Array.from({ length: MAX_FULL_RENDER_LINES + 1000 }, (_, i) => `line ${i}`);
    const changedLines = [...lines];
    changedLines[3000] = 'changed line';

    const tight = buildSideBySideDiff(lines.join('\n'), changedLines.join('\n'), { context: 1 });
    expect(tight.rows).toHaveLength(3);

    const expanded = buildSideBySideDiff(lines.join('\n'), changedLines.join('\n'), {
      collapse: false,
    });
    expect(expanded.collapsed).toBe(false);
    expect(expanded.rows).toHaveLength(lines.length);
    expect(expanded.hiddenSameRows).toBe(0);
  });

  it('keeps all change blocks when collapsing multiple hunks', () => {
    const lines = Array.from({ length: MAX_FULL_RENDER_LINES + 500 }, (_, i) => `line ${i}`);
    const changedLines = [...lines];
    changedLines[10] = 'first';
    changedLines[4000] = 'second';

    const result = buildSideBySideDiff(lines.join('\n'), changedLines.join('\n'));

    expect(result.collapsed).toBe(true);
    const changeRows = result.rows.filter((row) => row.type === 'changed');
    expect(changeRows).toHaveLength(2);
    expect(changeRows.map((row) => row.right)).toEqual(['first', 'second']);
  });
});

describe('shouldCollapseBySize', () => {
  it('stays false for small documents', () => {
    expect(shouldCollapseBySize('a\nb\n', 'a\nx\n')).toBe(false);
  });

  it('turns true past the line threshold', () => {
    const lines = Array.from({ length: MAX_FULL_RENDER_LINES + 1 }, (_, i) => `line ${i}`);
    expect(shouldCollapseBySize(lines.join('\n'), lines.join('\n'))).toBe(true);
  });

  it('turns true past the byte threshold even with few lines', () => {
    const big = 'x'.repeat(MAX_FULL_RENDER_BYTES + 1);
    expect(shouldCollapseBySize(big, '')).toBe(true);
  });
});
