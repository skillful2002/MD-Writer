import { defineStore } from 'pinia';
import { normalizeTauriError } from '../services/tauri/client';
import {
  cancelSearch,
  searchWorkspace,
  type SearchBufferOverride,
  type SearchFileResult,
  type SearchMatch,
} from '../services/tauri/search';

/** 少于两个字符不搜：单字符在中文文档里命中太多，结果没有参考价值。 */
export const MIN_SEARCH_QUERY_LENGTH = 2;
/** 输入防抖：与编辑器回写内容的 300ms 节流保持同一量级。 */
export const SEARCH_DEBOUNCE_MS = 300;

export type SearchStatus = 'idle' | 'searching' | 'done' | 'error';

/** 扁平化后的单条命中，供列表渲染与上下导航共用。 */
export interface FlatSearchMatch {
  key: string;
  path: string;
  relativePath: string;
  fileName: string;
  fromBuffer: boolean;
  match: SearchMatch;
}

export interface SearchResultStats {
  totalMatches: number;
  totalFiles: number;
  scannedFiles: number;
  truncated: boolean;
  cancelled: boolean;
  elapsedMs: number;
  skippedBinary: number;
  skippedLarge: number;
  overridesDropped: number;
}

const EMPTY_STATS: SearchResultStats = {
  totalMatches: 0,
  totalFiles: 0,
  scannedFiles: 0,
  truncated: false,
  cancelled: false,
  elapsedMs: 0,
  skippedBinary: 0,
  skippedLarge: 0,
  overridesDropped: 0,
};

/** 命中项的稳定 key：折叠或刷新后仍能定位到同一条。 */
export function matchKey(path: string, match: SearchMatch): string {
  return `${path}#${match.line}#${match.matchStart}`;
}

export function buildFlatMatches(files: SearchFileResult[]): FlatSearchMatch[] {
  const flat: FlatSearchMatch[] = [];
  for (const file of files) {
    for (const match of file.matches) {
      flat.push({
        key: matchKey(file.path, match),
        path: file.path,
        relativePath: file.relativePath,
        fileName: file.fileName,
        fromBuffer: file.fromBuffer,
        match,
      });
    }
  }
  return flat;
}

interface SearchStoreState {
  query: string;
  caseSensitive: boolean;
  useRegex: boolean;
  wholeWord: boolean;
  status: SearchStatus;
  error: string;
  files: SearchFileResult[];
  stats: SearchResultStats;
  /** 折叠的文件分组（path → 是否折叠） */
  collapsed: Record<string, boolean>;
  /** 当前选中命中项的 key */
  activeKey: string | null;
  /** 最近一次请求 id，用于丢弃过期响应 */
  lastRequestId: string | null;
  /** 最近一次搜索使用的根目录，供重新触发（选项切换、刷新）复用 */
  lastRootPath: string | null;
  pendingRootPath: string | null;
  pendingOverrides: SearchBufferOverride[];
}

// 防抖计时器放模块级：store 是单例，无需进响应式状态。
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let requestSeq = 0;

function nextRequestId(): string {
  requestSeq += 1;
  return `search-${Date.now()}-${requestSeq}`;
}

function clearDebounce() {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

export const useSearchStore = defineStore('search', {
  state: (): SearchStoreState => ({
    query: '',
    caseSensitive: false,
    useRegex: false,
    wholeWord: false,
    status: 'idle',
    error: '',
    files: [],
    stats: { ...EMPTY_STATS },
    collapsed: {},
    activeKey: null,
    lastRequestId: null,
    lastRootPath: null,
    pendingRootPath: null,
    pendingOverrides: [],
  }),

  getters: {
    flatMatches(state): FlatSearchMatch[] {
      return buildFlatMatches(state.files);
    },

    /** 仅包含展开分组里的命中，上下导航只在可见项之间移动。 */
    visibleMatches(): FlatSearchMatch[] {
      return this.flatMatches.filter((item) => !this.collapsed[item.path]);
    },

    activeMatch(): FlatSearchMatch | null {
      if (!this.activeKey) return null;
      return this.flatMatches.find((item) => item.key === this.activeKey) ?? null;
    },

    activeIndex(): number {
      if (!this.activeKey) return -1;
      return this.visibleMatches.findIndex((item) => item.key === this.activeKey);
    },

    hasResults(state): boolean {
      return state.files.length > 0;
    },

    /** 正在搜索且尚无结果时用「搜索中」，否则沿用上一次结果避免列表闪烁。 */
    isBusy(state): boolean {
      return state.status === 'searching';
    },
  },

  actions: {
    setQuery(value: string) {
      this.query = value;
    },

    /**
     * 只改选项，不主动触发搜索。
     * 由 App 统一 watch 选项变化并立即重搜——那里才知道当前根目录与
     * 未保存内容，避免 store 内部拿到过期的 pendingRootPath。
     */
    setOption<K extends 'caseSensitive' | 'useRegex' | 'wholeWord'>(key: K, value: boolean) {
      this[key] = value;
    },

    toggleCollapsed(path: string) {
      this.collapsed = { ...this.collapsed, [path]: !this.collapsed[path] };
    },

    setCollapsed(path: string, collapsed: boolean) {
      if (!!this.collapsed[path] === collapsed) return;
      this.collapsed = { ...this.collapsed, [path]: collapsed };
    },

    setActiveByKey(key: string | null) {
      this.activeKey = key;
    },

    /** 在可见命中之间上下移动，越界回绕。 */
    moveActive(delta: number) {
      const list = this.visibleMatches;
      if (list.length === 0) {
        this.activeKey = null;
        return;
      }
      const currentIndex = list.findIndex((item) => item.key === this.activeKey);
      const nextIndex =
        currentIndex < 0
          ? delta > 0
            ? 0
            : list.length - 1
          : (currentIndex + delta + list.length) % list.length;
      this.activeKey = list[nextIndex].key;
    },

    /**
     * 防抖触发搜索。rootPath / overrides 每次传入最新值：
     * overrides 由调用方 flush 过编辑器后收集，保证未保存改动参与搜索。
     */
    schedule(rootPath: string | null, overrides: SearchBufferOverride[] = []) {
      this.pendingRootPath = rootPath;
      this.pendingOverrides = overrides;
      clearDebounce();

      if (this.query.trim().length < MIN_SEARCH_QUERY_LENGTH) {
        this.resetResults();
        return;
      }
      if (!rootPath) {
        this.resetResults();
        return;
      }

      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void this.execute();
      }, SEARCH_DEBOUNCE_MS);
    },

    /** 跳过防抖立即搜索（回车、快捷键、选项切换）。 */
    async executeNow(rootPath?: string | null, overrides?: SearchBufferOverride[]) {
      if (rootPath !== undefined) this.pendingRootPath = rootPath;
      if (overrides !== undefined) this.pendingOverrides = overrides;
      clearDebounce();
      await this.execute();
    },

    async execute() {
      const rootPath = this.pendingRootPath;
      const query = this.query.trim();
      if (!rootPath || query.length < MIN_SEARCH_QUERY_LENGTH) {
        this.resetResults();
        return;
      }

      // 取消上一次请求：用户改关键词后旧任务应尽快退出，避免大目录下任务叠加。
      if (this.lastRequestId && this.status === 'searching') {
        void cancelSearch(this.lastRequestId).catch(() => {});
      }

      const requestId = nextRequestId();
      this.lastRequestId = requestId;
      this.lastRootPath = rootPath;
      this.status = 'searching';
      this.error = '';

      try {
        const response = await searchWorkspace({
          requestId,
          rootPath,
          query,
          caseSensitive: this.caseSensitive,
          useRegex: this.useRegex,
          wholeWord: this.wholeWord,
          bufferOverrides: this.pendingOverrides,
        });

        // 竞态防护：只有最新请求的响应才写进状态。
        if (this.lastRequestId !== requestId) return;
        if (response.cancelled) {
          this.status = 'idle';
          return;
        }

        this.files = response.files;
        this.stats = {
          totalMatches: response.totalMatches,
          totalFiles: response.totalFiles,
          scannedFiles: response.scannedFiles,
          truncated: response.truncated,
          cancelled: response.cancelled,
          elapsedMs: response.elapsedMs,
          skippedBinary: response.skippedBinary,
          skippedLarge: response.skippedLarge,
          overridesDropped: response.overridesDropped,
        };
        // 折叠状态保留仍存在的结果文件，避免每次重搜都回到全展开。
        const presentPaths = new Set(response.files.map((file) => file.path));
        this.collapsed = Object.fromEntries(
          Object.entries(this.collapsed).filter(([path, value]) => value && presentPaths.has(path)),
        );
        this.status = 'done';
        // 命中项全部消失时清掉选中，否则保留原选中
        if (this.activeKey && !this.flatMatches.some((item) => item.key === this.activeKey)) {
          this.activeKey = null;
        }
        if (!this.activeKey && this.files.length > 0) {
          this.activeKey = this.visibleMatches[0]?.key ?? null;
        }
      } catch (error) {
        if (this.lastRequestId !== requestId) return;
        this.files = [];
        this.stats = { ...EMPTY_STATS };
        this.activeKey = null;
        this.status = 'error';
        this.error = normalizeTauriError(error).message || '搜索失败';
      }
    },

    /** 用当前关键词与根目录重跑（文件树刷新、重新打开工作区后使用）。 */
    async refresh() {
      if (!this.lastRootPath) return;
      await this.executeNow(this.lastRootPath);
    },

    /** 取消进行中的搜索并回到空闲态，保留已有结果供继续查看。 */
    async cancel() {
      clearDebounce();
      if (this.lastRequestId && this.status === 'searching') {
        void cancelSearch(this.lastRequestId).catch(() => {});
      }
      if (this.status === 'searching') this.status = 'idle';
    },

    resetResults() {
      clearDebounce();
      this.files = [];
      this.stats = { ...EMPTY_STATS };
      this.collapsed = {};
      this.activeKey = null;
      this.status = 'idle';
      this.error = '';
    },

    /** 彻底清空（关闭文件夹时）。 */
    reset() {
      this.resetResults();
      this.query = '';
      this.lastRootPath = null;
      this.pendingRootPath = null;
      this.pendingOverrides = [];
      this.lastRequestId = null;
    },
  },
});
