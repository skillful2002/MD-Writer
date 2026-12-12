import { defineStore } from 'pinia';
import { useTabsStore } from './tabs';

/**
 * 活动标签的投影层（多标签改造的第一步）。
 *
 * 历史背景：改造前这里是单文档真相源；现在真相源是 `stores/tabs.ts`。
 * 为了不改动编辑器、AI、导出等几十处调用点，本 store 保留原有 API，
 * 但所有读写都委托给「活动标签」。
 *
 * 约定：
 * - `currentFile` 返回活动标签对象本身（而非副本），因此调用方对
 *   `currentFile.path` / `currentFile.encoding` 这类字段的直接赋值仍会落到标签上。
 *   新代码请优先用 `tabs.resolvePath` / `tabs.markEncodingResolved`。
 * - `reset()` 只重置活动标签，不再清空“全局文档”。
 * - `isLoading` 仍是全局状态（跨标签读盘聚合）。
 */

export interface FileState {
  path: string | null;
  content: string;
  isDirty: boolean;
  lastModifiedTime: number | null;
  /** 代码文件的 lowlight 语言 id；null 表示非代码文件或降级为纯文本 */
  language: string | null;
  /** 文件实际编码(如 "utf-8" / "gb18030")；保存时按此编码回写，避免改变原文件编码 */
  encoding: string;
  /** 当前文件是否已就"保存编码"做过选择；每个文件只询问一次，随文件重置 */
  encodingResolved: boolean;
}

interface FileStoreState {
  isLoading: boolean;
}

export const useFileStore = defineStore('file', {
  state: (): FileStoreState => ({
    isLoading: false,
  }),

  getters: {
    /** 活动标签的文档状态（返回标签对象本身，字段可直接赋值）。 */
    currentFile(): FileState {
      const tabsStore = useTabsStore();
      const tab =
        tabsStore.tabs.find((item) => item.id === tabsStore.activeTabId) ?? tabsStore.tabs[0];
      return tab!;
    },

    hasUserEdit(): boolean {
      return useTabsStore().activeTab.hasUserEdit;
    },

    /** 未命名（新建）文档首次保存时建议默认定位的目录（按标签独立）。 */
    suggestedDir(): string | null {
      return useTabsStore().activeTab.suggestedDir;
    },
  },

  actions: {
    setLoading(loading: boolean) {
      this.isLoading = loading;
    },

    setContent(content: string) {
      const tabsStore = useTabsStore();
      tabsStore.updateContent(tabsStore.activeTabId, content);
    },

    /** 用户编辑操作时调用 */
    markUserEdit() {
      const tabsStore = useTabsStore();
      tabsStore.markUserEdit(tabsStore.activeTabId);
    },

    /**
     * 用整份文档替换活动标签（打开文件、外部重载）。
     * 另存为后也应走这里，让 baseline 与新内容对齐。
     */
    setFile(
      content: string,
      path: string | null,
      lastModifiedTime: number | null = null,
      language: string | null = null,
      encoding: string = 'utf-8',
      encodingResolved: boolean = true,
    ) {
      const tabsStore = useTabsStore();
      tabsStore.replaceDocument(tabsStore.activeTabId, {
        content,
        path,
        lastModifiedTime,
        language,
        encoding,
        encodingResolved,
      });
    },

    /**
     * 同步内容基准：编辑器挂载后把「序列化结果」写回，避免
     * parser/serializer 归一化差异让文档一打开就是脏的。
     */
    setBaseline(content: string) {
      const tabsStore = useTabsStore();
      tabsStore.setBaseline(tabsStore.activeTabId, content);
    },

    markSaved(lastModifiedTime: number | null = null) {
      const tabsStore = useTabsStore();
      tabsStore.markSaved(tabsStore.activeTabId, lastModifiedTime);
    },

    /** 重置活动标签为空白未命名缓冲。 */
    reset() {
      const tabsStore = useTabsStore();
      tabsStore.resetTab(tabsStore.activeTabId);
    },

    setSuggestedDir(dir: string | null) {
      const tabsStore = useTabsStore();
      tabsStore.setSuggestedDir(tabsStore.activeTabId, dir);
    },

    /** 切换活动标签（其他模块按 id 激活时用）。 */
    activate(id: string) {
      useTabsStore().activate(id);
    },
  },
});
