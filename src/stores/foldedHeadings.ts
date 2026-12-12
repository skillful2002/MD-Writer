import { defineStore } from 'pinia';
import {
  getFoldedHeadings,
  setFoldedHeadings as persistFoldedHeadings,
} from '../services/tauri/history-store';

/**
 * 标题折叠状态存储（按文档路径隔离）。
 *
 * 打开文档时编辑器同步读取 `getKeys(path)` 作为初始折叠集合；用户折叠/展开后
 * 通过 `setKeys(path, keys)` 写回。写盘做 300ms 防抖，避免连续点击产生多次 IO。
 * 未保存的新文档（path 为空）不持久化。
 */
export const useFoldedHeadingsStore = defineStore('foldedHeadings', {
  state: () => ({
    map: {} as Record<string, string[]>,
    isLoaded: false,
  }),

  actions: {
    async load() {
      try {
        this.map = await getFoldedHeadings();
      } catch (error) {
        console.error('[FoldedHeadings] 加载折叠状态失败:', error);
        this.map = {};
      }
      this.isLoaded = true;
    },

    getKeys(path: string | null): string[] {
      if (!path) return [];
      return this.map[path] ?? [];
    },

    setKeys(path: string | null, keys: string[]) {
      if (!path) return;
      // 内存镜像立即更新，保证同一会话内切换文档再切回来能读到最新状态。
      if (keys.length === 0) {
        delete this.map[path];
      } else {
        this.map[path] = [...keys];
      }
      schedulePersist(path, keys);
    },

    /**
     * 路径变更（另存为、重命名）时把折叠状态迁到新路径。
     * 只改内存并排一次写盘：旧键删除、新键写入，避免留下孤儿记录。
     */
    migratePath(from: string | null, to: string | null) {
      if (!from || !to || from === to) return;
      const keys = this.map[from];
      if (!keys) return;
      delete this.map[from];
      this.map[to] = [...keys];
      schedulePersist(from, []);
      schedulePersist(to, keys);
    },
  },
});

// 防抖写盘：按路径分桶，互不影响。
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function schedulePersist(path: string, keys: string[]) {
  const existing = pendingTimers.get(path);
  if (existing) clearTimeout(existing);
  pendingTimers.set(
    path,
    setTimeout(() => {
      pendingTimers.delete(path);
      void persistFoldedHeadings(path, keys).catch((error) => {
        console.error('[FoldedHeadings] 持久化折叠状态失败:', error);
      });
    }, 300),
  );
}
