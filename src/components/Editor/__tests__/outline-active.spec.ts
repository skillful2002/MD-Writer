import { describe, expect, it } from 'vitest';
import {
  ancestorsToExpand,
  findActiveOutlinePos,
  findOutlinePosForCursor,
} from '../outline-active';

describe('findActiveOutlinePos', () => {
  const headings = [
    { pos: 1, top: 0 },
    { pos: 20, top: 120 },
    { pos: 40, top: 300 },
    { pos: 60, top: 520 },
  ];

  it('无标题时返回 null', () => {
    expect(findActiveOutlinePos([], 100)).toBeNull();
  });

  it('尚未滚动、所有标题都在判定线下方时取第一个', () => {
    expect(findActiveOutlinePos(headings, 0)).toBe(1);
  });

  it('取判定线之上最近的一个标题', () => {
    expect(findActiveOutlinePos(headings, 130)).toBe(20);
    expect(findActiveOutlinePos(headings, 320)).toBe(40);
  });

  it('标题正好落在判定线上时算作已到达', () => {
    expect(findActiveOutlinePos(headings, 300)).toBe(40);
  });

  it('滚到底部、所有标题都在判定线上方时取最后一个', () => {
    expect(findActiveOutlinePos(headings, 9999)).toBe(60);
  });
});

describe('findOutlinePosForCursor', () => {
  const headings = [
    { pos: 1 },
    { pos: 20 },
    { pos: 40 },
    { pos: 60 },
  ];

  it('无标题时返回 null', () => {
    expect(findOutlinePosForCursor([], 50)).toBeNull();
  });

  it('光标在首个标题之前时取第一个', () => {
    expect(findOutlinePosForCursor(headings, 0)).toBe(1);
  });

  it('光标落在标题内部时选中该标题', () => {
    expect(findOutlinePosForCursor(headings, 22)).toBe(20);
    expect(findOutlinePosForCursor(headings, 40)).toBe(40);
  });

  it('光标在两个标题之间时选中前一个（所在章节）', () => {
    expect(findOutlinePosForCursor(headings, 30)).toBe(20);
    expect(findOutlinePosForCursor(headings, 59)).toBe(40);
  });

  it('光标越过最后一个标题时仍选中最后一个', () => {
    expect(findOutlinePosForCursor(headings, 999)).toBe(60);
  });
});

describe('ancestorsToExpand', () => {
  const items = [
    { pos: 1, level: 1 },
    { pos: 20, level: 2 },
    { pos: 40, level: 3 },
    { pos: 60, level: 2 },
    { pos: 80, level: 1 },
  ];

  it('activePos 为 null 时返回空', () => {
    expect(ancestorsToExpand(items, new Set([1, 20]), null)).toEqual([]);
  });

  it('展开激活项所有处于折叠态的祖先', () => {
    expect(ancestorsToExpand(items, new Set([1, 20]), 40)).toEqual([1, 20]);
  });

  it('只展开折叠的祖先，已展开的不重复返回', () => {
    expect(ancestorsToExpand(items, new Set([20]), 40)).toEqual([20]);
  });

  it('激活项本身折叠不影响祖先判定', () => {
    expect(ancestorsToExpand(items, new Set([40]), 40)).toEqual([]);
  });

  it('激活项无祖先时返回空', () => {
    expect(ancestorsToExpand(items, new Set([1]), 1)).toEqual([]);
    expect(ancestorsToExpand(items, new Set([1]), 80)).toEqual([]);
  });

  it('激活项不在列表中时返回空', () => {
    expect(ancestorsToExpand(items, new Set([1]), 999)).toEqual([]);
  });
});
