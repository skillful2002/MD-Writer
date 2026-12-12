<script setup lang="ts">
/**
 * 历史版本 ↔ 当前文档的并排对比视图（S2 / T15）。
 *
 * 只读：不提供“接受更改 / 一键恢复”，恢复仍走历史面板原有的两个入口，
 * 避免在对比界面里误操作覆盖文档。
 *
 * 对齐方式用 CSS Grid 的同一行（`grid-template-columns: 46px 1fr 46px 1fr`）：
 * 同一 grid row 内左右单元格高度自动一致，长行折行也不会错位，
 * 因此只需要一个滚动容器，不用 JS 同步两侧 scrollTop（同步方案在折行时会累积偏差）。
 */
import { computed, nextTick, ref, watch } from 'vue';
import {
  buildSideBySideDiff,
  hasDifferences,
  shouldCollapseBySize,
  type DiffRow,
} from '../../utils/text-diff';

const props = withDefaults(
  defineProps<{
    /** 左栏：历史版本文本。 */
    oldText: string;
    /** 右栏：当前文档（编辑器内存内容）。 */
    newText: string;
    /** 左栏标题，通常是历史版本时间。 */
    oldLabel?: string;
    /** 右栏标题，默认「当前编辑内容」。 */
    newLabel?: string;
  }>(),
  {
    oldLabel: '历史版本',
    newLabel: '当前编辑内容',
  },
);

/** 显示档位：初始按体积决定，用户可随时切「仅差异」或「全部内容」。 */
const showAll = ref(!shouldCollapseBySize(props.oldText, props.newText));

const result = computed(() =>
  buildSideBySideDiff(props.oldText, props.newText, {
    // 显式档位优先：仅差异强制折叠，全部内容覆盖自动阈值。
    collapse: !showAll.value,
  }),
);

const identical = computed(() => !hasDifferences(result.value.stats));

const scrollerRef = ref<HTMLElement | null>(null);

function cellClass(row: DiffRow, side: 'left' | 'right'): string[] {
  const value = side === 'left' ? row.left : row.right;
  // 该侧没有内容（纯新增 / 纯删除的另一侧），用淡底表示空缺。
  if (value === null) return ['diff-code--empty'];
  if (row.type === 'same') return [];
  return [side === 'left' ? 'diff-code--removed' : 'diff-code--added'];
}

/** 打开对比时停在第一处差异，省得用户在大文档里自己找。 */
async function scrollToFirstChange() {
  await nextTick();
  const scroller = scrollerRef.value;
  if (!scroller) return;
  const target = scroller.querySelector<HTMLElement>('[data-first-change]');
  if (!target) {
    scroller.scrollTop = 0;
    return;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  // 减去表头高度与一点余量，别把差异行贴在最顶上。
  scroller.scrollTop += targetRect.top - scrollerRect.top - 56;
}

watch(
  () => [props.oldText, props.newText] as const,
  ([oldText, newText]) => {
    // 换了一次对比就回到默认档位，避免沿用上一份文档的显示偏好。
    showAll.value = !shouldCollapseBySize(oldText, newText);
    void scrollToFirstChange();
  },
  { immediate: true },
);

/** 切换显示档位后 DOM 行数变化，重新定位到第一处差异更直观。 */
function setShowAll(value: boolean) {
  showAll.value = value;
  void scrollToFirstChange();
}
</script>

<template>
  <div class="diff-shell">
    <div class="diff-toolbar">
      <template v-if="identical">
        <span>与当前内容一致，没有差异</span>
      </template>
      <template v-else>
        <span class="diff-stat diff-stat--add" title="新增行">+{{ result.stats.added }}</span>
        <span class="diff-stat diff-stat--del" title="删除行">−{{ result.stats.removed }}</span>
        <span class="diff-stat" title="修改行（左右配对）">~{{ result.stats.changed }}</span>
      </template>
      <div class="diff-toolbar-right">
        <span v-if="!showAll && result.hiddenSameRows > 0" class="diff-hint">
          已隐藏 {{ result.hiddenSameRows }} 行相同内容
        </span>
        <div class="diff-seg" role="group" aria-label="对比显示范围">
          <button
            class="diff-seg-btn"
            :class="{ 'diff-seg-btn--active': !showAll }"
            :aria-pressed="!showAll"
            @click="setShowAll(false)"
          >
            仅差异
          </button>
          <button
            class="diff-seg-btn"
            :class="{ 'diff-seg-btn--active': showAll }"
            :aria-pressed="showAll"
            @click="setShowAll(true)"
          >
            全部内容
          </button>
        </div>
      </div>
    </div>

    <div ref="scrollerRef" class="diff-scroller">
      <div class="diff-head">
        <span class="diff-head-num"></span>
        <span class="diff-head-cell diff-head-cell--left">{{ oldLabel }}</span>
        <span class="diff-head-num"></span>
        <span class="diff-head-cell">{{ newLabel }}</span>
      </div>

      <div v-if="result.rows.length === 0" class="diff-empty">两边都没有内容</div>

      <div
        v-for="(row, index) in result.rows"
        :key="index"
        class="diff-row"
        :class="{
          'diff-row--same': row.type === 'same',
          'diff-row--added': row.type === 'added',
          'diff-row--removed': row.type === 'removed',
        }"
        :data-first-change="index === result.firstChangeIndex ? '' : undefined"
      >
        <span class="diff-num">{{ row.lineNoLeft ?? '' }}</span>
        <span class="diff-code" :class="cellClass(row, 'left')">{{ row.left ?? '' }}</span>
        <span class="diff-num">{{ row.lineNoRight ?? '' }}</span>
        <span class="diff-code" :class="cellClass(row, 'right')">{{ row.right ?? '' }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.diff-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.diff-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--muted-color);
  border-bottom: 1px solid var(--border-color);
  background-color: var(--bg-secondary);
}

.diff-stat {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.diff-stat--add {
  color: var(--success-color, #22c55e);
}

.diff-stat--del {
  color: var(--error-color, #ef4444);
}

.diff-toolbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
  flex-shrink: 0;
}

.diff-hint {
  white-space: nowrap;
}

/* 「仅差异 / 全部内容」档位切换：与历史面板的分段控件同一套观感。 */
.diff-seg {
  display: inline-flex;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  flex-shrink: 0;
}

.diff-seg-btn {
  border: 0;
  background: var(--bg-color);
  color: var(--muted-color);
  font-size: 12px;
  padding: 2px 9px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.diff-seg-btn + .diff-seg-btn {
  border-left: 1px solid var(--border-color);
}

.diff-seg-btn:hover {
  background: var(--bg-secondary);
}

.diff-seg-btn--active {
  background: var(--selected-bg, var(--bg-secondary));
  color: var(--text-color);
  font-weight: 600;
}

.diff-scroller {
  flex: 1;
  min-height: 0;
  overflow: auto;
  position: relative;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 12.5px;
  line-height: 1.65;
  background-color: var(--bg-color);
}

.diff-head {
  display: grid;
  grid-template-columns: 46px 1fr 46px 1fr;
  position: sticky;
  top: 0;
  z-index: 1;
  font-family: inherit;
  font-size: 11.5px;
  color: var(--muted-color);
  background-color: var(--bg-secondary);
  border-bottom: 1px solid var(--border-color);
}

.diff-head-cell {
  padding: 3px 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.diff-head-cell--left {
  border-right: 1px solid var(--border-color);
}

.diff-row {
  display: grid;
  grid-template-columns: 46px 1fr 46px 1fr;
  align-items: stretch;
}

.diff-num {
  padding: 0 8px;
  text-align: right;
  color: var(--muted-color);
  user-select: none;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.diff-code {
  padding: 0 8px;
  white-space: pre-wrap;
  word-break: break-word;
  min-width: 0;
}

/* 左右两栏之间的分隔线画在左内容列上，避免空缺单元格把线断开。 */
.diff-code:nth-child(2) {
  border-right: 1px solid var(--border-color);
}

.diff-code--removed {
  background-color: var(--error-bg, rgba(239, 68, 68, 0.1));
}

.diff-code--added {
  background-color: var(--success-bg, rgba(34, 197, 94, 0.1));
}

.diff-code--empty {
  background-color: var(--hover-bg, rgba(0, 0, 0, 0.03));
}

.diff-empty {
  padding: 16px 12px;
  font-family: system-ui, sans-serif;
  font-size: 13px;
  color: var(--muted-color);
}

/*
 * 窄屏（< 720px）：退化为上下两段。
 * 4 个单元格塞进 2 列后自动排成「行号+旧内容」「行号+新内容」两行，
 * 不出现横向溢出，也不需要额外的切换按钮。
 */
@media (max-width: 720px) {
  .diff-head {
    display: none;
  }

  .diff-row {
    grid-template-columns: 40px 1fr;
    padding: 3px 0;
    border-bottom: 1px solid var(--border-color);
  }

  .diff-code:nth-child(2) {
    border-right: 0;
  }

  /*
   * 相同行在窄屏只渲染一份：否则同一段文字会在上下两段各出现一次，
   * 既占双倍高度，又容易被误读成重复内容。
   */
  .diff-row--same > :nth-child(3),
  .diff-row--same > :nth-child(4) {
    display: none;
  }

  /*
   * 纯新增 / 纯删除的另一侧是空的，堆叠时只剩一条无信息的灰条，
   * 直接收起来，避免误读成「这里还有一行」。
   */
  .diff-row--added > :nth-child(1),
  .diff-row--added > :nth-child(2),
  .diff-row--removed > :nth-child(3),
  .diff-row--removed > :nth-child(4) {
    display: none;
  }
}
</style>
