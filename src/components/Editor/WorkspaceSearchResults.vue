<script setup lang="ts">
import { computed } from 'vue';
import type { SearchFileResult, SearchMatch } from '../../services/tauri/search';

/** 点击某一处命中时要跳转的目标。 */
interface SearchSelection {
  path: string;
  /** 1-based 行号 */
  line: number;
  /** 1-based 字符列 */
  column: number;
  matchLen: number;
}

const props = defineProps<{
  files: SearchFileResult[];
  collapsed: Record<string, boolean>;
  activeKey: string | null;
}>();

const emit = defineEmits<{
  (e: 'toggle-collapsed', path: string): void;
  (e: 'select', selection: SearchSelection): void;
}>();

interface Row {
  key: string;
  line: number;
  before: string;
  hit: string;
  after: string;
  active: boolean;
  match: SearchMatch;
}

/**
 * 按「字符」切分命中行。
 * Rust 侧返回的 matchStart / matchLen 都是字符索引（不是字节），
 * 直接切字符串会把中文拆坏，必须先 Array.from 展开成码点数组。
 */
function splitLine(match: SearchMatch) {
  const chars = Array.from(match.lineText);
  const start = Math.min(Math.max(0, match.matchStart), chars.length);
  const len = Math.min(Math.max(0, match.matchLen), chars.length - start);
  return {
    before: chars.slice(0, start).join(''),
    hit: chars.slice(start, start + len).join(''),
    after: chars.slice(start + len).join(''),
  };
}

function dirOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index >= 0 ? relativePath.slice(0, index) : '';
}

const groups = computed(() =>
  props.files.map((file) => ({
    path: file.path,
    fileName: file.fileName,
    dir: dirOf(file.relativePath),
    matchCount: file.matchCount,
    fromBuffer: file.fromBuffer,
    collapsed: !!props.collapsed[file.path],
    rows: file.matches.map<Row>((match) => {
      const key = `${file.path}#${match.line}#${match.matchStart}`;
      return {
        key,
        line: match.line,
        ...splitLine(match),
        active: key === props.activeKey,
        match,
      };
    }),
  })),
);
</script>

<template>
  <div class="ws-results">
    <section v-for="group in groups" :key="group.path" class="ws-group">
      <button
        type="button"
        class="ws-group-header"
        :title="group.path"
        @click="emit('toggle-collapsed', group.path)"
      >
        <svg
          class="ws-chevron"
          :class="{ 'is-collapsed': group.collapsed }"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span class="ws-file-name">{{ group.fileName }}</span>
        <span v-if="group.dir" class="ws-file-dir">{{ group.dir }}</span>
        <span
          v-if="group.fromBuffer"
          class="ws-buffer-dot"
          title="该结果包含未保存的改动"
        />
        <span class="ws-count">{{ group.matchCount }}</span>
      </button>

      <div v-if="!group.collapsed" class="ws-rows">
        <button
          v-for="row in group.rows"
          :key="row.key"
          type="button"
          class="ws-row"
          :class="{ 'is-active': row.active }"
          @click="
            emit('select', {
              path: group.path,
              line: row.line,
              column: row.match.column,
              matchLen: row.match.matchLen,
            })
          "
        >
          <span class="ws-line-no">{{ row.line }}</span>
          <span class="ws-line-text">{{ row.before }}<mark class="ws-hit">{{ row.hit }}</mark>{{ row.after }}</span>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ws-results {
  padding: 4px 0 8px;
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system, 'PingFang SC',
    'Microsoft YaHei', sans-serif;
}

.ws-group + .ws-group {
  margin-top: 2px;
}

.ws-group-header {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 4px;
  padding: 4px 8px;
  text-align: left;
  font-size: 12px;
  color: var(--text-color);
  background: transparent;
  border: none;
  cursor: pointer;
  border-radius: 4px;
}

.ws-group-header:hover {
  background: var(--hover-bg);
}

.ws-chevron {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: var(--muted-color);
  transition: transform 0.12s ease;
}

.ws-chevron.is-collapsed {
  transform: rotate(-90deg);
}

.ws-file-name {
  flex-shrink: 0;
  font-weight: 600;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ws-file-dir {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted-color);
  font-size: 11px;
}

.ws-buffer-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--btn-primary-bg, #2563eb);
}

.ws-count {
  flex-shrink: 0;
  min-width: 16px;
  padding: 0 4px;
  font-size: 10px;
  line-height: 15px;
  text-align: center;
  border-radius: 7px;
  color: var(--muted-color);
  background: var(--hover-bg);
}

.ws-rows {
  display: flex;
  flex-direction: column;
}

.ws-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  width: 100%;
  padding: 3px 8px 3px 18px;
  text-align: left;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-color);
  background: transparent;
  border: none;
  cursor: pointer;
  border-radius: 4px;
}

.ws-row:hover {
  background: var(--hover-bg);
}

.ws-row.is-active {
  background: var(--active-bg);
}

.ws-line-no {
  flex-shrink: 0;
  min-width: 26px;
  text-align: right;
  font-family: var(--font-mono), ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.5px;
  color: var(--muted-color);
}

.ws-line-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ws-hit {
  padding: 0 1px;
  border-radius: 2px;
  color: inherit;
  background: var(--search-hit-bg, rgba(250, 204, 21, 0.38));
}
</style>
