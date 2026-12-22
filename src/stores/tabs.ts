import { defineStore } from 'pinia';

/**
 * 多标签页的文档真相源。
 *
 * 设计要点（详见 docs/MULTI_TAB_DEV_PLAN.md）：
 * - `tabs` 数组顺序即标签顺序，`activeTabId` 永远指向存在的标签。
 * - 同一时刻至少保留一个标签：关掉最后一个时自动补一个空白「未命名」标签。
 * - 脏判定 = `hasUserEdit && norm(content) !== norm(baseline)`，`baseline` 是
 *   「上次保存/载入后编辑器序列化出来的内容」，避免 parser/serializer 的
 *   归一化差异造成误判（见 MarkdownEditor 挂载时的基线同步）。
 * - 本 store 不碰磁盘：读盘、保存、确认对话框都在 composable 层，
 *   这样单测可以在纯内存环境里跑完所有不变量。
 */

export interface TabOutlineItem {
  text: string;
  level: number;
  pos: number;
}

export interface TabSearchState {
  query: string;
  replace: string;
  useRegex: boolean;
  caseSensitive: boolean;
}

export type TabViewMode = 'editor' | 'image';

export interface TabViewState {
  /** 源码模式（textarea）与富文本模式互切 */
  isSourceMode: boolean;
  viewMode: TabViewMode;
  /** 图片标签的原图路径 */
  imagePath: string | null;
  /** 授权后的 asset URL（运行时生成，不进会话） */
  imagePreviewUrl: string | null;
}

export interface TabState {
  /** 稳定 id：未保存文档另存为后不变，只改 path */
  id: string;
  path: string | null;
  /** 未命名标签首次另存的默认目录（原 fileStore.suggestedDir 下沉） */
  suggestedDir: string | null;
  content: string;
  /** 上次保存/载入后的内容基准，用于精准判断脏状态 */
  baseline: string;
  isDirty: boolean;
  /** 用户是否编辑过；脏判定的必要条件，需随会话持久化 */
  hasUserEdit: boolean;
  lastModifiedTime: number | null;
  language: string | null;
  encoding: string;
  encodingResolved: boolean;
  cursor: { line: number; col: number };
  scrollTop: number;
  outline: TabOutlineItem[];
  activeOutlinePos: number | null;
  wordCount: number;
  search: TabSearchState;
  view: TabViewState;
  /** 首次挂载时光标落到指定行（之后由 setCursorLine 直接调用） */
  initialLine: number | null;
  /** 懒挂载标记：从未激活过的标签不创建编辑器实例 */
  everActivated: boolean;
  /** 读盘中，防止切换竞态覆盖内容 */
  loading: boolean;
  /** 文件已在外部/应用内被删除，缓冲区保留 */
  fileDeleted: boolean;
  /**
   * watcher 曾检测到该文件被外部修改，等待切换标签时确认是否更新。
   * 这是运行时状态，不写进会话快照。
   */
  pendingExternalChange: boolean;
  /**
   * 用户选择“不更新 / 保留当前修改”时忽略的磁盘 mtime。
   * 同一个 mtime 不重复提示；文件再次变化时仍会提示。
   */
  ignoredExternalModifiedMs: number | null;
  /**
   * 撤销栈重置令牌：历史版本「覆盖恢复」成功后自增，
   * 编辑器据此把内容灌回并清空 prosemirror-history，避免恢复后按一次撤销退回旧内容。
   */
  historyResetToken: number;
}

/** 标签打开数量上限：超出后拒绝新开，提示用户先关闭（不做静默驱逐，避免丢未保存内容）。 */
export const MAX_OPEN_TABS = 30;

/** 单标签内容快照上限：2MB */
export const MAX_TAB_SNAPSHOT_BYTES = 2 * 1024 * 1024;

/** 会话内容快照总上限：20MB */
export const MAX_TOTAL_SNAPSHOT_BYTES = 20 * 1024 * 1024;

export interface TabSessionEntry {
  id: string;
  path: string | null;
  cursor: { line: number; col: number };
  scrollTop: number;
  hasUserEdit: boolean;
  view: Pick<TabViewState, 'isSourceMode' | 'viewMode' | 'imagePath'>;
  search: TabSearchState;
  /** 仅 path 为 null 或 hasUserEdit 为真时写入 */
  snapshot?: {
    content: string;
    baseline: string;
    lastModifiedTime: number | null;
    encoding: string;
    encodingResolved: boolean;
    language: string | null;
  };
}

export interface TabSessionPayload {
  version: 1;
  activeTabId: string;
  tabs: TabSessionEntry[];
  /** 有标签因超出上限被裁掉内容快照时为 true */
  truncated: boolean;
}

interface TabStoreState {
  tabs: TabState[];
  activeTabId: string;
}

/** 规范换行与尾部空行，避免序列化器恒补 `\n` 造成脏状态抖动。 */
export function normalizeTabContent(content: string): string {
  return content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

let fallbackIdSeq = 0;

function createTabId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  fallbackIdSeq += 1;
  return `tab-${Date.now().toString(36)}-${fallbackIdSeq}`;
}

function createSearchState(): TabSearchState {
  return { query: '', replace: '', useRegex: false, caseSensitive: false };
}

function createViewState(): TabViewState {
  return { isSourceMode: false, viewMode: 'editor', imagePath: null, imagePreviewUrl: null };
}

export interface CreateTabOptions {
  path?: string | null;
  content?: string;
  baseline?: string;
  suggestedDir?: string | null;
  lastModifiedTime?: number | null;
  language?: string | null;
  encoding?: string;
  encodingResolved?: boolean;
  hasUserEdit?: boolean;
  everActivated?: boolean;
  loading?: boolean;
  fileDeleted?: boolean;
  view?: Partial<TabViewState>;
}

export function createTab(options: CreateTabOptions = {}): TabState {
  const content = options.content ?? '';
  const tab: TabState = {
    id: createTabId(),
    path: options.path ?? null,
    suggestedDir: options.suggestedDir ?? null,
    content,
    baseline: options.baseline ?? content,
    isDirty: false,
    hasUserEdit: options.hasUserEdit ?? false,
    lastModifiedTime: options.lastModifiedTime ?? null,
    language: options.language ?? null,
    encoding: options.encoding ?? 'utf-8',
    encodingResolved: options.encodingResolved ?? true,
    cursor: { line: 1, col: 1 },
    scrollTop: 0,
    outline: [],
    activeOutlinePos: null,
    wordCount: 0,
    search: createSearchState(),
    view: { ...createViewState(), ...options.view },
    initialLine: null,
    everActivated: options.everActivated ?? false,
    loading: options.loading ?? false,
    fileDeleted: options.fileDeleted ?? false,
    pendingExternalChange: false,
    ignoredExternalModifiedMs: null,
    historyResetToken: 0,
  };
  recomputeDirty(tab);
  return tab;
}

/** 脏状态重算：只有用户编辑过、且内容确实偏离基准时才算脏。 */
function recomputeDirty(tab: TabState): void {
  tab.isDirty = tab.hasUserEdit && normalizeTabContent(tab.content) !== normalizeTabContent(tab.baseline);
}

function createInitialState(): TabStoreState {
  const first = createTab();
  return { tabs: [first], activeTabId: first.id };
}

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

export const useTabsStore = defineStore('tabs', {
  state: (): TabStoreState => createInitialState(),

  getters: {
    activeTab(state): TabState {
      return state.tabs.find((tab) => tab.id === state.activeTabId) ?? state.tabs[0];
    },

    activeIndex(state): number {
      return state.tabs.findIndex((tab) => tab.id === state.activeTabId);
    },

    tabCount(state): number {
      return state.tabs.length;
    },

    dirtyTabs(state): TabState[] {
      return state.tabs.filter((tab) => tab.isDirty);
    },

    canOpenMore(state): boolean {
      return state.tabs.length < MAX_OPEN_TABS;
    },
  },

  actions: {
    /** 取标签；省略 id 时取活动标签。 */
    resolveTab(id?: string | null): TabState {
      const target = id ? this.tabs.find((tab) => tab.id === id) : this.activeTab;
      if (!target) {
        throw new Error(`[tabs] 标签不存在: ${id ?? this.activeTabId}`);
      }
      return target;
    },

    findTabByPath(path: string): TabState | undefined {
      return this.tabs.find((tab) => tab.path === path);
    },

    /**
     * 找可复用的「空白未命名」标签。
     * 打开文件时优先顶替它，避免每次都留下一个空标签（启动 / 全部关闭后很常见）；
     * 用户已经输入过内容的未命名标签不参与复用，防止误覆盖。
     */
    findReusableBlankTab(): string | null {
      const isBlank = (tab: TabState) =>
        tab.path === null && !tab.hasUserEdit && !tab.isDirty && tab.content.trim() === '';
      if (isBlank(this.activeTab)) return this.activeTabId;
      const found = this.tabs.find(isBlank);
      return found?.id ?? null;
    },

    activate(id: string): void {
      if (this.tabs.some((tab) => tab.id === id)) {
        this.activeTabId = id;
      }
    },

    activateByPath(path: string): string | null {
      const tab = this.findTabByPath(path);
      if (!tab) return null;
      this.activeTabId = tab.id;
      return tab.id;
    },

    activateByIndex(index: number): string | null {
      // index 为 1 基（对应 tab.jump1..9）
      const tab = this.tabs[index - 1];
      if (!tab) return null;
      this.activeTabId = tab.id;
      return tab.id;
    },

    activateNext(): string {
      const index = this.activeIndex;
      const next = this.tabs[(index + 1) % this.tabs.length];
      this.activeTabId = next.id;
      return next.id;
    },

    activatePrevious(): string {
      const index = this.activeIndex;
      const next = this.tabs[(index - 1 + this.tabs.length) % this.tabs.length];
      this.activeTabId = next.id;
      return next.id;
    },

    /**
     * 按路径取得（必要时创建）标签，并激活。
     * 返回 `created` 供调用方决定是否需要读盘：已存在且未脏时可由调用方刷新。
     */
    ensurePathTab(path: string): { id: string; created: boolean } {
      const existing = this.findTabByPath(path);
      if (existing) {
        this.activeTabId = existing.id;
        return { id: existing.id, created: false };
      }

      if (!this.canOpenMore) {
        return { id: '', created: false };
      }

      const tab = createTab({ path, loading: true });
      this.tabs.push(tab);
      this.activeTabId = tab.id;
      return { id: tab.id, created: true };
    },

    createUntitled(dir: string | null = null): string {
      if (!this.canOpenMore) {
        return '';
      }
      const tab = createTab({ suggestedDir: dir });
      this.tabs.push(tab);
      this.activeTabId = tab.id;
      return tab.id;
    },

    createImageTab(path: string, imageUrl: string): string {
      if (!this.canOpenMore) {
        return '';
      }
      const tab = createTab({
        path,
        view: { viewMode: 'image', imagePath: path, imagePreviewUrl: imageUrl },
      });
      this.tabs.push(tab);
      this.activeTabId = tab.id;
      return tab.id;
    },

    /** 用整份文档替换某个标签（外部重载、另存为后）。 */
    replaceDocument(
      id: string | undefined,
      document: {
        content: string;
        path: string | null;
        lastModifiedTime?: number | null;
        language?: string | null;
        encoding?: string;
        encodingResolved?: boolean;
      },
    ): void {
      const tab = this.resolveTab(id);
      tab.content = document.content;
      tab.baseline = document.content;
      tab.path = document.path;
      tab.lastModifiedTime = document.lastModifiedTime ?? null;
      tab.language = document.language ?? null;
      tab.encoding = document.encoding ?? 'utf-8';
      tab.encodingResolved = document.encodingResolved ?? true;
      tab.hasUserEdit = false;
      tab.fileDeleted = false;
      tab.loading = false;
      tab.pendingExternalChange = false;
      tab.ignoredExternalModifiedMs = null;
      recomputeDirty(tab);
    },

    updateContent(id: string | undefined, content: string): void {
      const tab = this.resolveTab(id);
      tab.content = content;
      tab.loading = false;
      recomputeDirty(tab);
    },

    /**
     * 编辑器把自己序列化出来的内容同步回标签（挂载时、外部内容灌入后）。
     *
     * 干净标签顺带把基准对齐到序列化结果，消除 parser / serializer 的归一化差异，
     * 避免一打开就误判为脏；**脏标签必须保留原基准**——否则「退出时选了不保存、
     * 下次启动从会话快照恢复出来的未保存修改」在编辑器一挂载就被判成已保存，
     * 脏标记凭空消失，内容却仍是未落盘的那份。
     */
    syncEditorContent(id: string | undefined, content: string): void {
      const tab = this.resolveTab(id);
      tab.content = content;
      tab.loading = false;
      if (!tab.hasUserEdit) {
        tab.baseline = content;
      }
      recomputeDirty(tab);
    },

    /** 编辑器挂载/保存后同步内容基准（消除 parser 归一化差异带来的假脏）。 */
    setBaseline(id: string | undefined, content: string): void {
      const tab = this.resolveTab(id);
      tab.baseline = content;
      recomputeDirty(tab);
    },

    markUserEdit(id?: string): void {
      const tab = this.resolveTab(id);
      tab.hasUserEdit = true;
      recomputeDirty(tab);
    },

    /**
     * 请求编辑器在灌入新内容时清空撤销栈。
     *
     * 只自增令牌、不在这里动内容：内容由 `replaceDocument` 写入，
     * 编辑器看到令牌变化后走「重建 EditorState」的实现，两者职责分开。
     */
    requestHistoryReset(id?: string): void {
      const tab = this.resolveTab(id);
      tab.historyResetToken += 1;
    },

    markSaved(id: string | undefined, lastModifiedTime: number | null = null): void {
      const tab = this.resolveTab(id);
      tab.baseline = tab.content;
      tab.hasUserEdit = false;
      if (lastModifiedTime !== null) {
        tab.lastModifiedTime = lastModifiedTime;
      }
      tab.fileDeleted = false;
      tab.pendingExternalChange = false;
      tab.ignoredExternalModifiedMs = null;
      recomputeDirty(tab);
    },

    /**
     * watcher 检测到外部修改：只标记，不做静默重载。
     * 由标签切换流程决定是更新编辑器还是保留当前内容。
     */
    markPendingExternalChange(id: string | undefined, pending = true): void {
      const tab = this.resolveTab(id);
      tab.pendingExternalChange = pending;
    },

    /** 记录用户选择“不更新”时忽略的磁盘 mtime，避免同一修改反复提示。 */
    setIgnoredExternalModifiedMs(id: string | undefined, modifiedMs: number | null): void {
      const tab = this.resolveTab(id);
      tab.ignoredExternalModifiedMs = modifiedMs;
      tab.pendingExternalChange = false;
    },

    /** 更新标签记录的磁盘 mtime（保存成功后由后端返回值驱动）。 */
    setLastModifiedTime(id: string | undefined, lastModifiedTime: number | null): void {
      const tab = this.resolveTab(id);
      tab.lastModifiedTime = lastModifiedTime;
    },

    /** 把标签重置为空白未命名缓冲（关闭文件夹、新建文档时用）。 */
    resetTab(id: string | undefined, suggestedDir: string | null = null): void {
      const tab = this.resolveTab(id);
      tab.path = null;
      tab.suggestedDir = suggestedDir;
      tab.content = '';
      tab.baseline = '';
      tab.hasUserEdit = false;
      tab.isDirty = false;
      tab.lastModifiedTime = null;
      tab.language = null;
      tab.encoding = 'utf-8';
      tab.encodingResolved = true;
      tab.cursor = { line: 1, col: 1 };
      tab.scrollTop = 0;
      tab.outline = [];
      tab.activeOutlinePos = null;
      tab.wordCount = 0;
      tab.search = createSearchState();
      tab.view = createViewState();
      tab.initialLine = null;
      tab.fileDeleted = false;
      tab.loading = false;
      tab.pendingExternalChange = false;
      tab.ignoredExternalModifiedMs = null;
    },

    setSuggestedDir(id: string | undefined, dir: string | null): void {
      this.resolveTab(id).suggestedDir = dir;
    },

    updateCursor(id: string | undefined, cursor: { line: number; col: number }): void {
      this.resolveTab(id).cursor = { ...cursor };
    },

    /** 首次挂载时光标落到指定行（搜索结果跳转用；已挂载的标签直接走编辑器 gotoLine）。 */
    setInitialLine(id: string | undefined, line: number): void {
      this.resolveTab(id).initialLine = line;
    },

    updateScroll(id: string | undefined, scrollTop: number): void {
      this.resolveTab(id).scrollTop = Math.max(0, scrollTop);
    },

    updateOutline(
      id: string | undefined,
      payload: {
        outline?: TabOutlineItem[];
        activeOutlinePos?: number | null;
        wordCount?: number;
      },
    ): void {
      const tab = this.resolveTab(id);
      if (payload.outline) {
        tab.outline = payload.outline;
        if (
          tab.activeOutlinePos !== null &&
          !payload.outline.some((item) => item.pos === tab.activeOutlinePos)
        ) {
          tab.activeOutlinePos = null;
        }
      }
      if (payload.activeOutlinePos !== undefined) {
        tab.activeOutlinePos = payload.activeOutlinePos;
      }
      if (payload.wordCount !== undefined) {
        tab.wordCount = payload.wordCount;
      }
    },

    updateSearch(id: string | undefined, patch: Partial<TabSearchState>): void {
      const tab = this.resolveTab(id);
      tab.search = { ...tab.search, ...patch };
    },

    setView(id: string | undefined, patch: Partial<TabViewState>): void {
      const tab = this.resolveTab(id);
      tab.view = { ...tab.view, ...patch };
    },

    markActivated(id: string | undefined): void {
      this.resolveTab(id).everActivated = true;
    },

    setLoading(id: string | undefined, loading: boolean): void {
      this.resolveTab(id).loading = loading;
    },

    markEncodingResolved(id: string | undefined, encoding: string): void {
      const tab = this.resolveTab(id);
      tab.encoding = encoding;
      tab.encodingResolved = true;
    },

    /** 重命名/另存为：id 不变，只换 path。 */
    resolvePath(id: string, newPath: string): void {
      const existing = this.findTabByPath(newPath);
      // 目标路径已被另一个标签占用：把本标签并入对方，避免出现同路径双标签。
      if (existing && existing.id !== id) {
        this.removeTab(id);
        this.activate(existing.id);
        return;
      }
      const tab = this.resolveTab(id);
      tab.path = newPath;
      tab.fileDeleted = false;
      tab.suggestedDir = null;
      tab.pendingExternalChange = false;
      tab.ignoredExternalModifiedMs = null;
    },

    /** 路径被删除（应用内删除或外部 watcher）：保留缓冲区，只打标记。 */
    dropPath(path: string): string[] {
      const hits: string[] = [];
      for (const tab of this.tabs) {
        if (tab.path === path) {
          tab.fileDeleted = true;
          tab.pendingExternalChange = false;
          tab.ignoredExternalModifiedMs = null;
          hits.push(tab.id);
        }
      }
      return hits;
    },

    move(from: number, to: number): void {
      if (from === to) return;
      if (from < 0 || from >= this.tabs.length) return;
      const target = Math.max(0, Math.min(to, this.tabs.length - 1));
      const [moved] = this.tabs.splice(from, 1);
      this.tabs.splice(target, 0, moved);
    },

    /** 关闭单个标签（不做脏确认，确认在 composable 层）。 */
    removeTab(id: string): void {
      const index = this.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return;
      const wasActive = this.tabs[index].id === this.activeTabId;
      this.tabs.splice(index, 1);

      if (this.tabs.length === 0) {
        const blank = createTab();
        this.tabs.push(blank);
        this.activeTabId = blank.id;
        return;
      }

      if (wasActive) {
        // 原位置的下一项即右邻；没有右邻时取最后一个（左邻）
        this.activeTabId = this.tabs[Math.min(index, this.tabs.length - 1)].id;
      }
    },

    /** 关闭全部标签，保留一个空白未命名标签（关闭文件夹语义）。 */
    closeAll(): void {
      const blank = createTab();
      this.tabs = [blank];
      this.activeTabId = blank.id;
    },

    /** 会话快照：大内容只对未命名/脏标签落盘，且受字节上限约束。 */
    snapshot(): TabSessionPayload {
      let totalBytes = 0;
      let truncated = false;

      const tabs = this.tabs.map<TabSessionEntry>((tab) => {
        const entry: TabSessionEntry = {
          id: tab.id,
          path: tab.path,
          cursor: { ...tab.cursor },
          scrollTop: tab.scrollTop,
          hasUserEdit: tab.hasUserEdit,
          view: {
            isSourceMode: tab.view.isSourceMode,
            viewMode: tab.view.viewMode,
            imagePath: tab.view.imagePath,
          },
          search: { ...tab.search },
        };

        const needsSnapshot = tab.path === null || tab.hasUserEdit;
        if (!needsSnapshot) {
          return entry;
        }

        const size = byteLength(tab.content) + byteLength(tab.baseline);
        if (size > MAX_TAB_SNAPSHOT_BYTES || totalBytes + size > MAX_TOTAL_SNAPSHOT_BYTES) {
          truncated = true;
          return entry;
        }
        totalBytes += size;
        entry.snapshot = {
          content: tab.content,
          baseline: tab.baseline,
          lastModifiedTime: tab.lastModifiedTime,
          encoding: tab.encoding,
          encodingResolved: tab.encodingResolved,
          language: tab.language,
        };
        return entry;
      });

      return { version: 1, activeTabId: this.activeTabId, tabs, truncated };
    },

    /**
     * 从会话恢复标签骨架与内容快照。
     * 有 path 的标签只恢复骨架，磁盘内容由 composable 校验后写入；
     * 无 path 或带快照的脏标签先用快照内容顶上，保证启动不空窗。
     */
    restore(payload: TabSessionPayload | null | undefined): void {
      if (!payload || !Array.isArray(payload.tabs) || payload.tabs.length === 0) {
        this.closeAll();
        return;
      }

      const restored: TabState[] = [];
      const seenIds = new Set<string>();
      const seenPaths = new Set<string>();

      for (const entry of payload.tabs) {
        if (!entry || typeof entry !== 'object') continue;
        const id = typeof entry.id === 'string' && entry.id ? entry.id : createTabId();
        if (seenIds.has(id)) continue;
        const path = typeof entry.path === 'string' && entry.path ? entry.path : null;
        if (path && seenPaths.has(path)) continue;
        seenIds.add(id);
        if (path) seenPaths.add(path);

        const snapshot = entry.snapshot;
        const tab = createTab({
          path,
          content: snapshot?.content ?? '',
          baseline: snapshot?.baseline ?? snapshot?.content ?? '',
          lastModifiedTime: snapshot?.lastModifiedTime ?? null,
          language: snapshot?.language ?? null,
          encoding: snapshot?.encoding ?? 'utf-8',
          encodingResolved: snapshot?.encodingResolved ?? true,
          hasUserEdit: Boolean(snapshot && entry.hasUserEdit),
          view: {
            isSourceMode: Boolean(entry.view?.isSourceMode),
            viewMode: entry.view?.viewMode === 'image' ? 'image' : 'editor',
            imagePath: typeof entry.view?.imagePath === 'string' ? entry.view.imagePath : null,
          },
        });
        tab.id = id;
        tab.cursor = {
          line: Number(entry.cursor?.line) || 1,
          col: Number(entry.cursor?.col) || 1,
        };
        tab.scrollTop = Number(entry.scrollTop) || 0;
        if (entry.search) {
          tab.search = {
            query: String(entry.search.query ?? ''),
            replace: String(entry.search.replace ?? ''),
            useRegex: Boolean(entry.search.useRegex),
            caseSensitive: Boolean(entry.search.caseSensitive),
          };
        }
        restored.push(tab);
      }

      if (restored.length === 0) {
        this.closeAll();
        return;
      }

      this.tabs = restored;
      const activeExists = restored.some((tab) => tab.id === payload.activeTabId);
      this.activeTabId = activeExists ? payload.activeTabId : restored[0].id;
    },
  },
});
