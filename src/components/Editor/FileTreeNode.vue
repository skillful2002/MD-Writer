<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TreeNode } from '../../composables/useWorkspaceSession';
import {
  canMoveInto,
  clearTreeEntryDragData,
  isTreeEntryDrag,
  peekTreeEntry,
  resolveDropTargetDir,
  setTreeEntryDragData,
  takeTreeEntry,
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
  (e: 'move-entry', sourcePath: string, targetDir: string): void;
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
  dropActive.value = false;
}

/** 当前行是否是可接收拖放的落点（高亮 + 允许 drop 的唯一判据）。 */
const dropActive = ref(false);

/**
 * 这一行代表的「目标目录」：目录行 → 它自己；文件行 → 它所在的文件夹
 * （否则整个列表只有目录行能落，瞄准成本太高）。
 */
const dropTargetDir = computed(() =>
  resolveDropTargetDir({ path: props.node.path, is_dir: props.node.is_dir }),
);

function isDropTarget(event: DragEvent): boolean {
  if (!isTreeEntryDrag(event)) return false;
  const entry = peekTreeEntry();
  if (!entry) return false;
  const targetDir = dropTargetDir.value;
  if (!targetDir) return false;
  return canMoveInto(entry, targetDir);
}

function handleDragOver(event: DragEvent) {
  if (!isTreeEntryDrag(event)) return;
  // 文件树拖拽必须在本行吃完事件：漏给父级会落到「空白区 = 移回根目录」的落点上，
  // 把「拖到不能放的目录上」误判成「移回根目录」。
  event.preventDefault();
  event.stopPropagation();
  const allowed = isDropTarget(event);
  if (event.dataTransfer) event.dataTransfer.dropEffect = allowed ? 'move' : 'none';
  dropActive.value = allowed;
}

function handleDragLeave(event: DragEvent) {
  // 行内有子元素，指针在 span 之间移动也会触发 dragleave，需判断是否真的离开了整行
  const next = event.relatedTarget as Node | null;
  if (!next || !(event.currentTarget as HTMLElement | null)?.contains(next)) {
    dropActive.value = false;
  }
}

function handleDrop(event: DragEvent) {
  if (!isTreeEntryDrag(event)) return;
  // 同样是「行内优先」：非法落点就地吃掉，不交给根区域
  event.preventDefault();
  event.stopPropagation();
  dropActive.value = false;

  if (!isDropTarget(event)) return;
  const targetDir = dropTargetDir.value;
  if (!targetDir) return;

  const entry = takeTreeEntry();
  if (!entry) return;
  emit('move-entry', entry.path, targetDir);
}
</script>

<template>
  <div
    class="file-tree-node flex items-center py-1 pr-2 cursor-pointer transition-colors"
    :class="[rowClasses, { 'is-drop-target': dropActive }]"
    :style="rowStyle"
    :draggable="!node.is_dir"
    @click="emit('select', node, $event)"
    @contextmenu.prevent="emit('context-menu', $event, node)"
    @dragstart="handleDragStart"
    @dragend="handleDragEnd"
    @dragover="handleDragOver"
    @dragenter="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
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

/* 拖动文件悬停在目录行上：整行描边高亮，提示「松手就放进这里」 */
.file-tree-node.is-drop-target {
  background: var(--active-bg, rgba(59, 130, 246, 0.12));
  box-shadow: inset 0 0 0 1px var(--accent-color, #3b82f6);
  border-radius: 4px;
}
</style>
