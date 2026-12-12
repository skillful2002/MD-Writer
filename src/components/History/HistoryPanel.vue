<script setup lang="ts">
/**
 * 文档历史面板。
 *
 * 校验状态是**惰性**的：列表只读目录元信息（文件名 / 大小 / mtime），
 * 不读快照正文、不重算摘要，所以打开面板永远不会因为几十份大文件而卡住。
 * 用户点「预览」或「恢复」时才真正校验 SHA-256，失败该项转「已损坏」并被禁用。
 */
import { computed, ref, watch } from 'vue';
import { confirm, message } from '../../services/tauri/dialog';
import {
  clearDocumentHistory,
  deleteDocumentHistory,
  listDocumentHistory,
  readDocumentHistory,
  restoreDocumentHistory,
  type DocumentHistoryEntry,
} from '../../services/tauri/history';
import { useTabsStore } from '../../stores/tabs';
import HistoryDiffView from './HistoryDiffView.vue';

const visible = defineModel<boolean>('open', { required: true });

const props = defineProps<{
  /** 当前文档路径；为空时面板只显示空态提示。 */
  path: string | null;
  /** 覆盖恢复后由外层重新读盘（标签 id + 路径），返回是否成功。 */
  reloadTab: (tabId: string, path: string) => Promise<boolean>;
}>();

const tabsStore = useTabsStore();

type VerifyState = 'unchecked' | 'verified' | 'corrupt';

const entries = ref<DocumentHistoryEntry[]>([]);
const verifyStates = ref<Record<string, VerifyState>>({});
const selectedId = ref<string | null>(null);
const preview = ref<{ content: string; encoding: string } | null>(null);
const loading = ref(false);
const busy = ref(false);
const statusText = ref<string | null>(null);

/**
 * 预览 / 对比两种只读视图。默认对比：选中历史版本后直接进并排视图，
 * 当前内容在那一刻快照成字符串，之后继续编辑不会让对比结果跳动。
 */
const viewMode = ref<'preview' | 'diff'>('diff');
const diffOldText = ref<string | null>(null);
const diffNewText = ref<string | null>(null);
const diffEntryId = ref<string | null>(null);

const activeTab = computed(() => tabsStore.tabs.find((tab) => tab.path === props.path) ?? null);
const canOperate = computed(() => Boolean(props.path) && !busy.value && !loading.value);
const selectedEntry = computed(
  () => entries.value.find((entry) => entry.id === selectedId.value) ?? null,
);
const canCompare = computed(() =>
  Boolean(props.path) && Boolean(selectedEntry.value) && Boolean(activeTab.value) && !busy.value && !loading.value,
);

function formatTime(ms: number): string {
  if (!ms) return '时间未知';
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function stateOf(id: string): VerifyState {
  return verifyStates.value[id] ?? 'unchecked';
}

function stateLabel(id: string): string {
  const state = stateOf(id);
  if (state === 'corrupt') return '已损坏';
  if (state === 'verified') return '已校验';
  return '未校验';
}

async function refresh() {
  if (!props.path) {
    entries.value = [];
    return;
  }
  loading.value = true;
  statusText.value = null;
  try {
    entries.value = await listDocumentHistory(props.path);
    // 重新列举后丢掉已不存在的条目的校验状态
    const alive = new Set(entries.value.map((entry) => entry.id));
    verifyStates.value = Object.fromEntries(
      Object.entries(verifyStates.value).filter(([id]) => alive.has(id)),
    );
    if (selectedId.value && !alive.has(selectedId.value)) {
      selectedId.value = null;
      preview.value = null;
    }
  } catch (error) {
    entries.value = [];
    statusText.value = `读取历史版本失败：${String(error)}`;
  } finally {
    loading.value = false;
  }
}

/** 回到默认对比档并丢弃快照，避免把上一份对比结果错配到新选中的条目上。 */
function resetDiffView() {
  viewMode.value = 'diff';
  diffOldText.value = null;
  diffNewText.value = null;
  diffEntryId.value = null;
}

/** 用已读到的历史文本与当前编辑器内容组装对比快照。 */
function activateCompare(oldText: string) {
  const tab = activeTab.value;
  if (!tab) {
    // 文档已关闭时没有可比对象，退回纯文本预览。
    viewMode.value = 'preview';
    return;
  }
  diffOldText.value = oldText;
  diffNewText.value = tab.content;
  diffEntryId.value = selectedId.value;
  viewMode.value = 'diff';
}

async function selectEntry(entry: DocumentHistoryEntry) {
  if (!props.path) return;
  resetDiffView();
  selectedId.value = entry.id;
  preview.value = null;
  if (stateOf(entry.id) === 'corrupt') return;

  busy.value = true;
  try {
    const result = await readDocumentHistory(props.path, entry.id);
    verifyStates.value[entry.id] = 'verified';
    preview.value = { content: result.content, encoding: result.encoding };
    // 默认进对比：历史文本刚读过，直接复用，不再二次读盘。
    activateCompare(result.content);
  } catch (error) {
    verifyStates.value[entry.id] = 'corrupt';
    preview.value = null;
    await message(String(error), { title: '版本已损坏', kind: 'error' });
  } finally {
    busy.value = false;
  }
}

/**
 * 打开并排对比：左栏历史版本，右栏**点击这一刻的**编辑器内容。
 *
 * 右栏取 `activeTab.content`（内存内容，可能含未保存修改），而不是磁盘内容——
 * 「看清我将要覆盖什么」正是未保存内容参与对比才有意义。快照成字符串后，
 * 对比期间继续编辑不会让视图跳动，重新点「对比」才会刷新。
 */
async function startCompare() {
  const entry = selectedEntry.value;
  const tab = activeTab.value;
  if (!props.path || !entry || !tab) return;

  if (stateOf(entry.id) === 'corrupt') {
    await message('该版本已损坏，无法对比。', { title: '版本已损坏', kind: 'error' });
    return;
  }

  busy.value = true;
  try {
    // selectEntry 已读过正文时直接复用，避免重复读盘与二次校验。
    let oldText = diffEntryId.value === entry.id ? diffOldText.value : null;
    if (oldText === null) oldText = preview.value?.content ?? null;
    if (oldText === null) {
      const result = await readDocumentHistory(props.path, entry.id);
      verifyStates.value[entry.id] = 'verified';
      preview.value = { content: result.content, encoding: result.encoding };
      oldText = result.content;
    }

    activateCompare(oldText);
  } catch (error) {
    verifyStates.value[entry.id] = 'corrupt';
    await message(String(error), { title: '版本已损坏', kind: 'error' });
  } finally {
    busy.value = false;
  }
}

async function restoreAsCopy(entry: DocumentHistoryEntry) {
  if (!props.path) return;
  busy.value = true;
  try {
    const result = await restoreDocumentHistory(props.path, entry.id, 'saveAs');
    verifyStates.value[entry.id] = 'verified';
    await message(`已恢复到新文件：${result.path}`, { title: '恢复完成', kind: 'info' });
  } catch (error) {
    verifyStates.value[entry.id] = 'corrupt';
    await message(String(error), { title: '恢复失败', kind: 'error' });
  } finally {
    busy.value = false;
  }
}

async function restoreOverwrite(entry: DocumentHistoryEntry) {
  if (!props.path) return;
  const tab = activeTab.value;
  const confirmed = await confirm(
    tab
      ? '将用所选历史版本覆盖当前文档，当前内容会先进入历史。确定继续？'
      : '将用所选历史版本覆盖磁盘上的当前文档，当前内容会先进入历史。确定继续？',
    {
      title: '覆盖当前文档',
      kind: 'warning',
      okLabel: '覆盖',
      cancelLabel: '取消',
    },
  );
  if (!confirmed) return;

  busy.value = true;
  try {
    const result = await restoreDocumentHistory(props.path, entry.id, 'overwrite', undefined, true);
    verifyStates.value[entry.id] = 'verified';

    if (tab) {
      // 重新读盘：内容、mtime、编码、基线一起更新；然后清空撤销栈，
      // 否则用户按一次 Cmd/Ctrl+Z 就退回恢复前的版本。
      await props.reloadTab(tab.id, props.path);
      tabsStore.requestHistoryReset(tab.id);
    }

    statusText.value = `已恢复到 ${formatTime(result.lastModifiedMs)} 的版本`;
    // 内容已经变了，旧的对比快照全部失效。
    resetDiffView();
    await refresh();
  } catch (error) {
    await message(String(error), { title: '恢复失败', kind: 'error' });
  } finally {
    busy.value = false;
  }
}

async function removeEntry(entry: DocumentHistoryEntry) {
  if (!props.path) return;
  const confirmed = await confirm(`删除 ${formatTime(entry.createdAtMs)} 的版本？`, {
    title: '删除历史版本',
    kind: 'warning',
    okLabel: '删除',
    cancelLabel: '取消',
  });
  if (!confirmed) return;

  busy.value = true;
  try {
    await deleteDocumentHistory(props.path, entry.id);
    if (selectedId.value === entry.id) {
      selectedId.value = null;
      preview.value = null;
      resetDiffView();
    }
    await refresh();
  } catch (error) {
    await message(String(error), { title: '删除失败', kind: 'error' });
  } finally {
    busy.value = false;
  }
}

async function clearAll() {
  if (!props.path) return;
  const confirmed = await confirm('清空当前文档的所有历史版本？此操作不可撤销。', {
    title: '清空历史版本',
    kind: 'warning',
    okLabel: '清空',
    cancelLabel: '取消',
  });
  if (!confirmed) return;

  busy.value = true;
  try {
    await clearDocumentHistory(props.path);
    selectedId.value = null;
    preview.value = null;
    verifyStates.value = {};
    resetDiffView();
    await refresh();
  } catch (error) {
    await message(String(error), { title: '清空失败', kind: 'error' });
  } finally {
    busy.value = false;
  }
}

function close() {
  visible.value = false;
}

function onOverlayClick(event: MouseEvent) {
  if (event.target === event.currentTarget) close();
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') close();
}

watch(
  () => [visible.value, props.path] as const,
  ([isOpen, path], previous) => {
    const previousPath = previous?.[1] ?? null;
    if (!isOpen) return;
    if (!previous || !previous[0] || previousPath !== path) {
      entries.value = [];
      verifyStates.value = {};
      selectedId.value = null;
      preview.value = null;
      resetDiffView();
    }
    if (path) void refresh();
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
    <Transition name="history-modal">
      <div
        v-if="visible"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm"
        tabindex="-1"
        @click="onOverlayClick"
        @keydown="onKeyDown"
      >
        <div
          class="rounded-xl shadow-2xl w-[900px] max-w-[94vw] h-[76vh] overflow-hidden flex flex-col"
          style="background-color: var(--bg-color); color: var(--text-color)"
          @click.stop
        >
          <header
            class="flex items-center justify-between px-5 py-3 border-b"
            style="border-color: var(--border-color)"
          >
            <div>
              <div class="text-[15px] font-semibold">历史版本</div>
              <div class="text-[12px] mt-0.5" style="color: var(--muted-color)">
                {{ path || '尚未打开文档' }}
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button
                class="history-btn"
                :disabled="!canOperate"
                @click="refresh"
              >
                刷新
              </button>
              <button class="history-btn" :disabled="!canOperate || entries.length === 0" @click="clearAll">
                清空
              </button>
              <button class="history-btn history-btn--ghost" @click="close">关闭</button>
            </div>
          </header>

          <div class="flex flex-1 overflow-hidden">
            <!-- 列表 -->
            <div
              class="w-[240px] shrink-0 overflow-y-auto border-r"
              style="border-color: var(--border-color); background-color: var(--bg-secondary)"
            >
              <div v-if="!path" class="p-5 text-[13px]" style="color: var(--muted-color)">
                打开一个文档后才能查看它的历史版本。
              </div>
              <div v-else-if="loading" class="p-5 text-[13px]" style="color: var(--muted-color)">
                正在读取…
              </div>
              <div v-else-if="entries.length === 0" class="p-5 text-[13px]" style="color: var(--muted-color)">
                还没有历史版本。保存过修改后，磁盘上的旧内容会自动备份到这里。
              </div>
              <ul v-else class="m-0 p-0 list-none">
                <li
                  v-for="entry in entries"
                  :key="entry.id"
                  class="history-item"
                  :class="{ 'history-item--active': entry.id === selectedId }"
                  @click="selectEntry(entry)"
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[13px] font-medium">{{ formatTime(entry.createdAtMs) }}</span>
                    <span
                      class="history-badge"
                      :class="{
                        'history-badge--ok': stateOf(entry.id) === 'verified',
                        'history-badge--bad': stateOf(entry.id) === 'corrupt',
                      }"
                    >{{ stateLabel(entry.id) }}</span>
                  </div>
                  <div class="text-[12px] mt-1" style="color: var(--muted-color)">
                    {{ formatSize(entry.size) }}
                    <span v-if="entry.digestMissing"> · 缺少校验信息</span>
                  </div>
                </li>
              </ul>
            </div>

            <!-- 预览与操作 -->
            <div class="flex-1 flex flex-col overflow-hidden">
              <div
                v-if="!selectedEntry"
                class="flex-1 flex items-center justify-center text-[13px]"
                style="color: var(--muted-color)"
              >
                {{ entries.length > 0 ? '选择左侧一个版本查看内容' : '暂无版本可预览' }}
              </div>
              <template v-else>
                <div
                  class="px-4 py-2 text-[12px] flex items-center justify-between gap-3 border-b"
                  style="border-color: var(--border-color); color: var(--muted-color)"
                >
                  <div class="flex items-center gap-3 min-w-0">
                    <div class="history-seg">
                      <button
                        class="history-seg-btn"
                        :class="{ 'history-seg-btn--active': viewMode === 'preview' }"
                        @click="viewMode = 'preview'"
                      >
                        预览
                      </button>
                      <button
                        class="history-seg-btn"
                        :class="{ 'history-seg-btn--active': viewMode === 'diff' }"
                        :disabled="!canCompare"
                        :title="canCompare ? '与当前编辑内容对比' : '请先打开该文档'"
                        @click="startCompare"
                      >
                        对比
                      </button>
                    </div>
                    <span class="truncate">
                      {{ formatTime(selectedEntry.createdAtMs) }} · {{ formatSize(selectedEntry.size) }}
                      <span v-if="preview">· 编码 {{ preview.encoding }}</span>
                    </span>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <button
                      class="history-btn"
                      :disabled="!canOperate || stateOf(selectedEntry.id) === 'corrupt'"
                      @click="restoreAsCopy(selectedEntry)"
                    >
                      另存为恢复
                    </button>
                    <button
                      class="history-btn history-btn--primary"
                      :disabled="!canOperate || stateOf(selectedEntry.id) === 'corrupt'"
                      @click="restoreOverwrite(selectedEntry)"
                    >
                      覆盖当前文档
                    </button>
                    <button
                      class="history-btn history-btn--danger"
                      :disabled="!canOperate"
                      @click="removeEntry(selectedEntry)"
                    >
                      删除
                    </button>
                  </div>
                </div>
                <HistoryDiffView
                  v-if="viewMode === 'diff' && diffOldText !== null && diffNewText !== null"
                  :old-text="diffOldText"
                  :new-text="diffNewText"
                  :old-label="`历史版本 ${formatTime(selectedEntry.createdAtMs)}`"
                  new-label="当前编辑内容（对比时快照）"
                />
                <pre
                  v-else-if="preview"
                  class="flex-1 overflow-auto m-0 px-4 py-3 text-[13px] leading-relaxed whitespace-pre-wrap break-words"
                  style="background-color: var(--bg-secondary)"
                >{{ preview.content }}</pre>
                <div
                  v-else
                  class="flex-1 flex items-center justify-center text-[13px]"
                  style="color: var(--muted-color)"
                >
                  {{ busy ? '正在校验版本…' : '该版本已损坏，无法预览与恢复' }}
                </div>
              </template>
            </div>
          </div>

          <footer
            v-if="statusText"
            class="px-5 py-2 text-[12px] border-t"
            style="border-color: var(--border-color); color: var(--muted-color)"
          >
            {{ statusText }}
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.history-modal-enter-active,
.history-modal-leave-active {
  transition: opacity 0.18s ease;
}

.history-modal-enter-from,
.history-modal-leave-to {
  opacity: 0;
}

.history-btn {
  border: 1px solid var(--border-color);
  background: var(--bg-color);
  color: var(--text-color);
  border-radius: 8px;
  padding: 4px 10px;
  font-size: 12px;
  /* 面板宽度变化时宁可挤占元信息，也不要把按钮文字折成两行。 */
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.history-btn:hover:not(:disabled) {
  background: var(--bg-secondary);
}

.history-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.history-btn--primary {
  border-color: var(--primary-color, var(--border-color));
  color: var(--primary-color, var(--text-color));
}

.history-btn--danger {
  color: var(--danger-color, #dc2626);
}

.history-btn--ghost {
  border-color: transparent;
}

/* 预览 / 对比 分段控件 */
.history-seg {
  display: inline-flex;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  flex-shrink: 0;
}

.history-seg-btn {
  border: 0;
  background: var(--bg-color);
  color: var(--muted-color);
  font-size: 12px;
  padding: 3px 10px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.history-seg-btn + .history-seg-btn {
  border-left: 1px solid var(--border-color);
}

.history-seg-btn:hover:not(:disabled) {
  background: var(--bg-secondary);
}

.history-seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.history-seg-btn--active {
  background: var(--selected-bg, var(--bg-secondary));
  color: var(--text-color);
  font-weight: 600;
}

.history-item {
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color);
  cursor: pointer;
}

.history-item:hover {
  background: var(--bg-color);
}

.history-item--active {
  background: var(--bg-color);
  box-shadow: inset 2px 0 0 var(--primary-color, var(--border-color));
}

.history-badge {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  color: var(--muted-color);
}

.history-badge--ok {
  color: var(--success-color, #16a34a);
  border-color: currentColor;
}

.history-badge--bad {
  color: var(--danger-color, #dc2626);
  border-color: currentColor;
}
</style>
