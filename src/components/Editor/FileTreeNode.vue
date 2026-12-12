<script setup lang="ts">
import { computed } from 'vue';
import type { TreeNode } from '../../composables/useWorkspaceSession';
import {
  clearTreeEntryDragData,
  setTreeEntryDragData,
  type TreeEntryKind,
} from './tiptap/tree-entry-drag';
import appIcon from '../../assets/app-icon.png';

const props = withDefaults(
  defineProps<{
    node: TreeNode;
    currentFilePath: string | null;
    depth?: number;
    showToggle?: boolean;
  }>(),
  {
    depth: 0,
    showToggle: true,
  },
);

const emit = defineEmits<{
  (e: 'select', node: TreeNode, event: MouseEvent): void;
  (e: 'context-menu', event: MouseEvent, node: TreeNode): void;
}>();

const rowStyle = computed(() => {
  return {
    paddingLeft: `${props.depth * 14 + 8}px`,
  };
});

const rowClasses = computed(() =>
  props.node.path === props.currentFilePath
    ? 'bg-blue-50 text-blue-600 dark:bg-[var(--active-bg)] dark:text-[var(--text-secondary)] font-medium'
    : 'text-gray-600 hover:bg-gray-100 dark:text-[var(--muted-color)] dark:hover:bg-[var(--sidebar-hover)]',
);

const icon = computed(() => {
  if (props.node.is_dir) return props.node.expanded ? '📂' : '📁';
  if (props.node.is_md) return '📝';
  if (props.node.is_image) return '🖼️';
  if (props.node.is_code) return '💻';
  return '📄';
});

/** 拖拽载荷里的条目类型，供落点决定「插图 / 插 wikilink / 移动」。 */
function entryKind(node: TreeNode): TreeEntryKind {
  if (node.is_dir) return 'directory';
  if (node.is_image) return 'image';
  if (node.is_md) return 'markdown';
  if (node.is_txt) return 'text';
  return 'code';
}

function handleDragStart(event: DragEvent) {
  setTreeEntryDragData(event, { path: props.node.path, kind: entryKind(props.node) });
}

function handleDragEnd() {
  clearTreeEntryDragData();
}
</script>

<template>
  <div
    class="file-tree-node flex items-center py-1 pr-2 cursor-pointer transition-colors"
    :class="rowClasses"
    :style="rowStyle"
    :draggable="!node.is_dir"
    @click="emit('select', node, $event)"
    @contextmenu.prevent="emit('context-menu', $event, node)"
    @dragstart="handleDragStart"
    @dragend="handleDragEnd"
  >
    <span
      v-if="showToggle"
      class="w-3 flex-shrink-0 text-center mr-0.5 text-xs text-gray-400"
    >
      <template v-if="node.is_dir">{{ node.expanded ? '▾' : '▸' }}</template>
    </span>
    <span
      class="mr-1.5 flex-shrink-0 flex items-center justify-center w-4 h-4"
      :class="node.is_md ? 'bg-gray-700 rounded' : ''"
    >
      <img
        v-if="node.is_md"
        :src="appIcon"
        alt="markdown"
        class="w-3 h-3 object-contain"
        draggable="false"
      />
      <template v-else>{{ icon }}</template>
    </span>
    <span class="truncate">{{ node.name }}</span>
  </div>
</template>

<style scoped>
/* 排版与阅读：目录树节点使用全局字体 / 字号 / 行高；
   变量缺失时回退到原 Tailwind text-sm 对应的 14px / 1.5。*/
.file-tree-node {
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system,
    'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: var(--mk-font-size, 14px);
  line-height: var(--mk-line-height, 1.5);
}
</style>
