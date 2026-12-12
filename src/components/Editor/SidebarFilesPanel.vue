<script setup lang="ts">
import { ref } from 'vue';
import type { TreeNode } from '../../composables/useWorkspaceSession';
import type { RecentFile, RecentFolder } from '../../services/tauri/history-store';
import { canMoveInto, isTreeEntryDrag, peekTreeEntry, takeTreeEntry } from './tiptap/tree-entry-drag';
import FileTreePanel from './FileTreePanel.vue';
import FileTreeSearchResults from './FileTreeSearchResults.vue';

const props = defineProps<{
  rootFolder: string | null;
  rootFolderName: string;
  searchQuery: string;
  searchResults: TreeNode[];
  flatTree: Array<{ node: TreeNode; depth: number }>;
  currentFilePath: string | null;
  recentFolders: RecentFolder[];
  recentFiles: RecentFile[];
}>();

const emit = defineEmits<{
  (e: 'update-search-query', value: string): void;
  (e: 'open-folder'): void;
  (e: 'open-recent', path: string): void;
  (e: 'open-recent-file', path: string): void;
  (e: 'select-node', node: TreeNode, event?: MouseEvent): void;
  (e: 'context-menu', event: MouseEvent, node: TreeNode): void;
  (e: 'move-entry', sourcePath: string, targetDir: string): void;
  (e: 'new-markdown'): void;
  (e: 'folder-menu', event: MouseEvent): void;
}>();

/** 列表空白区域是否处于可放置状态（高亮用）。 */
const rootDropActive = ref(false);

/**
 * 列表空白区域 = 移回工作区根目录。
 *
 * 节点行会自己吃掉带节点语义的拖拽事件（含非法落点），所以能冒泡到这里的一定是
 * 空白处；搜索结果是扁平视图，不参与拖放，避免误把文件搬回根目录。
 */
function resolveRootDropTarget(): string | null {
  if (!props.rootFolder || props.searchQuery) return null;
  const entry = peekTreeEntry();
  if (!entry) return null;
  return canMoveInto(entry, props.rootFolder) ? props.rootFolder : null;
}

function handleRootDragOver(event: DragEvent) {
  if (!isTreeEntryDrag(event)) return;
  event.preventDefault();
  const target = resolveRootDropTarget();
  if (event.dataTransfer) event.dataTransfer.dropEffect = target ? 'move' : 'none';
  rootDropActive.value = !!target;
}

function handleRootDragLeave(event: DragEvent) {
  const next = event.relatedTarget as Node | null;
  if (!next || !(event.currentTarget as HTMLElement | null)?.contains(next)) {
    rootDropActive.value = false;
  }
}

function handleRootDrop(event: DragEvent) {
  if (!isTreeEntryDrag(event)) return;
  rootDropActive.value = false;
  const target = resolveRootDropTarget();
  if (!target) return;
  event.preventDefault();
  const entry = takeTreeEntry();
  if (!entry) return;
  emit('move-entry', entry.path, target);
}
</script>

<template>
  <div class="sidebar-files-panel flex-1 flex flex-col overflow-hidden">
    <div v-if="!rootFolder" class="flex-1 overflow-y-auto p-3">
      <template v-if="recentFolders.length || recentFiles.length">
        <button
          class="block mb-3 text-blue-500 hover:underline text-xs px-1"
          @click="emit('open-folder')"
        >
          打开其他文件夹…
        </button>
        <template v-if="recentFolders.length">
          <div class="text-[11px] text-gray-400 mb-1 px-1 dark:text-[var(--muted-color)]">最近打开的文件夹</div>
          <button
            v-for="folder in recentFolders"
            :key="folder.path"
            class="sidebar-tree-item w-full flex items-center text-left px-2 py-1.5 rounded-md text-gray-600 hover:bg-blue-50 hover:text-blue-600 dark:text-[var(--muted-color)] dark:hover:bg-[var(--active-bg)] dark:hover:text-[var(--text-color)] transition-colors"
            :title="folder.path"
            @click="emit('open-recent', folder.path)"
          >
            <span class="mr-1.5 flex-shrink-0">📁</span>
            <span class="truncate">{{ folder.name }}</span>
          </button>
        </template>

        <template v-if="recentFiles.length">
          <div class="text-[11px] text-gray-400 mt-4 mb-1 px-1 dark:text-[var(--muted-color)]">最近打开的文件</div>
          <button
            v-for="file in recentFiles"
            :key="file.path"
            class="sidebar-tree-item w-full flex items-center text-left px-2 py-1.5 rounded-md text-gray-600 hover:bg-blue-50 hover:text-blue-600 dark:text-[var(--muted-color)] dark:hover:bg-[var(--active-bg)] dark:hover:text-[var(--text-color)] transition-colors"
            :title="file.path"
            @click="emit('open-recent-file', file.path)"
          >
            <span class="mr-1.5 flex-shrink-0">📄</span>
            <span class="truncate">{{ file.name }}</span>
          </button>
        </template>
      </template>
      <div v-else class="p-4 text-xs text-gray-400 italic">
        请打开文件夹以查看文件列表
        <button class="block mt-2 text-blue-500 hover:underline" @click="emit('open-folder')">
          打开文件夹
        </button>
      </div>
    </div>
    <template v-else>
      <div class="flex-shrink-0 px-3 py-2 border-b" style="border-color: var(--border-color)">
        <div class="relative">
          <input
            :value="searchQuery"
            type="text"
            placeholder="搜索文件..."
            class="w-full px-2 py-1 pr-7 text-xs rounded focus:outline-none"
            style="
              background: var(--bg-color);
              border: 1px solid var(--border-color);
              color: var(--text-color);
            "
            @input="emit('update-search-query', ($event.target as HTMLInputElement).value)"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="sidebar-search-clear absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center justify-center w-4 h-4 rounded-full"
            title="清除搜索"
            aria-label="清除搜索"
            @mousedown.prevent
            @click="emit('update-search-query', '')"
          >
            <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      </div>

      <div
        class="flex-1 overflow-y-auto py-1"
        :class="{ 'is-root-drop-target': rootDropActive }"
        @dragover="handleRootDragOver"
        @dragleave="handleRootDragLeave"
        @drop="handleRootDrop"
      >
        <FileTreeSearchResults
          v-if="searchQuery"
          :nodes="searchResults"
          :current-file-path="currentFilePath"
          @select="(node, event) => emit('select-node', node, event)"
          @context-menu="(event, node) => emit('context-menu', event, node)"
        />

        <FileTreePanel
          v-else
          :items="flatTree"
          :current-file-path="currentFilePath"
          @select="(node, event) => emit('select-node', node, event)"
          @context-menu="(event, node) => emit('context-menu', event, node)"
          @move-entry="(source, target) => emit('move-entry', source, target)"
        />
      </div>
    </template>

    <div
      v-if="rootFolder"
      class="flex-shrink-0 border-t px-2 py-1.5"
      style="border-color: var(--border-color); background: var(--sidebar-bg)"
    >
      <div class="flex items-center justify-between">
        <button
          class="flex items-center text-xs text-gray-400 truncate flex-1 text-left hover:text-blue-500 transition-colors"
          :title="`当前文件夹：${rootFolder}\n点击以关闭此文件夹`"
          @click="emit('folder-menu', $event)"
        >
          <span class="mr-1 flex-shrink-0">📁</span>
          <span class="truncate">{{ rootFolderName }}</span>
        </button>
        <button
          class="ml-2 flex-shrink-0 text-gray-400 hover:text-blue-500 transition-colors"
          title="新建 Markdown 文件"
          @click="emit('new-markdown')"
        >
          <svg
            class="w-4 h-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 排版与阅读：目录树面板整体继承全局字体 / 字号 / 行高；变量缺失时回退原值。 */
.sidebar-files-panel {
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system,
    'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: var(--mk-font-size, 14px);
  line-height: var(--mk-line-height, 1.5);
}

.sidebar-tree-item {
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system,
    'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: var(--mk-font-size, 14px);
  line-height: var(--mk-line-height, 1.5);
}

.sidebar-search-clear {
  color: var(--muted-color);
}

.sidebar-search-clear:hover {
  color: var(--text-color);
}

/* 拖到列表空白处：整块描边，提示「松手就移回根目录」 */
.is-root-drop-target {
  box-shadow: inset 0 0 0 1px var(--accent-color, #3b82f6);
  background: var(--active-bg, rgba(59, 130, 246, 0.06));
  border-radius: 4px;
}
</style>
