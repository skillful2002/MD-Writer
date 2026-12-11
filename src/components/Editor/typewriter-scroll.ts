/**
 * 打字机滚动的纯计算逻辑。
 *
 * 只负责「把光标行放到滚动容器垂直中线需要多少 scrollTop」这一几何换算，
 * 不碰 DOM，便于单测。DOM 测量（光标坐标、容器尺寸、行高）由调用方完成。
 *
 * 两种模式共用同一目标：让当前行（或光标所在块）的垂直中线对齐容器中线，
 * 但两端需要夹取：
 *  - 文档开头：内容不足以滚动，目标行只能停在容器上方，不强拉（clamp 到 0）；
 *  - 文档末尾：容器底部预留了空白（见 editor.css / SourceEditorView 的尾部 spacer），
 *    否则最后几行永远到不了中线，打字时画面会「卡住」。
 */

/** 把光标行滚到容器中线所需的 scrollTop（已夹取到 [0, maxScroll]）。 */
export function centeredScrollTop(
  /** 光标行的垂直中线，相对滚动容器顶部（容器坐标，非视口坐标）。 */
  caretCenter: number,
  /** 容器可视高度（clientHeight）。 */
  viewportHeight: number,
  /** 当前 scrollTop。 */
  scrollTop: number,
  /** 最大可滚动距离（scrollHeight - clientHeight）。 */
  maxScroll: number,
): number {
  const target = scrollTop + caretCenter - viewportHeight / 2;
  const upper = Math.max(0, maxScroll);
  if (!Number.isFinite(target)) return Math.max(0, Math.min(scrollTop, upper));
  return Math.max(0, Math.min(target, upper));
}

/** 源码模式：按「行号 × 行高」推算某一行居中所需的 scrollTop。
 *
 *  textarea 无法像 ProseMirror 那样拿到任意位置的矩形，只能按固定行高推算。
 *  调用方负责保证行高与 padding 与 textarea 实际样式一致。
 *
 *  注意坐标口径：行号算出来的是**内容坐标**（相对文档顶部），而
 *  `centeredScrollTop` 收的是**视口坐标**（相对容器顶部），两者差一个 scrollTop。
 *  这里直接按内容坐标推目标值，结果与当前 scrollTop 无关。 */
export function centeredScrollTopForLine(params: {
  /** 目标行号，从 1 开始。 */
  line: number;
  /** 行高（px），取自计算样式。 */
  lineHeight: number;
  /** 内容区上内边距（px）。 */
  paddingTop: number;
  /** 容器可视高度（clientHeight）。 */
  viewportHeight: number;
  /** 最大可滚动距离（scrollHeight - clientHeight）。 */
  maxScroll: number;
}): number {
  const { line, lineHeight, paddingTop, viewportHeight, maxScroll } = params;
  const lineTop = paddingTop + (Math.max(1, line) - 1) * lineHeight;
  const target = lineTop + lineHeight / 2 - viewportHeight / 2;
  const upper = Math.max(0, maxScroll);
  if (!Number.isFinite(target)) return 0;
  return Math.max(0, Math.min(target, upper));
}

/**
 * 判断一次滚动调整是否值得执行。
 *
 * 亚像素抖动（行高取整、设备像素比换算）会让每次输入都产生 1px 左右的
 * scrollTop 变化，浏览器会把这种变化当成「用户在滚」，某些场景下反而引起
 * 抖动或与平滑滚动打架。低于 1px 的差异直接忽略。
 */
export function shouldAdjustScroll(current: number, target: number, threshold = 1): boolean {
  return Math.abs(current - target) >= threshold;
}
