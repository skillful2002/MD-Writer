import { describe, expect, it, vi } from 'vitest';
import { createTypewriterScroller } from '../use-typewriter-scroll';

/**
 * 用可控的 rAF / 时钟驱动调度器：测试里手动「跑一帧」，断言是否真的滚、
 * 滚到哪，以及抑制窗口 / 指针态是否按预期让位。
 */
function createHarness(initial = { current: 0, target: 500 }) {
  let clock = 0;
  const pending: Array<{ handle: number; cb: FrameRequestCallback }> = [];
  let nextHandle = 1;

  const applied: number[] = [];
  let measured = { ...initial };
  let enabled = true;

  const scroller = createTypewriterScroller(
    {
      isEnabled: () => enabled,
      measure: () => measured,
      apply: (top) => {
        applied.push(top);
        // 真实环境滚完再量，current 会变成 target
        measured = { current: top, target: measured.target };
      },
    },
    {
      now: () => clock,
      raf: (cb) => {
        const handle = nextHandle++;
        pending.push({ handle, cb });
        return handle;
      },
      caf: (handle) => {
        const index = pending.findIndex((p) => p.handle === handle);
        if (index !== -1) pending.splice(index, 1);
      },
    },
  );

  // 只跑帧、不推进时钟：时间完全由 advance() 控制，避免帧耗时悄悄吃掉抑制窗口。
  function flushFrames(max = 5) {
    for (let i = 0; i < max && pending.length > 0; i++) {
      pending.shift()!.cb(clock);
    }
  }

  return {
    scroller,
    applied,
    flushFrames,
    advance(ms: number) {
      clock += ms;
    },
    setEnabled(value: boolean) {
      enabled = value;
    },
    setMeasured(value: { current: number; target: number }) {
      measured = { ...value };
    },
    pendingCount: () => pending.length,
  };
}

describe('createTypewriterScroller', () => {
  it('多次请求合并到同一帧，只滚一次', () => {
    const h = createHarness();
    h.scroller.schedule();
    h.scroller.schedule();
    h.scroller.schedule();
    expect(h.pendingCount()).toBe(1);

    h.flushFrames();
    expect(h.applied).toEqual([500]);
  });

  it('开关关闭时不排帧', () => {
    const h = createHarness();
    h.setEnabled(false);
    h.scroller.schedule();
    expect(h.pendingCount()).toBe(0);
    h.flushFrames();
    expect(h.applied).toEqual([]);
  });

  it('差异小于 1px 时不滚（避免亚像素抖动）', () => {
    const h = createHarness({ current: 100, target: 100.4 });
    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([]);
  });

  it('measure 返回 null（布局未就绪）时跳过，不抛错', () => {
    const scroller = createTypewriterScroller(
      { isEnabled: () => true, measure: () => null, apply: vi.fn() },
      { now: () => 0, raf: (cb) => (setTimeout(() => cb(0), 0) as unknown as number), caf: vi.fn() },
    );
    expect(() => scroller.schedule()).not.toThrow();
  });

  it('抑制窗口内不滚，窗口过后恢复', () => {
    const h = createHarness();
    h.scroller.suppress(300);

    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([]);

    h.advance(299);
    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([]);

    h.advance(2);
    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([500]);
  });

  it('抑制会取消已排队的帧', () => {
    const h = createHarness();
    h.scroller.schedule();
    expect(h.pendingCount()).toBe(1);
    h.scroller.suppress(200);
    expect(h.pendingCount()).toBe(0);
  });

  it('抑制窗口取较长的一次，不会被较短的提前解除', () => {
    const h = createHarness();
    h.scroller.suppress(500);
    h.advance(100);
    h.scroller.suppress(200); // 只到 300，不应缩短已有的 500
    h.advance(350);
    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([]);
    h.advance(60);
    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([500]);
  });

  it('拖滚动条：按下期间没有选区事件，松开后也不滚', () => {
    const h = createHarness();
    h.scroller.notifyPointerDown();
    h.scroller.notifyPointerUp();
    h.flushFrames();
    expect(h.applied).toEqual([]);
  });

  it('拖选：按下期间只记录不滚，松开后补一次居中', () => {
    const h = createHarness();
    h.scroller.notifyPointerDown();
    h.scroller.schedule();
    // 按下期间不排帧
    expect(h.pendingCount()).toBe(0);
    h.flushFrames();
    expect(h.applied).toEqual([]);

    h.scroller.notifyPointerUp();
    expect(h.pendingCount()).toBe(1);
    h.flushFrames();
    expect(h.applied).toEqual([500]);
  });

  it('未按下时收到 pointerup 不产生副作用', () => {
    const h = createHarness();
    h.scroller.notifyPointerUp();
    expect(h.pendingCount()).toBe(0);
  });

  it('dispose 取消挂起帧', () => {
    const h = createHarness();
    h.scroller.schedule();
    h.scroller.dispose();
    expect(h.pendingCount()).toBe(0);
  });

  it('滚完再量时 current 已等于 target，不会重复滚动', () => {
    const h = createHarness();
    h.scroller.schedule();
    h.flushFrames();
    h.scroller.schedule();
    h.flushFrames();
    expect(h.applied).toEqual([500]);
  });
});
