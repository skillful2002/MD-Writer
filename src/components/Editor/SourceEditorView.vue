<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useSettingsStore } from '../../stores/settings';
import { centeredScrollTopForLine } from './typewriter-scroll';
import { useTypewriterScroll } from './use-typewriter-scroll';

const props = defineProps<{
  content: string;
  initialLine?: number | null;
}>();

const emit = defineEmits<{
  (e: 'update-content', content: string): void;
  (e: 'cursor', payload: { line: number; col: number; selectionText: string }): void;
}>();

const settingsStore = useSettingsStore();
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const gutterRef = ref<HTMLElement | null>(null);
const mirrorRef = ref<HTMLElement | null>(null);

// 当前行高亮：textarea 本身无法给单行上色，用同步滚动的镜像层渲染行背景。
const currentLine = ref(1);
const sourceLines = computed(() => props.content.split('\n'));

// ── 打字机滚动（源码模式）────────────────────────────────────
// textarea 无法按「任意位置」取矩形，只能按行号 × 行高推算，因此行高必须与
// textarea 的实际计算样式一致（模板里 line-height: 1.75rem / padding: 1rem）。
// 调度、抑制与指针让位与编辑模式共用 use-typewriter-scroll.ts。
const typewriterScrollEnabled = () => settingsStore.settings.typewriterScroll;

const {
  scroller: typewriter,
  attachPointerListeners,
  detachPointerListeners,
} = useTypewriterScroll(
  {
    isEnabled: typewriterScrollEnabled,
    measure: () => {
      const ta = textareaRef.value;
      if (!ta) return null;
      const style = getComputedStyle(ta);
      return {
        current: ta.scrollTop,
        target: centeredScrollTopForLine({
          line: currentLine.value,
          lineHeight: parseFloat(style.lineHeight) || 28,
          paddingTop: parseFloat(style.paddingTop) || 16,
          viewportHeight: ta.clientHeight,
          maxScroll: Math.max(0, ta.scrollHeight - ta.clientHeight),
        }),
      };
    },
    apply: (top) => {
      const ta = textareaRef.value;
      if (!ta) return;
      ta.scrollTop = top;
      // textarea 自身的 scroll 事件会同步行号栏与高亮镜像层；
      // 程序化赋值也可能不派发 scroll（部分环境），这里显式同步一次。
      syncScroll();
    },
  },
  {
    isEnabled: typewriterScrollEnabled,
    getElement: () => textareaRef.value,
  },
);

// 打字机滚动开启时给 textarea 补一段下内边距，让最后一行也能滚到中线。
// 行号栏与高亮镜像层必须同步补上同样的下内边距，否则三者 scrollHeight 不同，
// 滚到底部时 scrollTop 各自夹取到不同上限，行号 / 高亮会与正文错位。
// 关闭时同样保持 1rem，与 textarea 原有的下内边距对齐。
const typewriterBottomPad = computed(() =>
  settingsStore.settings.typewriterScroll ? '50vh' : '1rem',
);

const textareaStyle = computed(() => ({
  lineHeight: '1.75rem',
  padding: '1rem',
  paddingBottom: typewriterBottomPad.value,
  color: 'var(--text-color)',
  backgroundColor: 'var(--bg-color)',
}));

const mirrorStyle = computed(() => ({ paddingBottom: typewriterBottomPad.value }));

// 行号栏：每行一个数字，行高与文本区严格一致以保证对齐
const lineCount = computed(() => Math.max(1, props.content.split('\n').length));
const lineNumbers = computed(() =>
  Array.from({ length: lineCount.value }, (_, i) => i + 1).join('\n'),
);

function handleInput(event: Event) {
  emit('update-content', (event.target as HTMLTextAreaElement).value);
  emitCursor();
}

function syncScroll() {
  if (gutterRef.value && textareaRef.value) {
    gutterRef.value.scrollTop = textareaRef.value.scrollTop;
  }
  if (mirrorRef.value && textareaRef.value) {
    mirrorRef.value.scrollTop = textareaRef.value.scrollTop;
  }
}

// Tab 缩进（与所见即所得编辑器同一语义）：
//  - 无选区：在光标处插入「Tab 宽度」个空格；
//  - 有选区：所有涉及行行首插入该数量的空格；
//  - Shift+Tab：行首删除至多该数量的空格；行首无空格则该行不动。
// 接管 Tab 避免浏览器默认把焦点移出文本域。
function handleTabKeydown(event: KeyboardEvent) {
  const ta = textareaRef.value;
  if (!ta || event.key !== 'Tab') return;
  event.preventDefault();

  const width = Math.max(1, Math.floor(settingsStore.settings.tabWidth || 4));
  const value = ta.value;
  const selStart = ta.selectionStart;
  const selEnd = ta.selectionEnd;

  if (selStart === selEnd) {
    ta.setRangeText(' '.repeat(width), selStart, selEnd, 'end');
    emit('update-content', ta.value);
    return;
  }

  const startLine = value.lastIndexOf('\n', selStart - 1) + 1;
  const endLine = value.indexOf('\n', selEnd);
  const end = endLine === -1 ? value.length : endLine;
  const block = value.slice(startLine, end);

  if (event.shiftKey) {
    const dedented = block
      .split('\n')
      .map((line) => {
        const leading = (line.match(/^ */) ?? [''])[0].length;
        return line.slice(Math.min(leading, width));
      })
      .join('\n');
    if (dedented === block) return; // 行首均无空格，不执行任何动作
    ta.setRangeText(dedented, startLine, end, 'end');
    emit('update-content', ta.value);
    ta.setSelectionRange(startLine, startLine + dedented.length);
    return;
  }

  const indented = block
    .split('\n')
    .map((line) => ' '.repeat(width) + line)
    .join('\n');
  ta.setRangeText(indented, startLine, end, 'end');
  emit('update-content', ta.value);
  ta.setSelectionRange(selStart + width, selEnd + width * indented.split('\n').length);
}

function emitCursor() {
  const ta = textareaRef.value;
  if (!ta) return;
  const pos = ta.selectionStart;
  const before = props.content.slice(0, pos);
  currentLine.value = before.split('\n').length;
  const lastNl = before.lastIndexOf('\n');
  const col = pos - lastNl;
  const selectionText =
    ta.selectionStart !== ta.selectionEnd
      ? props.content.slice(ta.selectionStart, ta.selectionEnd)
      : '';
  emit('cursor', { line: currentLine.value, col, selectionText });
  // 光标移动（点击 / 方向键 / 输入）后让当前行回到中线
  typewriter.schedule();
}

onMounted(() => {
  applyInitialCursor();
  attachPointerListeners();
});

onBeforeUnmount(() => {
  detachPointerListeners();
  typewriter.dispose();
});

// 切换到源码模式时，把光标恢复到编辑模式所在的源码行，并滚动该行到可视区
function applyInitialCursor() {
  const ta = textareaRef.value;
  if (!ta) {
    emitCursor();
    return;
  }
  if (props.initialLine && props.initialLine >= 1) {
    typewriter.suppress(320);
    const lines = props.content.split('\n');
    const target = Math.min(props.initialLine - 1, lines.length - 1);
    let offset = 0;
    for (let i = 0; i < target; i++) offset += lines[i].length + 1;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(offset, offset);
    const style = getComputedStyle(ta);
    const lineHeight = parseFloat(style.lineHeight) || 28;
    const paddingTop = parseFloat(style.paddingTop) || 16;
    const lineTop = paddingTop + (props.initialLine - 1) * lineHeight;
    const topMargin = lineHeight * 2;
    const maxScroll = Math.max(0, ta.scrollHeight - ta.clientHeight);
    ta.scrollTop = Math.max(0, Math.min(lineTop - topMargin, maxScroll));
  }
  emitCursor();
}

// 「跳转到行」（源码模式）：把光标放到目标行首，并让该行落在可视区约 40% 高度处。
// 行高/内边距从 textarea 计算样式读取，避免与模板里的 1.75rem / 1rem 重复硬编码。
function gotoLine(line: number) {
  const ta = textareaRef.value;
  if (!ta || !line || line < 1) return;
  // 跳转落点由这里决定（40% 高度），打字机滚动让位
  typewriter.suppress(320);
  const lines = props.content.split('\n');
  const target = Math.min(line - 1, lines.length - 1);
  let offset = 0;
  for (let i = 0; i < target; i++) offset += lines[i].length + 1;

  ta.focus({ preventScroll: true });
  ta.setSelectionRange(offset, offset);
  currentLine.value = target + 1;

  const style = getComputedStyle(ta);
  const lineHeight = parseFloat(style.lineHeight) || 28;
  const paddingTop = parseFloat(style.paddingTop) || 16;
  const lineTop = paddingTop + target * lineHeight;
  const targetOffset = ta.clientHeight * 0.4;
  const maxScroll = Math.max(0, ta.scrollHeight - ta.clientHeight);
  ta.scrollTop = Math.max(0, Math.min(lineTop - targetOffset, maxScroll));

  syncScroll();
  emitCursor();
}

// 「纯文本粘贴」（源码模式）：textarea 自身粘贴本就是纯文本，
// 这里供菜单项 / 命令面板在键盘路径之外触发时使用：
// 有选区替换选区，无选区插入到光标处，并把光标移到插入内容之后。
function insertPlainText(text: string) {
  const ta = textareaRef.value;
  if (!ta || !text) return;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  ta.setRangeText(text, start, end, 'end');
  ta.focus({ preventScroll: true });
  emit('update-content', ta.value);
  currentLine.value = ta.value.slice(0, ta.selectionStart).split('\n').length;
  syncScroll();
  emitCursor();
}

defineExpose({
  gotoLine: (line: number) => gotoLine(line),
  insertPlainText: (text: string) => insertPlainText(text),
  getTotalLines: () => Math.max(1, props.content.split('\n').length),
  getCurrentLine: () => currentLine.value,
});
</script>

<template>
  <div class="h-full w-full flex" style="background-color: var(--bg-color)">
    <div
      v-if="settingsStore.settings.showLineNumbers"
      ref="gutterRef"
      class="source-gutter select-none overflow-hidden text-right pr-2 font-mono text-[11px]"
      style="
        width: 3.5rem;
        line-height: 1.75rem;
        padding-top: 1rem;
        white-space: pre;
        color: var(--muted-color);
        border-right: 1px solid var(--border-color);
        background-color: var(--sidebar-bg);
        opacity: 0.55;
        flex-shrink: 0;
      "
      :style="{ paddingBottom: typewriterBottomPad }"
    >
      {{ lineNumbers }}
    </div>

    <div class="source-editor-body h-full w-full relative">
      <textarea
        ref="textareaRef"
        class="flex-1 h-full w-full resize-none outline-none font-mono text-sm border-none"
        :style="textareaStyle"
        :value="content"
        :spellcheck="settingsStore.settings.spellCheck"
        placeholder="在此输入 Markdown 源码..."
        @input="handleInput"
        @keydown="handleTabKeydown"
        @scroll="syncScroll"
        @click="emitCursor"
        @keyup="emitCursor"
        @select="emitCursor"
      ></textarea>

      <div ref="mirrorRef" class="source-line-highlight-layer" :style="mirrorStyle">
        <div
          v-for="(_, index) in sourceLines"
          :key="index"
          class="source-line"
          :class="{ 'source-current-line': index === currentLine - 1 }"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.source-editor-body {
  min-width: 0;
}

/* 当前行高亮镜像层：与 textarea 相同的行高与上内边距，逐行渲染背景 */
.source-line-highlight-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  padding-top: 1rem;
  z-index: 1;
}

.source-line-highlight-layer .source-line {
  line-height: 1.75rem;
  /* 空 div 仅有 line-height 不会产生高度，必须显式给出行高 */
  height: 1.75rem;
}

.source-line-highlight-layer .source-current-line {
  background-color: rgba(99, 102, 241, 0.07);
  border-radius: 6px;
}

/* 深色模式下高亮提亮，保证在深色背景上的辨识度 */
html.dark .source-line-highlight-layer .source-current-line {
  background-color: rgba(129, 140, 248, 0.24);
}
</style>
