import { nextTick, onUnmounted, ref, watch } from 'vue';
import {
  openDocument,
  readDocumentModifiedTime,
  saveDocument,
  type DocumentOpenResult,
} from '../services/tauri/document';
import type { SaveReason } from '../services/tauri/history';
import { normalizeTauriError } from '../services/tauri/client';
import { confirm, message, open, save } from '../services/tauri/dialog';
import type { WorkspaceChangedPayload } from '../services/tauri/events';
import {
  MAX_OPEN_TABS,
  normalizeTabContent,
  useTabsStore,
  type TabState,
} from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useRecentFilesStore } from '../stores/recentFiles';
import { useFoldedHeadingsStore } from '../stores/foldedHeadings';
import { basename, dirname } from '../utils/path';
import { CODE_FILE_EXTENSIONS, languageFromPath } from '../utils/code-language';
import { confirmUnsavedChanges } from './unsavedChanges';

export interface AutoSaveStatus {
  message: string;
  timestamp: number;
}

interface DocumentSessionOptions {
  /** 把活动标签编辑器 300ms 防抖里的内容立刻落库（保存 / 关闭 / 自动保存前）。 */
  flushTab?: (tabId: string) => void;
}

export function useDocumentSession(options: DocumentSessionOptions = {}) {
  const tabsStore = useTabsStore();
  const settingsStore = useSettingsStore();
  const recentFilesStore = useRecentFilesStore();
  const foldedHeadingsStore = useFoldedHeadingsStore();

  const autoSaveStatus = ref<AutoSaveStatus | null>(null);
  const externalFileWarning = ref<string | null>(null);

  let autoSaveIntervalId: ReturnType<typeof setInterval> | null = null;
  let autoSaveStatusTimer: ReturnType<typeof setTimeout> | null = null;
  let externalWarningTimer: ReturnType<typeof setTimeout> | null = null;
  // 原生确认框关闭后窗口会重新获得焦点，若立即再次检查同一 mtime 会无限弹窗。
  // 弹窗期间及关闭后的冷却窗口内跳过「窗口聚焦」触发的检查；
  // TAB 切换是用户显式动作，不受此冷却影响。
  let dialogOpen = false;
  let dialogClosedAt = 0;
  let focusCheckInFlight = false;
  const DIALOG_FOCUS_COOLDOWN_MS = 800;
  /** 已经就某个 (标签, mtime) 做过聚焦提示，避免对话框关闭后 focus 再问一次。 */
  const focusPrompted = new Map<string, number>();
  // 保存防重入锁（按标签）：一次 Cmd+S 会同时触发系统菜单加速键与前端 keydown
  // 两条路径，若并发执行会在编码选择框弹出期间重复弹框、并因 mtime 竞争触发"强制覆盖"。
  // 多标签「全部保存」也可能并发命中同一标签，因此锁粒度改为标签。
  const saveInProgress = new Set<string>();

  /** 标签显示名（对话框 / 提示用）。 */
  function tabLabel(tab: TabState): string {
    if (!tab.path) return '未命名';
    return basename(tab.path) || tab.path;
  }

  // 把内部编码名映射为对用户友好的描述, 便于在选择框中展示原编码格式。
  function encodingLabel(encoding: string): string {
    const lower = encoding.toLowerCase();
    if (lower === 'gb18030') return 'GB18030（中文，兼容 GBK / GB2312）';
    if (lower === 'gbk') return 'GBK（中文）';
    if (lower === 'gb2312') return 'GB2312（中文）';
    if (lower === 'big5') return 'Big5（繁体中文）';
    if (lower === 'shift_jis' || lower === 'sjis') return 'Shift_JIS（日文）';
    if (lower === 'euc-jp') return 'EUC-JP（日文）';
    if (lower === 'euc-kr') return 'EUC-KR（韩文）';
    return encoding.toUpperCase();
  }

  function applyLoadedDocument(
    tabId: string,
    document: DocumentOpenResult,
    resetEncodingState = true,
  ) {
    const language = languageFromPath(document.path);
    const isNonUtf = !!document.encoding && !document.encoding.toLowerCase().startsWith('utf');
    // 非 UTF-8 文件加载后标记"编码待确认"(保存时只问一次)，UTF-8 文件直接视为已确认。
    // 仅当用户主动打开新文件时重置该状态；外部同步重载(resetEncodingState=false)保留已确认状态,
    // 避免反复弹窗。
    const tab = tabsStore.tabs.find((item) => item.id === tabId);
    const resolved = resetEncodingState ? !isNonUtf : (tab?.encodingResolved ?? true);
    tabsStore.replaceDocument(tabId, {
      content: document.content,
      path: document.path,
      lastModifiedTime: document.lastModifiedMs,
      language,
      encoding: document.encoding,
      encodingResolved: resolved,
    });
  }

  /**
   * 把磁盘文件读进指定标签。
   * 读盘期间标签可能已被关闭（用户手快点了关闭），返回 false 且不改动任何状态。
   */
  /**
   * 读盘载入到指定标签。
   * @param silent 失败时不弹错误框（会话恢复时会一次性汇总提示，避免启动时弹 N 个框）
   */
  async function loadDocumentIntoTab(
    tabId: string,
    path: string,
    resetEncodingState = true,
    silent = false,
  ): Promise<boolean> {
    if (!tabsStore.tabs.some((tab) => tab.id === tabId)) {
      return false;
    }
    try {
      tabsStore.setLoading(tabId, true);
      const document = await openDocument(path);
      if (!tabsStore.tabs.some((tab) => tab.id === tabId)) {
        return false;
      }
      applyLoadedDocument(tabId, document, resetEncodingState);
      return true;
    } catch (error) {
      const { message: errorMessage } = normalizeTauriError(error);
      console.error('Failed to open document:', errorMessage);
      if (!silent) {
        await message(`打开文件失败: ${errorMessage}`, { title: '错误', kind: 'error' });
      }
      return false;
    } finally {
      if (tabsStore.tabs.some((tab) => tab.id === tabId)) {
        tabsStore.setLoading(tabId, false);
      }
    }
  }

  /** 兼容旧签名：把文件读进当前活动标签（外部调用方仍可用）。 */
  async function loadDocumentFromPath(path: string, resetEncodingState = true) {
    return loadDocumentIntoTab(tabsStore.activeTabId, path, resetEncodingState);
  }

  /**
   * 记录一条「最近打开的文件」历史。
   * 菜单直接打开（recordAsRecent=true）时立即记录；
   * 文件列表中打开的文件只在「编辑并保存」后才记录（见 save*），这里不传该标志。
   */
  function recordRecentFile(path: string) {
    recentFilesStore.add(path, basename(path));
  }

  /**
   * 打开文件：同路径已有标签则激活（脏标签不从盘刷新，避免覆盖未保存内容），
   * 否则新建标签并读盘。多标签后不再需要「当前文档脏 → 询问放弃」这一步。
   */
  async function openDocumentWithPrompt(path: string, recordAsRecent = false, silentOnError = false) {
    const existing = tabsStore.findTabByPath(path);
    if (existing) {
      // 同路径已有标签：走统一激活流程，切换前先检查外部修改。
      await requestActivateTab(existing.id);
      return true;
    }

    const { id, created } = (() => {
      // 空白未命名标签直接顶替，避免打开文件后留下一个多余的空标签
      const reusableId = tabsStore.findReusableBlankTab();
      if (reusableId) {
        // 空白标签无磁盘内容，直接激活即可；紧接着会 loadDocumentIntoTab 读盘。
        tabsStore.activate(reusableId);
        return { id: reusableId, created: false };
      }
      return tabsStore.ensurePathTab(path);
    })();
    if (!id) {
      await message(`最多同时打开 ${MAX_OPEN_TABS} 个标签，请先关闭一些标签。`, {
        title: '标签数量已达上限',
        kind: 'warning',
      });
      return false;
    }

    const loaded = await loadDocumentIntoTab(id, path, true, silentOnError);
    if (!loaded) {
      // 新开出来的标签读盘失败：撤掉空标签，避免留下空白占位
      if (created) tabsStore.removeTab(id);
      return false;
    }

    clearExternalWarning();
    if (recordAsRecent) {
      recordRecentFile(path);
    }
    return true;
  }

  /** 新建未命名标签（内存态，首次保存时弹另存为）。 */
  function createUntitledTab(dir: string | null): string {
    const id = tabsStore.createUntitled(dir);
    if (!id) {
      void message(`最多同时打开 ${MAX_OPEN_TABS} 个标签，请先关闭一些标签。`, {
        title: '标签数量已达上限',
        kind: 'warning',
      });
    }
    return id;
  }

  async function handleNewDocument() {
    clearExternalWarning();
    createUntitledTab(null);
  }

  /**
   * 在指定目录下新建一个「未命名」Markdown 文档（内存态，不立即落盘）。
   * 首次保存（Ctrl+S）时会弹系统「另存为」对话框，defaultPath 默认定位到 targetDir。
   * @returns 成功新建返回 true（标签数量超限时返回 false）。
   */
  async function createNewMarkdown(targetDir: string | null): Promise<boolean> {
    clearExternalWarning();
    return Boolean(createUntitledTab(targetDir || null));
  }

  async function handleOpenDocument() {
    const selected = await open({
      multiple: false,
      filters: [
        { name: 'Markdown', extensions: ['md', 'markdown', 'txt'] },
        { name: 'Code', extensions: CODE_FILE_EXTENSIONS },
        { name: 'All', extensions: ['*'] },
      ],
    });
    if (selected && typeof selected === 'string') {
      // 通过菜单直接打开的文件：打开即记入历史（规则 1）
      await openDocumentWithPrompt(selected, true);
    }
  }

  async function persistTab(
    tab: TabState,
    path: string,
    force: boolean,
    expectedLastModifiedMs?: number | null,
    reason: SaveReason = 'manual',
  ) {
    // 非 UTF-8 文件且尚未确认过编码时, 保存前让用户选择回写方式(每个文件只问一次)。
    let encoding = tab.encoding;
    if (!tab.encodingResolved && encoding && !encoding.toLowerCase().startsWith('utf')) {
      const label = encodingLabel(encoding);
      const keepOriginal = await confirm(`文件原为 ${label} 编码。保存时如何写入？`, {
        title: '编码选择',
        kind: 'warning',
        okLabel: `按原编码（${label}）保存`,
        cancelLabel: '转为 UTF-8 保存',
      });
      encoding = keepOriginal ? encoding : 'utf-8';
      tabsStore.markEncodingResolved(tab.id, encoding);
    }

    const { historyEnabled, historyMaxCount, historyMaxDays } = settingsStore.settings;
    // 兜底到后端默认值：设置尚未加载完（或测试里只 mock 了部分字段）时也不能传 undefined
    return saveDocument(path, tab.content, expectedLastModifiedMs, force, encoding, reason, {
      enabled: historyEnabled ?? true,
      maxCount: historyMaxCount ?? 30,
      maxDays: historyMaxDays ?? 7,
    });
  }

  /** 快照失败不弹框：保存已经成功，只在状态栏带一句告警。 */
  function reportSnapshotWarning(warning?: string) {
    if (!warning) return;
    updateAutoSaveStatus(`已保存，但${warning}`);
  }

  async function saveTab(id: string, force = false, reason: SaveReason = 'manual'): Promise<boolean> {
    // 防重入：菜单加速键与前端 keydown 会并发触发保存，这里合并为一次。
    if (saveInProgress.has(id)) {
      return false;
    }
    saveInProgress.add(id);
    try {
      return await saveTabInternal(id, force, reason);
    } finally {
      saveInProgress.delete(id);
    }
  }

  async function saveTabInternal(id: string, force: boolean, reason: SaveReason): Promise<boolean> {
    const tab = tabsStore.tabs.find((item) => item.id === id);
    if (!tab) return false;

    // 保存前先 flush 活动标签的防抖内容，否则最后 300ms 的输入不落盘
    if (id === tabsStore.activeTabId) {
      options.flushTab?.(id);
    }

    if (!tab.path) {
      // 未命名标签走另存为：先切到该标签再弹框，保证保存的是用户看到的那个文档
      // 这是保存流程的一部分，不应再触发外部修改确认。
      if (id !== tabsStore.activeTabId) {
        tabsStore.activate(id);
        await nextTick();
        options.flushTab?.(id);
      }
      return saveCurrentDocumentAs();
    }

    const path = tab.path;
    try {
      const result = await persistTab(tab, path, force, tab.lastModifiedTime, reason);
      tabsStore.markSaved(id, result.lastModifiedMs);
      // 编辑并保存成功的文件记入历史（规则 2：文件列表中打开后编辑保存的文件）
      recordRecentFile(path);
      reportSnapshotWarning(result.snapshotWarning);
      return true;
    } catch (error) {
      const appError = normalizeTauriError(error);
      if (appError.code === 'document_conflict' && !force) {
        const USE_EXTERNAL_LABEL = '使用外部更改';
        const OVERWRITE_LABEL = '强制覆盖';
        const CANCEL_LABEL = '取消';
        const decision = await message(
          `文件“${basename(path) || path}”在保存前已被外部修改。\n\n` +
            `选择“${USE_EXTERNAL_LABEL}”将丢弃当前未保存修改并改用磁盘内容；\n` +
            `选择“${OVERWRITE_LABEL}”会用当前内容覆盖磁盘文件；\n` +
            `选择“${CANCEL_LABEL}”不做任何更改。`,
          {
            title: '检测到冲突',
            kind: 'warning',
            buttons: { yes: USE_EXTERNAL_LABEL, no: OVERWRITE_LABEL, cancel: CANCEL_LABEL },
          },
        );
        if (decision === USE_EXTERNAL_LABEL || decision === 'yes' || decision === 'Yes') {
          // 用户明确放弃本地修改：读入外部版本，本次保存到此结束。
          const loaded = await loadDocumentIntoTab(id, path, false);
          if (!loaded) return false;
          tabsStore.markPendingExternalChange(id, false);
          return false;
        }
        if (decision !== OVERWRITE_LABEL && decision !== 'no' && decision !== 'No') {
          return false;
        }
        // 直接走内部实现，避免撞上自己的防重入锁
        return saveTabInternal(id, true, reason);
      }

      console.error('Failed to save document:', appError.message);
      await message(`保存失败: ${appError.message}`, { title: '错误', kind: 'error' });
      return false;
    }
  }

  async function saveCurrentDocument(force = false): Promise<boolean> {
    return saveTab(tabsStore.activeTabId, force);
  }

  /**
   * 「另存为」对话框的缺省目录。
   * 未命名标签没有自己的路径，就跟随「当前打开的文件」所在目录：先看活动标签，
   * 再看其它已打开且有路径的标签。一个文件都没打开时返回 undefined，
   * 交回系统上次使用的位置。
   */
  function currentDocumentDir(excludeTabId: string): string | null {
    const opened = tabsStore.tabs.filter((item) => item.id !== excludeTabId && item.path);
    if (opened.length === 0) return null;

    const active = opened.find((item) => item.id === tabsStore.activeTabId);
    const path = active?.path ?? opened[0].path;
    if (!path) return null;

    const dir = dirname(path);
    // 文件直接在根目录（如 /a.md）时 dirname 返回空串，此时缺省位置就是根目录
    return dir || (path.startsWith('/') ? '/' : null);
  }

  /**
   * 另存为对话框的缺省路径：有路径的文件定位到它所在目录（多半要在旁边存一份），
   * 未命名标签优先用创建时记录的目录，其次跟随当前打开文件所在目录。
   */
  function saveDialogDefaultPath(tab: TabState): string | undefined {
    if (tab.path) return dirname(tab.path) || undefined;
    return tab.suggestedDir || currentDocumentDir(tab.id) || undefined;
  }

  async function saveCurrentDocumentAs(): Promise<boolean> {
    const tab = tabsStore.tabs.find((item) => item.id === tabsStore.activeTabId);
    if (!tab) return false;

    const defaultPath = saveDialogDefaultPath(tab);
    const selected = await save({
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!selected) {
      return false;
    }

    const current = tabsStore.tabs.find((item) => item.id === tab.id);
    if (!current) return false;

    try {
      const previousPath = current.path;
      const result = await persistTab(current, selected, true, null);
      const occupant = tabsStore.findTabByPath(result.path);
      if (occupant && occupant.id !== current.id) {
        // 另存到另一个已打开标签的路径：内容已落盘，关闭本标签并刷新对方，
        // 避免出现「两个标签同一路径」或对方显示旧内容。
        // 这是应用内部明确的同步，直接激活并读盘，不走外部修改确认。
        foldedHeadingsStore.migratePath(previousPath, result.path);
        tabsStore.removeTab(current.id);
        tabsStore.activate(occupant.id);
        await loadDocumentIntoTab(occupant.id, result.path);
      } else {
        // 标签 id 保持不变，只更新路径与基准（另存为不算一次「新文档」）
        // 折叠状态按路径持久化，路径变了要跟着搬到新键下
        foldedHeadingsStore.migratePath(previousPath, result.path);
        tabsStore.resolvePath(current.id, result.path);
        tabsStore.setBaseline(current.id, current.content);
        tabsStore.markSaved(current.id, result.lastModifiedMs);
      }
      clearExternalWarning();
      // 另存为后新路径记入历史
      recordRecentFile(result.path);
      return true;
    } catch (error) {
      const appError = normalizeTauriError(error);
      console.error('Failed to save document:', appError.message);
      await message(`保存失败: ${appError.message}`, { title: '错误', kind: 'error' });
      return false;
    }
  }

  /** 全部保存：先 flush 活动标签，再按标签顺序串行保存脏标签。 */
  async function saveAllTabs(): Promise<boolean> {
    options.flushTab?.(tabsStore.activeTabId);
    for (const tab of [...tabsStore.tabs]) {
      if (!tab.isDirty) continue;
      if (!(await saveTab(tab.id))) return false;
    }
    return true;
  }

  /**
   * 关闭中的标签 → 进行中的关闭流程。
   *
   * 为什么需要：⌘W 会从两条路径同时到达 —— 原生菜单 accelerator（menu.rs 的
   * `file.closeTab`）与前端 keydown（registry 的 `Mod-w`），开发模式下 App 热更新
   * 还可能导致 keydown 监听器叠加。没有这个锁时，一次按键会在同一标签上并发进入
   * 多次确认流程，弹出多个「保存 / 不保存 / 取消」对话框，用户关掉一个又冒一个。
   * 同一标签的并发请求复用第一个流程的结果，不重复弹框。
   */
  const closingTabs = new Map<string, Promise<boolean>>();

  /**
   * 用户刚刚取消关闭的标签 → 最近一次被拒/被忽略的时刻（毫秒）。
   *
   * 重入锁只能合并「并发」请求；但 macOS 菜单的 ⌘W accelerator 支持按键重复，
   * 用户按住 ⌘W 不放时（或模态对话框关闭后系统把积压按键一次性投递时），请求是
   * 「串行」到达的：关掉一个确认框又立刻冒出下一个，看起来「弹窗一直不停」。
   * 冷却窗口内对该标签的关闭请求直接按取消处理；且每次被忽略都往后推窗口，
   * 于是「按住不放」期间不会隔一段时间再弹一次，松开约 1 秒后才恢复。
   */
  const closeCanceledAt = new Map<string, number>();
  const CLOSE_CANCEL_COOLDOWN_MS = 1000;

  /**
   * 关闭单个标签：脏标签先确认（保存 / 不保存 / 取消），并发请求去重。
   * @param ignoreCooldown 「关闭全部标签 / 关闭其他标签」的串行遍历用 true——
   *   用户取消后再次发起整批关闭应当立即重新询问，而不是被冷却吞掉。
   */
  function requestCloseTab(
    id: string,
    options: { ignoreCooldown?: boolean } = {},
  ): Promise<boolean> {
    const inflight = closingTabs.get(id);
    if (inflight) return inflight;

    if (!options.ignoreCooldown) {
      const canceledAt = closeCanceledAt.get(id);
      if (canceledAt !== undefined && Date.now() - canceledAt < CLOSE_CANCEL_COOLDOWN_MS) {
        // 滑动窗口：按住快捷键产生的重复请求持续把冷却往后推，
        // 避免「按住 ⌘W → 每过一秒又弹一次」
        closeCanceledAt.set(id, Date.now());
        return Promise.resolve(false);
      }
    }

    const task = runCloseTab(id).finally(() => {
      closingTabs.delete(id);
    });
    closingTabs.set(id, task);
    return task;
  }

  /**
   * 真正执行关闭。
   * @returns false 表示用户取消或保存失败，标签保持打开。
   */
  async function runCloseTab(id: string): Promise<boolean> {
    const tab = tabsStore.tabs.find((item) => item.id === id);
    if (!tab) return true;

    // 先把 300ms 防抖窗口里的输入落进 store，再判断脏。
    // 否则「刚打完字就按 ⌘W」会读到旧的 isDirty=false：既不弹确认框，又丢掉最后一段输入。
    options.flushTab?.(id);

    if (tab.isDirty) {
      // 切到该标签再问，让用户在正确的上下文里判断要不要保存
      if (tabsStore.activeTabId !== id) {
        tabsStore.activate(id);
        await nextTick();
      }
      const decision = await confirmUnsavedChanges([tabLabel(tab)]);
      if (decision === 'cancel') {
        closeCanceledAt.set(id, Date.now());
        return false;
      }
      if (decision === 'save') {
        const saved = await saveTab(id);
        if (!saved) {
          closeCanceledAt.set(id, Date.now());
          return false;
        }
      }
    }

    closeCanceledAt.delete(id);
    tabsStore.removeTab(id);
    return true;
  }

  /**
   * 按给定顺序逐个关闭一组标签：脏标签走与 ⌘W 相同的确认流程，
   * 任一标签用户取消（或保存失败）即停止后续关闭。
   */
  async function closeTabsSequentially(targets: TabState[]): Promise<boolean> {
    for (const target of targets) {
      // 前一轮关闭可能已把它带走（如另存为时同路径标签被合并），跳过不存在的
      if (!tabsStore.tabs.some((item) => item.id === target.id)) continue;
      // 整批关闭是显式操作，用户再次发起就该重新询问，不受取消冷却影响
      if (!(await requestCloseTab(target.id, { ignoreCooldown: true }))) return false;
    }
    return true;
  }

  /** 关闭全部标签（关闭文件夹语义）：任一标签用户取消则停止后续关闭。 */
  async function closeAllTabs(): Promise<boolean> {
    return closeTabsSequentially([...tabsStore.tabs]);
  }

  /**
   * 关闭除指定标签外的所有标签。
   *
   * 活动标签仍存活时不动焦点——右键菜单可以在非活动标签上触发，关掉周围的标签
   * 不应该顺手把你正在看的那篇切走。只有当活动标签被一并关掉时，才把焦点交给
   * 保留的那个（`removeTab` 只会选邻近标签，未必是它）。
   */
  async function closeOtherTabs(keepId: string): Promise<boolean> {
    const activeBefore = tabsStore.activeTabId;
    const closed = await closeTabsSequentially(
      tabsStore.tabs.filter((tab) => tab.id !== keepId),
    );
    if (closed && !tabsStore.tabs.some((tab) => tab.id === activeBefore)) {
      await requestActivateTab(keepId);
    }
    return closed;
  }

  /** 关闭指定标签右侧的全部标签（从最近的一个开始，确认顺序更符合直觉）。 */
  async function closeTabsToRight(id: string): Promise<boolean> {
    const index = tabsStore.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return false;
    return closeTabsSequentially(tabsStore.tabs.slice(index + 1));
  }

  /** 关闭指定标签左侧的全部标签（同样从最近的一个开始）。 */
  async function closeTabsToLeft(id: string): Promise<boolean> {
    const index = tabsStore.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return false;
    return closeTabsSequentially(tabsStore.tabs.slice(0, index).reverse());
  }

  /**
   * 关闭所有「已保存」的标签：没有可丢弃的修改，不弹确认；脏标签原样保留。
   *
   * 先 flush 每个标签：刚打完字时内容还在 300ms 防抖窗口里，`isDirty` 仍是 false，
   * 直接按当前状态筛会把这段输入当成「已保存」一并关掉。
   */
  function closeSavedTabs(): void {
    const snapshot = [...tabsStore.tabs];
    for (const tab of snapshot) {
      options.flushTab?.(tab.id);
    }
    for (const tab of snapshot) {
      const current = tabsStore.tabs.find((item) => item.id === tab.id);
      if (!current || current.isDirty) continue;
      tabsStore.removeTab(current.id);
    }
  }

  function clearExternalWarning() {
    if (externalWarningTimer) {
      clearTimeout(externalWarningTimer);
      externalWarningTimer = null;
    }
    externalFileWarning.value = null;
  }

  function showExternalWarning(messageText: string) {
    clearExternalWarning();
    externalFileWarning.value = messageText;
    externalWarningTimer = setTimeout(() => {
      externalFileWarning.value = null;
      externalWarningTimer = null;
    }, 4000);
  }

  async function handleWorkspaceChange(payload: WorkspaceChangedPayload) {
    const affected = tabsStore.tabs.filter(
      (tab) => tab.path && payload.paths.includes(tab.path),
    );
    if (affected.length === 0) return;

    if (payload.kind === 'remove') {
      let hitCount = 0;
      for (const path of payload.paths) {
        const hits = tabsStore.dropPath(path);
        hitCount += hits.length;
      }
      if (hitCount > 0) {
        // 保留缓冲区并提示，不静默清空——用户可能还想把内容另存到别处
        showExternalWarning(
          hitCount === 1 ? '当前文件已在外部被删除' : `${hitCount} 个标签的文件已在外部被删除`,
        );
      }
      return;
    }

    if (payload.kind !== 'modify' && payload.kind !== 'create') {
      return;
    }

    // 只标记，不静默重载：是否采用磁盘版本由用户切换标签时决定。
    // 保存后 watcher 也会报 modify，切换检查时会用 mtime + 内容比较过滤这种自触发事件。
    for (const tab of affected) {
      if (tab.path) {
        tabsStore.markPendingExternalChange(tab.id, true);
      }
    }
    showExternalWarning(
      affected.length === 1
        ? '检测到外部修改，切换到该标签时可确认是否更新'
        : `检测到 ${affected.length} 个文件的外部修改，切换标签时可确认是否更新`,
    );
  }

  /** 统一记录弹窗生命周期，供窗口聚焦检查的冷却判断使用。 */
  async function withDialogOpen<T>(task: () => Promise<T>): Promise<T> {
    dialogOpen = true;
    try {
      return await task();
    } finally {
      dialogOpen = false;
      dialogClosedAt = Date.now();
    }
  }

  /** 干净标签的外部修改确认：更新 / 不更新。 */
  async function confirmExternalUpdateClean(label: string): Promise<boolean> {
    return withDialogOpen(async () => {
      const confirmed = await confirm(`文件“${label}”已在外部修改，是否更新编辑器内容？`, {
        title: '外部修改',
        kind: 'warning',
        okLabel: '更新',
        cancelLabel: '不更新',
      });
      return confirmed;
    });
  }

  /**
   * 脏标签的外部修改确认：使用外部版本 / 保留当前修改 / 取消。
   * 注意“更新”与“保存”互斥——选择外部版本会丢弃本地未保存修改，
   * 绝不能先保存再更新，否则会把外部修改反向覆盖。
   */
  async function confirmExternalUpdateDirty(label: string): Promise<'external' | 'local' | 'cancel'> {
    const UPDATE_LABEL = '使用外部版本';
    const KEEP_LABEL = '保留当前修改';
    const CANCEL_LABEL = '取消';
    const result = await withDialogOpen(() =>
      message(
        `文件“${label}”已在外部修改，而当前标签也有未保存修改。\n\n` +
          `选择“${UPDATE_LABEL}”将丢弃当前未保存修改并使用磁盘内容；\n` +
          `选择“${KEEP_LABEL}”保留当前内容，之后保存仍会提示冲突；\n` +
          `选择“${CANCEL_LABEL}”返回原标签。`,
        {
          title: '外部修改与未保存更改',
          kind: 'warning',
          buttons: { yes: UPDATE_LABEL, no: KEEP_LABEL, cancel: CANCEL_LABEL },
        },
      ),
    );
    if (result === UPDATE_LABEL || result === 'yes' || result === 'Yes') return 'external';
    if (result === KEEP_LABEL || result === 'no' || result === 'No') return 'local';
    return 'cancel';
  }

  let activationToken = 0;

  /**
   * 检查指定标签是否有待处理的外部修改，必要时让用户选择采用外部版本还是保留当前内容。
   * 切换标签与窗口重新激活共用此逻辑，避免两处行为不一致。
   * @param activateAfterCheck 检查完成后是否激活该标签；窗口聚焦检查传 false。
   */
  async function checkTabExternalChange(
    id: string,
    token: number,
    activateAfterCheck: boolean,
  ): Promise<void> {
    const target = tabsStore.tabs.find((tab) => tab.id === id);
    if (!target) return;

    const path = target.path;
    // 未命名标签、图片标签没有磁盘内容可比较，直接激活。
    if (!path || target.view.viewMode === 'image') {
      if (token === activationToken && activateAfterCheck) tabsStore.activate(id);
      return;
    }

    let diskModifiedMs: number | null;
    try {
      diskModifiedMs = await readDocumentModifiedTime(path);
    } catch (error) {
      // 读 mtime 失败不应阻止切换：沿用 watcher 的标记，由后续保存冲突保护兜底。
      console.warn('[tabs] 读取文件修改时间失败:', normalizeTauriError(error).message);
      if (token === activationToken && activateAfterCheck) tabsStore.activate(id);
      return;
    }

    const stillValid = () =>
      token === activationToken &&
      tabsStore.tabs.some((tab) => tab.id === id && tab.path === path);

    // 同一 mtime 的忽略决定持续有效；文件再次变化（mtime 改变）时才重新提示。
    if (diskModifiedMs !== null && diskModifiedMs === target.ignoredExternalModifiedMs) {
      if (stillValid()) {
        tabsStore.markPendingExternalChange(id, false);
        if (activateAfterCheck) tabsStore.activate(id);
      }
      return;
    }

    if (diskModifiedMs === null) {
      if (stillValid()) {
        tabsStore.dropPath(path);
        showExternalWarning('当前文件已在外部被删除，可用「另存为」保存缓冲区');
        if (activateAfterCheck) tabsStore.activate(id);
      }
      return;
    }

    const mtimeChanged = diskModifiedMs !== target.lastModifiedTime;
    let needsPrompt = mtimeChanged || target.pendingExternalChange;

    // mtime 相同但 watcher 有标记：读取内容确认是不是“同 mtime 的不同内容”。
    // 这能过滤自己保存后 watcher 回传的 modify 事件，也不会漏掉真实的同 mtime 修改。
    if (!mtimeChanged && target.pendingExternalChange) {
      try {
        const disk = await openDocument(path);
        if (stillValid()) {
          const same = normalizeTabContent(disk.content) === normalizeTabContent(target.content);
          if (same) {
            tabsStore.markPendingExternalChange(id, false);
            needsPrompt = false;
          }
        }
      } catch {
        // 读不到文件时保持提示，让用户在切换时明确选择。
        needsPrompt = true;
      }
    }

    if (!stillValid()) return;

    if (!needsPrompt) {
      if (activateAfterCheck) tabsStore.activate(id);
      return;
    }

    const label = basename(path) || path;
    if (target.isDirty) {
      const decision = await confirmExternalUpdateDirty(label);
      if (!stillValid()) return;
      if (decision === 'cancel') return;
      if (decision === 'local') {
        tabsStore.setIgnoredExternalModifiedMs(id, diskModifiedMs);
        if (activateAfterCheck) tabsStore.activate(id);
        return;
      }
      // 使用外部版本：丢弃本地未保存内容，直接读盘替换。
      if (!(await loadDocumentIntoTab(id, path, false))) return;
      if (stillValid()) {
        tabsStore.markPendingExternalChange(id, false);
        if (activateAfterCheck) tabsStore.activate(id);
      }
      return;
    }

    const update = await confirmExternalUpdateClean(label);
    if (!stillValid()) return;
    if (!update) {
      tabsStore.setIgnoredExternalModifiedMs(id, diskModifiedMs);
      if (activateAfterCheck) tabsStore.activate(id);
      return;
    }
    if (!(await loadDocumentIntoTab(id, path, false))) return;
    if (stillValid()) {
      tabsStore.markPendingExternalChange(id, false);
      if (activateAfterCheck) tabsStore.activate(id);
    }
  }

  /**
   * 统一 TAB 激活：切换前检查磁盘 mtime，必要时让用户确认是否采用外部版本。
   * 所有用户可见的标签切换入口都应先走这里，而不是直接 tabsStore.activate。
   */
  async function requestActivateTab(id: string): Promise<void> {
    const target = tabsStore.tabs.find((tab) => tab.id === id);
    if (!target) return;

    const alreadyActive = tabsStore.activeTabId === id;
    if (alreadyActive) {
      // 已激活时仍要检查一次：用户可能正在这个标签上，文件又被外部改成了新的 mtime。
      // 已忽略的 mtime 不变时直接返回，避免同一修改反复提示。
      const path = target.path;
      if (!path || target.view.viewMode === 'image' || target.ignoredExternalModifiedMs === null) {
        return;
      }
    }

    // 切走前先 flush，保证刚输入的 300ms 防抖内容计入脏状态判断。
    if (!alreadyActive) {
      options.flushTab?.(tabsStore.activeTabId);
    }

    await checkTabExternalChange(id, ++activationToken, true);
  }

  /** 窗口从非活动状态恢复时检查当前标签，不需要切换激活。 */
  async function checkActiveTabExternalChange(): Promise<void> {
    // 原生对话框弹出/关闭会让窗口反复 focus，冷却期内跳过，避免无限弹窗。
    if (dialogOpen || focusCheckInFlight || Date.now() - dialogClosedAt < DIALOG_FOCUS_COOLDOWN_MS) {
      return;
    }
    focusCheckInFlight = true;
    try {
      const tab = tabsStore.activeTab;
      if (!tab?.path) return;
      const key = `${tab.id}\u0000${tab.path}`;
      const promptedMtime = focusPrompted.get(key);
      if (promptedMtime !== undefined && promptedMtime === tab.lastModifiedTime) {
        // 这个 mtime 已经提示过：对话框里无论选了“保留/取消”，都不该因 focus 再问一次。
        return;
      }

      options.flushTab?.(tabsStore.activeTabId);
      await checkTabExternalChange(tabsStore.activeTabId, ++activationToken, false);

      // 记录本次检查时的 mtime；真正刷新 mtime 的分支会改 tab.lastModifiedTime，
      // 于是下一次外部修改产生新 mtime 时仍能正常提示。
      const after = tabsStore.tabs.find((item) => item.id === tab.id);
      if (after?.path) {
        focusPrompted.set(`${after.id}\u0000${after.path}`, after.lastModifiedTime ?? -1);
      }
    } finally {
      focusCheckInFlight = false;
    }
  }

  function updateAutoSaveStatus(messageText: string) {
    if (autoSaveStatusTimer) {
      clearTimeout(autoSaveStatusTimer);
    }

    const timestamp = Date.now();
    autoSaveStatus.value = {
      message: messageText,
      timestamp,
    };
    autoSaveStatusTimer = setTimeout(() => {
      if (autoSaveStatus.value?.timestamp === timestamp) {
        autoSaveStatus.value = null;
      }
    }, 2000);
  }

  function stopAutoSave() {
    if (autoSaveIntervalId) {
      clearInterval(autoSaveIntervalId);
      autoSaveIntervalId = null;
    }
  }

  watch(
    () => [settingsStore.settings.autoSave, settingsStore.settings.autoSaveInterval] as const,
    ([enabled, intervalSeconds]) => {
      stopAutoSave();
      if (!enabled) {
        return;
      }

      autoSaveIntervalId = setInterval(async () => {
        // 先把活动标签防抖中的内容落库，再扫全量脏标签（串行，避免 mtime 竞争）
        options.flushTab?.(tabsStore.activeTabId);
        const targets = tabsStore.tabs.filter((tab) => tab.isDirty && tab.path);
        if (targets.length === 0) return;

        let savedCount = 0;
        for (const target of targets) {
          // 自动保存传 auto：后端据此套用 5 分钟快照节流，避免每 30 秒一份快照
          if (await saveTab(target.id, false, 'auto')) savedCount += 1;
        }
        if (savedCount > 0) {
          updateAutoSaveStatus(
            savedCount === 1 ? '已自动保存' : `已自动保存 ${savedCount} 个文件`,
          );
        }
      }, intervalSeconds * 1000);
    },
    { immediate: true },
  );

  onUnmounted(() => {
    stopAutoSave();
    if (autoSaveStatusTimer) {
      clearTimeout(autoSaveStatusTimer);
    }
    clearExternalWarning();
  });

  return {
    autoSaveStatus,
    externalFileWarning,
    loadDocumentFromPath,
    /** 供会话恢复使用：把指定文件读进指定标签，失败不弹框（silent=true）。 */
    loadDocumentIntoTab: (tabId: string, path: string, silent = false) =>
      loadDocumentIntoTab(tabId, path, true, silent),
    openDocumentWithPrompt,
    handleNewDocument,
    createNewMarkdown,
    handleOpenDocument,
    saveCurrentDocument,
    saveCurrentDocumentAs,
    saveTab,
    saveAllTabs,
    requestCloseTab,
    closeAllTabs,
    closeOtherTabs,
    closeTabsToRight,
    closeTabsToLeft,
    closeSavedTabs,
    handleWorkspaceChange,
    requestActivateTab,
    checkActiveTabExternalChange,
  };
}
