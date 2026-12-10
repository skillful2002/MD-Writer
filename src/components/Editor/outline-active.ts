/**
 * 大纲反向高亮的纯判定逻辑。
 *
 * 只处理「几何位置 / 折叠状态 → 当前激活标题」的映射，不碰 DOM，便于单测。
 * DOM 测量（标题 getBoundingClientRect、滚动容器判定线）由调用方完成。
 */

export interface OutlinePosition {
  pos: number;
  /** 标题顶部相对滚动容器顶部的像素偏移（容器坐标，非视口坐标）。 */
  top: number;
}

export interface OutlineLevelItem {
  pos: number;
  level: number;
}

/**
 * 依据滚动判定线求当前激活标题的 pos。
 *
 * headings 必须按文档顺序传入（top 单调递增）。判定规则：
 * - 取最后一个 top <= threshold 的标题（即判定线之上、离它最近的那一个）；
 * - 若所有标题都在判定线下方（文档刚打开、尚未滚动），取第一个标题；
 * - 无标题返回 null。
 */
export function findActiveOutlinePos(
  headings: OutlinePosition[],
  threshold: number,
): number | null {
  if (headings.length === 0) return null;

  let activePos = headings[0].pos;
  for (const heading of headings) {
    if (heading.top <= threshold) {
      activePos = heading.pos;
    } else {
      // top 单调递增：后续标题只会更靠下，可提前结束
      break;
    }
  }
  return activePos;
}

/**
 * 依据光标位置求当前所在章节的标题 pos（供点击标题 / 移动选区时反向高亮）。
 *
 * headings 按文档顺序传入（pos 单调递增）。规则：取最后一个 pos <= cursorPos 的标题，
 * 即光标所在标题或光标之前最近的标题；光标在首个标题之前时取第一个；无标题返回 null。
 */
export function findOutlinePosForCursor(
  headings: ReadonlyArray<{ pos: number }>,
  cursorPos: number,
): number | null {
  if (headings.length === 0) return null;

  let activePos = headings[0].pos;
  for (const heading of headings) {
    if (heading.pos <= cursorPos) {
      activePos = heading.pos;
    } else {
      break;
    }
  }
  return activePos;
}

/**
 * 求激活标题处于折叠子树中时需要展开的祖先 pos 列表。
 *
 * items 按文档顺序、level 为标题层级。沿层级栈回溯激活项，把栈中仍在
 * collapsed 集合里的祖先返回，供面板展开，保证激活项可见。
 */
export function ancestorsToExpand(
  items: OutlineLevelItem[],
  collapsed: ReadonlySet<number>,
  activePos: number | null,
): number[] {
  if (activePos === null) return [];

  const ancestors: OutlineLevelItem[] = [];
  for (const item of items) {
    while (ancestors.length && ancestors[ancestors.length - 1].level >= item.level) {
      ancestors.pop();
    }
    if (item.pos === activePos) {
      return ancestors.filter((a) => collapsed.has(a.pos)).map((a) => a.pos);
    }
    ancestors.push(item);
  }
  return [];
}
