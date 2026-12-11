import { describe, expect, it } from 'vitest';
import {
  centeredScrollTop,
  centeredScrollTopForLine,
  shouldAdjustScroll,
} from '../typewriter-scroll';

describe('centeredScrollTop', () => {
  it('光标行已在容器中线时不滚动', () => {
    // 光标中线距容器顶 300px，容器高 600px → 恰好在中线
    expect(centeredScrollTop(300, 600, 0, 2000)).toBe(0);
  });

  it('光标行在中线下方 → 向上滚到中线', () => {
    // 光标中线 400px，中线 300px → 需要向下滚 100px
    expect(centeredScrollTop(400, 600, 0, 2000)).toBe(100);
  });

  it('光标行在中线上方 → 向下滚到中线', () => {
    // 光标中线 200px，scrollTop 已为 500 → 目标 500 + 200 - 300 = 400
    expect(centeredScrollTop(200, 600, 500, 2000)).toBe(400);
  });

  it('文档开头不产生负 scrollTop', () => {
    // 第一行在中线附近，理论上要滚 -100px
    expect(centeredScrollTop(100, 600, 0, 2000)).toBe(0);
    expect(centeredScrollTop(100, 600, 50, 2000)).toBe(0);
  });

  it('文档末尾夹取到最大可滚动距离', () => {
    expect(centeredScrollTop(5000, 600, 0, 1000)).toBe(1000);
  });

  it('内容不足一屏（maxScroll 为 0）时始终不滚动', () => {
    expect(centeredScrollTop(300, 600, 0, 0)).toBe(0);
    expect(centeredScrollTop(500, 600, 0, 0)).toBe(0);
  });

  it('光标坐标尚未测出（NaN）时保持当前滚动位置，不跳到顶部', () => {
    expect(centeredScrollTop(Number.NaN, 600, 120, 800)).toBe(120);
    expect(centeredScrollTop(Number.POSITIVE_INFINITY, 600, 120, 800)).toBe(120);
  });
});

describe('centeredScrollTopForLine', () => {
  const base = { lineHeight: 28, paddingTop: 16, viewportHeight: 560, maxScroll: 5000 };

  it('首行不做负滚动', () => {
    expect(centeredScrollTopForLine({ ...base, line: 1 })).toBe(0);
  });

  it('第 30 行：内容坐标 16 + 29×28 + 14 = 842，减半屏 280 → 562', () => {
    expect(centeredScrollTopForLine({ ...base, line: 30 })).toBe(562);
  });

  it('行号越大滚动越远，且步长等于行高', () => {
    const at30 = centeredScrollTopForLine({ ...base, line: 30 });
    const at31 = centeredScrollTopForLine({ ...base, line: 31 });
    expect(at31 - at30).toBe(28);
  });

  it('结果与当前 scrollTop 无关（行号推算的是内容坐标，不是视口坐标）', () => {
    // 回归：曾把行号算出的内容坐标当成视口坐标喂给 centeredScrollTop，
    // 导致 scrollTop 非 0 时反复滚动、越滚越远。
    const target = centeredScrollTopForLine({ ...base, line: 30 });
    expect(target).toBe(562);
  });

  it('行号非法（0 / 负数）按第 1 行处理', () => {
    expect(centeredScrollTopForLine({ ...base, line: 0 })).toBe(0);
    expect(centeredScrollTopForLine({ ...base, line: -5 })).toBe(0);
  });

  it('末尾夹取到 maxScroll', () => {
    expect(centeredScrollTopForLine({ ...base, line: 900, maxScroll: 300 })).toBe(300);
  });

  it('容器比内容高（maxScroll 为 0）时停在顶部', () => {
    expect(centeredScrollTopForLine({ ...base, line: 5, maxScroll: 0 })).toBe(0);
  });
});

describe('shouldAdjustScroll', () => {
  it('差异不足 1px 时忽略', () => {
    expect(shouldAdjustScroll(100, 100)).toBe(false);
    expect(shouldAdjustScroll(100, 100.6)).toBe(false);
    expect(shouldAdjustScroll(100.4, 100)).toBe(false);
  });

  it('达到阈值时调整', () => {
    expect(shouldAdjustScroll(100, 101)).toBe(true);
    expect(shouldAdjustScroll(100, 99)).toBe(true);
  });

  it('可自定义阈值', () => {
    expect(shouldAdjustScroll(100, 104, 5)).toBe(false);
    expect(shouldAdjustScroll(100, 105, 5)).toBe(true);
  });
});
