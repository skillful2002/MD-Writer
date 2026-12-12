import { describe, expect, it } from 'vitest';
import {
  lineColumnToSrcOffset,
  srcOffsetToPmPos,
  type SourceMap,
} from '../serializer';

/** 人工构造的映射表：行1 'abc' 对应 PM 1..3，行2 'def' 对应 PM 6..8。 */
function map(overrides: Partial<SourceMap> = {}): SourceMap {
  return {
    markdown: 'abc\ndef\n',
    pmPositions: [1, 2, 3, 6, 7, 8],
    srcOffsets: [0, 1, 2, 4, 5, 6],
    blockLineStarts: [1, 2],
    blockPmStarts: [1, 5],
    ...overrides,
  };
}

describe('lineColumnToSrcOffset', () => {
  it('把 1-based 行列换算成源码偏移', () => {
    const markdown = '第一行\n第二行abc\n';
    // 行 2 列 4 → 「第二行」3 个字符之后，指向 'a'
    expect(lineColumnToSrcOffset(markdown, 2, 4)).toBe(7);
    expect(markdown[7]).toBe('a');
  });

  it('列按字符计，emoji 不会被切成半个代理对', () => {
    const markdown = '😀x\n';
    // 列 2 → 'x'；😀 占 2 个 code unit
    expect(lineColumnToSrcOffset(markdown, 1, 2)).toBe(2);
    expect(markdown[2]).toBe('x');
  });

  it('越界行列收敛到最近的有效位置', () => {
    const markdown = 'ab\ncd';
    expect(lineColumnToSrcOffset(markdown, 99, 1)).toBe(3);
    expect(lineColumnToSrcOffset(markdown, 1, 99)).toBe(2);
    expect(lineColumnToSrcOffset(markdown, 0, 0)).toBe(0);
  });
});

describe('srcOffsetToPmPos', () => {
  it('精确命中映射项时直接返回对应 PM 位置', () => {
    expect(srcOffsetToPmPos(map(), 0)).toBe(1);
    expect(srcOffsetToPmPos(map(), 1)).toBe(2);
    expect(srcOffsetToPmPos(map(), 4)).toBe(6);
  });

  it('落在映射项之间时按偏移差推算', () => {
    // 偏移 3 是行尾换行，最近映射是 2 → PM 3 + 1
    expect(srcOffsetToPmPos(map(), 3)).toBe(4);
    // 偏移 7 超出最后一个映射点 6 → PM 8 + 1
    expect(srcOffsetToPmPos(map(), 7)).toBe(9);
  });

  it('目标早于首个映射点时向前回推且不越过文档起点', () => {
    const early = map({ pmPositions: [1, 2], srcOffsets: [5, 6] });
    expect(srcOffsetToPmPos(early, 3)).toBe(1);
  });

  it('空映射表返回 null，调用方回退行级定位', () => {
    const empty = map({ pmPositions: [], srcOffsets: [] });
    expect(srcOffsetToPmPos(empty, 0)).toBeNull();
  });
});
