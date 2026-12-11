import { onBeforeUnmount, watch } from 'vue';
import { shouldAdjustScroll } from './typewriter-scroll';

/**
 * 打字机滚动的调度器（与框架无关，便于单测）。
 *
 * 两个编辑模式（TipTap 编辑区、源码 textarea）的差异只有「怎么量、怎么滚」，
 * 何时滚、何时让位完全一致，因此统一收在这里：
 *  - 每次请求合并到同一帧（rAF），避免一次输入触发多次滚动；
 *  - 程序化跳转（大纲、跳行、查找）期间用时间窗抑制，不抢跳转落点；
 *  - 鼠标按下期间（拖选、拖滚动条）不介入，松开且选区确实变化后补一次。
 */
export interface TypewriterScrollTarget {
  /** 开关是否开启（运行时读取设置）。 */
  isEnabled: () => boolean;
  /**
   * 量出当前滚动位置与居中目标；返回 null 表示此刻无法测量
   * （布局未就绪、光标坐标无效等），本次跳过。
   */
  measure: () => { current: number; target: number } | null;
  /** 实际写入滚动位置。由调用方负责同步行号栏 / 高亮层等副作用。 */
  apply: (top: number) => void;
}

export interface TypewriterScrollDeps {
  now?: () => number;
  raf?: (cb: FrameRequestCallback) => number;
  caf?: (handle: number) => void;
}

export interface TypewriterScroller {
  /** 请求下一帧检查是否需要居中。 */
  schedule: () => void;
  /** 取消尚未执行的居中。 */
  cancel: () => void;
  /** 在 durationMs 内抑制居中（供平滑滚动 / 程序化跳转使用）。 */
  suppress: (durationMs?: number) => void;
  /** 指针按下：期间不居中，只记录选区是否变化。 */
  notifyPointerDown: () => void;
  /** 指针松开：仅在按下期间选区确实变化时补一次居中。 */
  notifyPointerUp: () => void;
  /** 释放资源（取消挂起帧）。 */
  dispose: () => void;
}

export function createTypewriterScroller(
  target: TypewriterScrollTarget,
  deps: TypewriterScrollDeps = {},
): TypewriterScroller {
  const now = deps.now ?? (() => Date.now());
  const raf =
    deps.raf ??
    ((cb: FrameRequestCallback) =>
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(cb)
        : (setTimeout(() => cb(now()), 16) as unknown as number));
  const caf =
    deps.caf ??
    ((handle: number) => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
      else clearTimeout(handle);
    });

  let frame = 0;
  let suppressedUntil = 0;
  let pointerDown = false;
  let selectionChangedWhilePointerDown = false;

  function cancel() {
    if (frame) {
      caf(frame);
      frame = 0;
    }
  }

  function suppress(durationMs = 300) {
    suppressedUntil = Math.max(suppressedUntil, now() + durationMs);
    cancel();
  }

  function run() {
    frame = 0;
    if (!target.isEnabled()) return;
    if (now() < suppressedUntil) return;
    const measured = target.measure();
    if (!measured) return;
    if (!shouldAdjustScroll(measured.current, measured.target)) return;
    target.apply(measured.target);
  }

  function schedule() {
    if (!target.isEnabled()) return;
    if (pointerDown) {
      selectionChangedWhilePointerDown = true;
      return;
    }
    if (frame) return;
    frame = raf(run);
  }

  function notifyPointerDown() {
    pointerDown = true;
    selectionChangedWhilePointerDown = false;
  }

  function notifyPointerUp() {
    if (!pointerDown) return;
    pointerDown = false;
    if (selectionChangedWhilePointerDown) {
      selectionChangedWhilePointerDown = false;
      schedule();
    }
  }

  return {
    schedule,
    cancel,
    suppress,
    notifyPointerDown,
    notifyPointerUp,
    dispose: cancel,
  };
}

/**
 * Vue 侧的薄封装：把调度器接到「设置开关变化」与窗口指针事件上。
 *
 * 指针按下挂在 element 上（捕获阶段，先于编辑器自身处理），松开挂在 window 上——
 * 拖选时指针常常移出编辑区甚至窗口，挂容器会漏掉 pointerup，导致一直处于按下态。
 */
export function useTypewriterScroll(
  target: TypewriterScrollTarget,
  options: {
    isEnabled: () => boolean;
    getElement: () => HTMLElement | null;
    onEnable?: () => void;
  },
) {
  const scroller = createTypewriterScroller(target);

  const onPointerUp = () => scroller.notifyPointerUp();

  let attachedElement: HTMLElement | null = null;
  function attachPointerListeners() {
    detachPointerListeners();
    const el = options.getElement();
    if (!el) return;
    el.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    attachedElement = el;
  }

  function onPointerDown() {
    scroller.notifyPointerDown();
  }

  function detachPointerListeners() {
    attachedElement?.removeEventListener('pointerdown', onPointerDown, true);
    attachedElement = null;
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
  }

  watch(options.isEnabled, (enabled) => {
    if (enabled) {
      options.onEnable?.();
      scroller.schedule();
    } else {
      scroller.cancel();
    }
  });

  onBeforeUnmount(() => {
    detachPointerListeners();
    scroller.dispose();
  });

  return { scroller, attachPointerListeners, detachPointerListeners };
}
