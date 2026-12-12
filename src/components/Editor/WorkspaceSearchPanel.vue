<script setup lang="ts">
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { MIN_SEARCH_QUERY_LENGTH, useSearchStore } from '../../stores/search';
import WorkspaceSearchResults from './WorkspaceSearchResults.vue';

/** 与 WorkspaceSearchResults 的 select 事件结构保持一致。 */
interface SearchSelection {
  path: string;
  line: number;
  column: number;
  matchLen: number;
}

const props = defineProps<{
  rootFolder: string | null;
}>();

const emit = defineEmits<{
  (e: 'select', selection: SearchSelection): void;
  /** 请求立即搜索（回车且无选中项时）。 */
  (e: 'submit'): void;
  /** 关闭面板 / 把焦点还给编辑器。 */
  (e: 'close'): void;
}>();

const search = useSearchStore();
const { query, caseSensitive, useRegex, wholeWord, status, error, files, stats, collapsed } =
  storeToRefs(search);

const inputRef = ref<HTMLInputElement | null>(null);

const trimmedLength = computed(() => query.value.trim().length);
const tooShort = computed(() => trimmedLength.value > 0 && trimmedLength.value < MIN_SEARCH_QUERY_LENGTH);

/** 当前选中项：用 store 的 activeMatch，回车直接打开它。 */
const activeMatch = computed(() => search.activeMatch);

const statusText = computed(() => {
  if (status.value === 'searching') return '搜索中…';
  if (status.value === 'error') return error.value || '搜索失败';
  if (status.value === 'done') {
    if (stats.value.totalMatches === 0) return '没有匹配结果';
    return `${stats.value.totalFiles} 个文件 · ${stats.value.totalMatches} 处命中 · ${stats.value.elapsedMs} ms`;
  }
  return '';
});

const hintText = computed(() => {
  if (!props.rootFolder) return '请先打开一个文件夹';
  if (tooShort.value) return `至少输入 ${MIN_SEARCH_QUERY_LENGTH} 个字符`;
  if (status.value === 'done' && stats.value.truncated) return '已达结果上限，请缩小搜索范围';
  if (stats.value.overridesDropped > 0) {
    return `${stats.value.overridesDropped} 个未保存文件体积过大，已按磁盘内容搜索`;
  }
  return '';
});

function onInput(event: Event) {
  search.setQuery((event.target as HTMLInputElement).value);
}

function clearQuery() {
  search.setQuery('');
  inputRef.value?.focus();
}

function toggleOption(key: 'caseSensitive' | 'useRegex' | 'wholeWord') {
  search.setOption(key, !search[key]);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (activeMatch.value) {
      emitSelect(activeMatch.value);
      return;
    }
    emit('submit');
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    search.moveActive(event.key === 'ArrowDown' ? 1 : -1);
    // 方向键只在列表里移动，不主动打开文件，避免误触标签切换
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
  }
}

function emitSelect(item: {
  path: string;
  match: { line: number; column: number; matchLen: number };
}) {
  emit('select', {
    path: item.path,
    line: item.match.line,
    column: item.match.column,
    matchLen: item.match.matchLen,
  });
}

/** 供父组件在快捷键触发时把焦点打进输入框。 */
function focusInput() {
  inputRef.value?.focus();
  inputRef.value?.select();
}

defineExpose({ focusInput });
</script>

<template>
  <div class="ws-panel">
    <div class="ws-input-row">
      <input
        ref="inputRef"
        :value="query"
        type="text"
        class="ws-input"
        placeholder="在文件中搜索…"
        spellcheck="false"
        @input="onInput"
        @keydown="onKeydown"
      />
      <button
        v-if="query"
        type="button"
        class="ws-clear"
        title="清除"
        aria-label="清除搜索"
        @mousedown.prevent
        @click="clearQuery"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>

    <div class="ws-options-row">
      <button
        type="button"
        class="ws-option"
        :class="{ 'is-on': caseSensitive }"
        title="区分大小写"
        @click="toggleOption('caseSensitive')"
      >
        Aa
      </button>
      <button
        type="button"
        class="ws-option"
        :class="{ 'is-on': useRegex }"
        title="使用正则表达式"
        @click="toggleOption('useRegex')"
      >
        .*
      </button>
      <button
        type="button"
        class="ws-option"
        :class="{ 'is-on': wholeWord }"
        title="整词匹配（对中文等同不启用）"
        @click="toggleOption('wholeWord')"
      >
        整词
      </button>
      <span class="ws-spacer" />
      <button
        v-if="status === 'searching'"
        type="button"
        class="ws-option"
        title="取消搜索"
        @click="search.cancel()"
      >
        取消
      </button>
      <button
        v-else-if="query"
        type="button"
        class="ws-option"
        title="重新搜索"
        @click="emit('submit')"
      >
        刷新
      </button>
    </div>

    <div v-if="statusText || hintText" class="ws-status">
      <span v-if="statusText" :class="{ 'is-error': status === 'error' }">{{ statusText }}</span>
      <span v-if="hintText" class="ws-hint">{{ hintText }}</span>
    </div>

    <div class="ws-scroll">
      <WorkspaceSearchResults
        v-if="files.length"
        :files="files"
        :collapsed="collapsed"
        :active-key="search.activeKey"
        @toggle-collapsed="search.toggleCollapsed($event)"
        @select="emit('select', $event)"
      />
      <div v-else-if="status === 'done' && stats.totalMatches === 0" class="ws-empty">
        没有匹配结果
      </div>
    </div>
  </div>
</template>

<style scoped>
.ws-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system, 'PingFang SC',
    'Microsoft YaHei', sans-serif;
}

.ws-input-row {
  position: relative;
  flex-shrink: 0;
  padding: 8px 12px 4px;
}

.ws-input {
  width: 100%;
  padding: 5px 24px 5px 8px;
  font-size: 12px;
  border-radius: 4px;
  outline: none;
  background: var(--bg-color);
  border: 1px solid var(--border-color);
  color: var(--text-color);
}

.ws-input:focus {
  border-color: var(--btn-primary-bg, #2563eb);
}

.ws-clear {
  position: absolute;
  right: 18px;
  top: 50%;
  transform: translateY(-25%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--muted-color);
  cursor: pointer;
}

.ws-clear:hover {
  color: var(--text-color);
}

.ws-clear svg {
  width: 11px;
  height: 11px;
}

.ws-options-row {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 0 12px 6px;
}

.ws-option {
  min-width: 22px;
  padding: 2px 6px;
  font-size: 11px;
  line-height: 1.4;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted-color);
  cursor: pointer;
}

.ws-option:hover {
  background: var(--hover-bg);
  color: var(--text-color);
}

.ws-option.is-on {
  color: var(--btn-primary-text, #fff);
  background: var(--btn-primary-bg, #2563eb);
}

.ws-spacer {
  flex: 1;
}

.ws-status {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex-shrink: 0;
  padding: 0 12px 6px;
  font-size: 11px;
  color: var(--muted-color);
  border-bottom: 1px solid var(--border-color);
}

.ws-status .is-error {
  color: var(--error-color);
}

.ws-hint {
  opacity: 0.9;
}

.ws-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.ws-empty {
  padding: 16px 12px;
  font-size: 12px;
  color: var(--muted-color);
}
</style>
