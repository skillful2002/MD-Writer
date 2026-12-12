<template>
  <div 
    class="h-6 flex items-center px-4 text-[11px] justify-between select-none border-t transition-colors"
    style="background-color: var(--sidebar-bg); color: var(--text-color); border-color: var(--border-color); opacity: 0.8;"
  >
    <div class="flex items-center space-x-4">
      <div class="flex items-center space-x-1">
        <span>行 {{ cursor.line }}, 列 {{ cursor.col }}</span>
      </div>
      <div v-if="selectionText" class="text-blue-500 font-medium">
        已选中 {{ selectionText.length }} 字
      </div>
    </div>

    <div class="flex items-center space-x-4">
      <!-- 图片粘贴警告 -->
      <div v-if="imagePasteWarning" class="text-orange-500 font-medium">
        ⚠️ {{ imagePasteWarning }}
      </div>
      <div v-else-if="externalFileWarning" class="text-amber-500 font-medium">
        {{ externalFileWarning }}
      </div>
      <div
        v-else-if="sessionWarning"
        class="text-amber-500 font-medium cursor-default"
        :title="sessionWarning"
      >
        ⚠️ {{ sessionWarning }}
      </div>
      <template v-else>
        <span>{{ wordCount }} 字</span>
        <span>预计阅读 {{ readingTime }} 分钟</span>
        <!-- 自动保存提示 -->
        <div v-if="autoSaveStatus" class="text-green-500 font-medium">
          {{ autoSaveStatus.message }}
        </div>
        <!-- 保存状态 -->
        <div v-else class="flex items-center space-x-1">
          <span :class="fileStore.currentFile.isDirty ? 'text-orange-500' : 'text-green-500'">
            ●
          </span>
          <span>{{ fileStore.currentFile.isDirty ? '未保存' : '已保存' }}</span>
        </div>
      </template>
      <div v-if="aiTokensLabel" class="flex items-center space-x-1" title="今日 AI token 用量（本地统计）">
        <span>✨</span>
        <span>{{ aiTokensLabel }}</span>
      </div>
      <button
        v-if="hasUpdate"
        type="button"
        class="update-badge"
        :title="`发现新版本 v${updateInfo?.latestVersion}，点击查看详情`"
        @click="emit('open-about')"
      >
        <span class="update-dot"></span>
        <span>新版本 v{{ updateInfo?.latestVersion }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useFileStore } from '../../stores/file';
import { useUpdateChecker } from '../../composables/useUpdateChecker';
import type { AutoSaveStatus } from '../../composables/useDocumentSession';

const props = defineProps<{
  wordCount: number;
  cursor: { line: number; col: number };
  selectionText: string;
  autoSaveStatus?: AutoSaveStatus | null;
  imagePasteWarning?: string | null;
  externalFileWarning?: string | null;
  sessionWarning?: string | null;
  aiTodayTokens?: number;
}>();

const emit = defineEmits<{
  (e: 'open-about'): void;
}>();

const fileStore = useFileStore();
const { hasUpdate, info: updateInfo } = useUpdateChecker();

const readingTime = computed(() => {
  return Math.max(1, Math.ceil(props.wordCount / 400));
});

/** 今日 AI token 的短格式（0 时不显示）。 */
const aiTokensLabel = computed(() => {
  const value = props.aiTodayTokens ?? 0;
  if (value <= 0) {
    return null;
  }
  if (value >= 1000) {
    return `AI ${(value / 1000).toFixed(1)}k tokens`;
  }
  return `AI ${value} tokens`;
});
</script>

<style scoped>
.update-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 16px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 500;
  color: var(--primary-color);
  background-color: rgba(99, 102, 241, 0.12);
  border: none;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 0.15s;
}

.update-badge:hover {
  background-color: rgba(99, 102, 241, 0.22);
}

.update-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: #ef4444;
  animation: update-pulse 1.8s ease-out infinite;
}

@keyframes update-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.5);
  }
  70% {
    box-shadow: 0 0 0 4px rgba(239, 68, 68, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(239, 68, 68, 0);
  }
}
</style>
