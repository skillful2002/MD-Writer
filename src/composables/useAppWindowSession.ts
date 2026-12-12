import type { Ref } from 'vue';
import { onUnmounted, watch } from 'vue';
import type { AppOpenPathsPayload } from '../services/tauri/events';
import {
  listenAppDropPaths,
  listenAppOpenPaths,
  listenWindowCloseRequested,
} from '../services/tauri/events';
import {
  claimDrop,
  classifyDroppedPaths,
  extractDropPaths,
  type DropChannel,
} from '../utils/drop-paths';
import {
  consumeStartupOpenRequest,
  consumeWindowOpenRequest,
  destroyCurrentWindow,
  isCurrentWindowFullscreen,
  notifyFrontendReady,
  openEditorWindow,
  setCurrentWindowFullscreen,
  setCurrentWindowTitle,
} from '../services/tauri/window';
import { saveAllWindowState } from '../services/tauri/window-state';
import { confirmUnsavedChanges } from './unsavedChanges';

export { confirmUnsavedChanges };

interface AppWindowSessionOptions {
  openDocument: (path: string) => void | Promise<void>;
  /** 拖入图片：导入到当前文档的 .images/ 并插入引用。 */
  insertImage?: (path: string) => void | Promise<void>;
  /** 拖入文件夹：作为工作区根目录打开。 */
  openFolder?: (path: string) => void | Promise<void>;
  /** 未保存的标签（文件名用于确认框）。 */
  getDirtyTabs: () => { id: string; name: string }[];
  /** 保存全部脏标签，任一失败即中止关闭窗口。 */
  saveAllDocuments: () => Promise<boolean>;
  /**
   * 恢复上次会话。**必须早于启动打开参数**：否则先开的文件会被恢复的会话覆盖。
   */
  restoreSession?: () => Promise<void>;
  /** 关闭窗口前把会话落盘（含未保存内容与光标位置）。 */
  flushSession?: () => Promise<void>;
  windowTitle: Ref<string>;
}


export function useAppWindowSession(options: AppWindowSessionOptions) {
  let unlistenAppOpenPaths: (() => void) | null = null;
  let unlistenCloseRequest: (() => void) | null = null;
  let unlistenDropPaths: (() => void) | null = null;
  let removeDragOverListener: (() => void) | null = null;
  let removeDropListener: (() => void) | null = null;
  let stopTitleWatcher: (() => void) | null = null;

  // Cmd+Q 会同时触发「菜单 app.quit」和「窗口 CloseRequested」两条路径，
  // 二者都会走到 handleCloseRequest。用互斥标记让并发调用合并为一次，
  // 避免弹出重复的"未保存的更改/确认放弃更改"对话框。
  let closeInProgress = false;

  async function handleOpenPayload(payload: AppOpenPathsPayload | null | undefined) {
    const paths = payload?.paths ?? [];
    // 一次拖入 / 启动参数带多个文件：每个都开成标签
    for (const path of paths) {
      await options.openDocument(path);
    }
  }

  async function handleCloseRequest() {
    if (closeInProgress) {
      return;
    }
    closeInProgress = true;
    try {
      const dirtyTabs = options.getDirtyTabs();
      if (dirtyTabs.length > 0) {
        const result = await confirmUnsavedChanges(dirtyTabs.map((tab) => tab.name));
        if (result === 'cancel') {
          return;
        }
        if (result === 'save') {
          const saved = await options.saveAllDocuments();
          if (!saved) {
            return;
          }
        }
      }

      await options.flushSession?.();
      await saveAllWindowState().catch(() => undefined);
      await destroyCurrentWindow();
    } finally {
      closeInProgress = false;
    }
  }

  /** 按拖入路径类型分派，入口包括原生拖放事件与 HTML5 drop 兜底。 */
  async function handleDropPaths(paths: string[], channel: DropChannel) {
    // 同一次拖拽若已被另一个通道处理（编辑器拖入插图等），这里不再重复处理。
    if (paths.length === 0 || claimDrop(paths, channel)) return;
    const { documents, images, folders } = classifyDroppedPaths(paths);
    for (const path of documents) {
      await options.openDocument(path);
    }
    for (const path of images) {
      await options.insertImage?.(path);
    }
    for (const path of folders) {
      await options.openFolder?.(path);
    }
  }

  async function setupDragDrop() {
    const preventNavigation = (event: DragEvent) => {
      event.preventDefault();
    };
    // 原生拖放事件未送达时（如 Windows 为保留 HTML5 拖放而关闭了原生 handler），
    // 从 DataTransfer 的 file:// URL 兜底取路径；取不到则保持原有行为不变。
    const onDocumentDrop = (event: DragEvent) => {
      const paths = extractDropPaths(event.dataTransfer);
      if (paths.length > 0) void handleDropPaths(paths, 'dom-fallback');
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('dragover', preventNavigation);
      document.addEventListener('drop', preventNavigation);
      document.addEventListener('drop', onDocumentDrop, true);
      removeDragOverListener = () => {
        document.removeEventListener('dragover', preventNavigation);
      };
      removeDropListener = () => {
        document.removeEventListener('drop', preventNavigation);
        document.removeEventListener('drop', onDocumentDrop, true);
      };
    }

    unlistenDropPaths = await listenAppDropPaths(async (paths) => {
      await handleDropPaths(paths ?? [], 'native');
    });
  }

  async function setup() {
    stopTitleWatcher = watch(
      options.windowTitle,
      (title) => {
        setCurrentWindowTitle(title).catch((error: string) => {
          if (!String(error).includes('window.set_title not allowed')) {
            console.error('Failed to set window title:', error);
          }
        });
      },
      { immediate: true },
    );

    unlistenAppOpenPaths = await listenAppOpenPaths(handleOpenPayload);
    unlistenCloseRequest = await listenWindowCloseRequested(async () => {
      await handleCloseRequest();
    });

    // 顺序关键：先恢复上次会话，再叠加启动参数 / 第二个窗口带来的文件
    await options.restoreSession?.();
    await handleOpenPayload(await consumeStartupOpenRequest());
    await handleOpenPayload(await consumeWindowOpenRequest());
    await setupDragDrop();
    await handleOpenPayload(await notifyFrontendReady());
  }

  function cleanup() {
    unlistenAppOpenPaths?.();
    unlistenAppOpenPaths = null;
    unlistenCloseRequest?.();
    unlistenCloseRequest = null;
    unlistenDropPaths?.();
    unlistenDropPaths = null;
    removeDragOverListener?.();
    removeDragOverListener = null;
    removeDropListener?.();
    removeDropListener = null;
    stopTitleWatcher?.();
    stopTitleWatcher = null;
  }

  async function handleOpenEditorWindow(path?: string) {
    await openEditorWindow(path);
  }

  async function toggleFullscreen() {
    await setCurrentWindowFullscreen(!(await isCurrentWindowFullscreen()));
  }

  async function handleQuit() {
    await handleCloseRequest();
  }

  onUnmounted(cleanup);

  return {
    setup,
    cleanup,
    handleOpenEditorWindow,
    toggleFullscreen,
    handleQuit,
  };
}
