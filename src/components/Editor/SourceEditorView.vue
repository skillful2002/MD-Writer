<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useSettingsStore } from '../../stores/settings';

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
  const line = before.split('\n').length;
  const lastNl = before.lastIndexOf('\n');
  const col = pos - lastNl;
  const selectionText =
    ta.selectionStart !== ta.selectionEnd
      ? props.content.slice(ta.selectionStart, ta.selectionEnd)
      : '';
  emit('cursor', { line, col, selectionText });
}

onMounted(() => {
  applyInitialCursor();
});

// 切换到源码模式时，把光标恢复到编辑模式所在的源码行，并滚动该行到可视区
function applyInitialCursor() {
  const ta = textareaRef.value;
  if (!ta) {
    emitCursor();
    return;
  }
  if (props.initialLine && props.initialLine >= 1) {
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
    >{{ lineNumbers }}</div>

    <textarea
      ref="textareaRef"
      class="flex-1 h-full w-full resize-none outline-none font-mono text-sm border-none"
      style="
        line-height: 1.75rem;
        padding: 1rem;
        color: var(--text-color);
        background-color: var(--bg-color);
      "
      :value="content"
      placeholder="在此输入 Markdown 源码..."
      @input="handleInput"
      @keydown="handleTabKeydown"
      @scroll="syncScroll"
      @click="emitCursor"
      @keyup="emitCursor"
      @select="emitCursor"
    ></textarea>
  </div>
</template>
