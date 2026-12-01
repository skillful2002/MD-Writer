import { computed, ref } from 'vue';
import { dirname } from '../utils/path';
import {
  aiListSessions,
  aiLoadSession,
  type AiSessionSummary,
} from '../services/tauri/ai';
import { useAiStore } from '../stores/ai';

/**
 * 把文件夹路径归一化为可比较形式：统一分隔符为 `/`，去掉末尾的斜杠。
 * 会话写入与过滤两侧都走这里，保证同一目录的比较结果一致。
 */
export function normalizeFolderPath(path: string | null | undefined): string {
  if (!path) {
    return '';
  }
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 返回当前编辑文件所在的文件夹路径（无文件时返回空字符串）。 */
export function folderOfFile(filePath: string | null | undefined): string {
  if (!filePath) {
    return '';
  }
  return normalizeFolderPath(dirname(filePath));
}

/** 仅保留 folderPath 与目标文件夹相同的会话摘要（按 updatedAt 降序）。 */
export function filterSessionsByFolder(
  sessions: AiSessionSummary[],
  folderPath: string | null | undefined,
): AiSessionSummary[] {
  const target = normalizeFolderPath(folderPath);
  if (!target) {
    return [];
  }
  return sessions
    .filter((session) => normalizeFolderPath(session.folderPath) === target)
    .slice()
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

/**
 * AI 会话历史：按「当前编辑文件所在文件夹」列出并加载会话详情。
 * 每次打开历史时重新从磁盘拉取摘要，避免遗漏其它窗口新产生的会话。
 */
export function useAiSessionHistory(currentFilePath: () => string | null) {
  const aiStore = useAiStore();
  const summaries = ref<AiSessionSummary[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);

  /** 当前编辑文件所在文件夹（归一化后）。 */
  const currentFolder = computed(() => folderOfFile(currentFilePath()));

  /** 按当前文件夹过滤后的会话列表。 */
  const folderSessions = computed(() => filterSessionsByFolder(summaries.value, currentFolder.value));

  /** 重新拉取会话摘要并过滤出当前文件夹的历史。 */
  async function load(): Promise<void> {
    error.value = null;
    if (!currentFolder.value) {
      summaries.value = [];
      return;
    }
    loading.value = true;
    try {
      summaries.value = await aiListSessions();
    } catch (e) {
      summaries.value = [];
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      loading.value = false;
    }
  }

  /** 清空当前列表缓存（切换文件夹时调用）。磁盘上的会话文件不删除，
   *  下次 load() 会按新文件夹重新拉取。 */
  function clear(): void {
    summaries.value = [];
    error.value = null;
    loading.value = false;
  }

  /**
   * 打开某条历史会话：从磁盘加载详情、放入 store 并设为活跃会话，
   * 之后在输入框继续发消息即走「迭代轮」流程（新一轮会话）。
   */
  async function openSession(sessionId: string): Promise<boolean> {
    error.value = null;
    try {
      const detail = await aiLoadSession(sessionId);
      aiStore.loadSessionIntoMemory(detail);
      aiStore.setActiveSession(detail.id);
      return true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      return false;
    }
  }

  return {
    summaries,
    folderSessions,
    currentFolder,
    loading,
    error,
    load,
    clear,
    openSession,
  };
}
