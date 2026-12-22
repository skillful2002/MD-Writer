import { computed, onUnmounted, ref } from 'vue';
import { message, open } from '../services/tauri/dialog';
import type { WorkspaceChangedPayload } from '../services/tauri/events';
import { listenWorkspaceChanged } from '../services/tauri/events';
import {
  createWorkspaceEntry,
  listWorkspaceEntries,
  moveWorkspaceEntry,
  renameWorkspaceEntry,
  revealWorkspaceEntry,
  trashWorkspaceEntry,
  unwatchWorkspace,
  watchWorkspace,
  type WorkspaceEntry,
} from '../services/tauri/workspace';
import { useTabsStore } from '../stores/tabs';
import { useFoldedHeadingsStore } from '../stores/foldedHeadings';
import { wikilinkResolver } from '../services/wikilink-resolver';
import {
  reverseMapMovedPath,
  rewriteRelativeReferences,
  type MovedPathPair,
} from '../services/reference-rewriter';
import { rewriteWorkspaceReferences } from '../services/reference-rewriter-io';

export interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  is_md: boolean;
  is_txt: boolean;
  is_image: boolean;
  is_code: boolean;
  expanded: boolean;
  children: TreeNode[] | null;
}

interface WorkspaceSessionOptions {
  openDocument: (path: string) => void | Promise<void>;
  /** 应用内删除文件后的额外通知（多标签后由 tabs.dropPath 统一处理，可选）。 */
  onCurrentDocumentDeleted?: () => void;
  onWorkspaceChanged?: (payload: WorkspaceChangedPayload) => void | Promise<void>;
}

function workspaceEntryToTreeNode(entry: WorkspaceEntry): TreeNode {
  return {
    name: entry.name,
    path: entry.path,
    is_dir: entry.kind === 'directory',
    is_md: entry.kind === 'markdown',
    is_txt: entry.kind === 'text',
    is_image: entry.kind === 'image',
    is_code: entry.kind === 'code',
    expanded: false,
    children: entry.kind === 'directory' ? null : [],
  };
}

/** 从当前树重建 wikilink basename 索引 */
function rebuildWikilinkIndex(nodes: TreeNode[]) {
  wikilinkResolver.buildFromTree(nodes);
}

function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) {
      return node;
    }
    if (node.is_dir && node.children) {
      const found = findNode(node.children, path);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function mergeChildren(nextEntries: WorkspaceEntry[], previousNodes: TreeNode[]): TreeNode[] {
  const previousMap = new Map(previousNodes.map((node) => [node.path, node]));
  return nextEntries.map((entry) => {
    const previousNode = previousMap.get(entry.path);
    if (previousNode && previousNode.is_dir) {
      return {
        ...workspaceEntryToTreeNode(entry),
        expanded: previousNode.expanded,
        children: previousNode.children,
      };
    }
    return workspaceEntryToTreeNode(entry);
  });
}

async function refreshExpandedNodes(nodes: TreeNode[]) {
  for (const node of nodes) {
    if (!node.is_dir || !node.expanded) {
      continue;
    }

    try {
      const children = await listWorkspaceEntries(node.path);
      node.children = mergeChildren(children, node.children ?? []);
      await refreshExpandedNodes(node.children);
    } catch {
      continue;
    }
  }
}

export function useWorkspaceSession(options: WorkspaceSessionOptions) {
  const tabsStore = useTabsStore();
  const foldedHeadingsStore = useFoldedHeadingsStore();

  const rootFolder = ref<string | null>(null);
  const treeNodes = ref<TreeNode[]>([]);
  const pendingRenamePath = ref<string | null>(null);
  const watchedFolder = ref<string | null>(null);

  let unlistenWorkspace: (() => void) | null = null;

  const flatAllNodes = computed(() => {
    const nodes: TreeNode[] = [];
    const collect = (items: TreeNode[]) => {
      for (const item of items) {
        nodes.push(item);
        if (item.is_dir && item.children) {
          collect(item.children);
        }
      }
    };
    collect(treeNodes.value);
    return nodes;
  });

  const flatFiles = computed(() => flatAllNodes.value.filter((node) => !node.is_dir));

  async function loadWorkspace(rootPath: string, silentOnError = false) {
    try {
      const entries = await listWorkspaceEntries(rootPath);
      rootFolder.value = rootPath;
      treeNodes.value = entries.map(workspaceEntryToTreeNode);
      rebuildWikilinkIndex(treeNodes.value);

      if (watchedFolder.value && watchedFolder.value !== rootPath) {
        await unwatchWorkspace(watchedFolder.value);
      }
      if (watchedFolder.value !== rootPath) {
        await watchWorkspace(rootPath);
        watchedFolder.value = rootPath;
      }
      return true;
    } catch (error) {
      console.error('Failed to load workspace:', error);
      if (!silentOnError) {
        await message(`读取文件夹失败: ${String(error)}`, { title: '错误', kind: 'error' });
      }
      return false;
    }
  }

  async function openWorkspacePicker(): Promise<string | null> {
    const selected = await open({ directory: true, title: '选择文件夹' });
    if (!selected || typeof selected !== 'string') {
      return null;
    }
    const ok = await loadWorkspace(selected);
    return ok ? selected : null;
  }

  async function toggleDir(path: string) {
    const node = findNode(treeNodes.value, path);
    if (!node || !node.is_dir) {
      return;
    }

    if (node.expanded) {
      node.expanded = false;
      return;
    }

    if (node.children === null) {
      try {
        const children = await listWorkspaceEntries(node.path);
        node.children = children.map(workspaceEntryToTreeNode);
      } catch {
        node.children = [];
      }
    }
    node.expanded = true;
    rebuildWikilinkIndex(treeNodes.value);
  }

  async function refreshTree() {
    if (!rootFolder.value) {
      return;
    }

    try {
      const entries = await listWorkspaceEntries(rootFolder.value);
      treeNodes.value = mergeChildren(entries, treeNodes.value);
      await refreshExpandedNodes(treeNodes.value);
      rebuildWikilinkIndex(treeNodes.value);
    } catch {
      return;
    }
  }

  /**
   * 把标签路径与标题折叠记录从 oldPath 迁到 newPath。
   * 重命名与移动共用：目录场景下 oldPath 是子树根，需要整棵子树一起改写。
   */
  function migrateEntryPaths(oldPath: string, newPath: string) {
    const folderPrefix = oldPath.endsWith('/') || oldPath.endsWith('\\') ? oldPath : `${oldPath}/`;
    const folderPrefixAlt = oldPath.endsWith('\\') ? `${oldPath}/` : `${oldPath}\\`;
    for (const tab of [...tabsStore.tabs]) {
      if (!tab.path) continue;
      if (tab.path === oldPath) {
        foldedHeadingsStore.migratePath(tab.path, newPath);
        tabsStore.resolvePath(tab.id, newPath);
        continue;
      }
      const prefix = tab.path.startsWith(folderPrefix)
        ? folderPrefix
        : tab.path.startsWith(folderPrefixAlt)
          ? folderPrefixAlt
          : null;
      if (!prefix) continue;
      const nextPath = `${newPath}/${tab.path.slice(prefix.length)}`;
      foldedHeadingsStore.migratePath(tab.path, nextPath);
      tabsStore.resolvePath(tab.id, nextPath);
    }
  }

  async function renameEntry(path: string, newName: string) {
    try {
      const renamed = await renameWorkspaceEntry(path, newName);
      await refreshTree();
      // 所有指向旧路径的标签一起改（重命名目录时，目录内标签也要跟着改）。
      // 折叠状态按路径存，路径变了要一并迁移，否则折叠记录成为孤儿。
      migrateEntryPaths(path, renamed.path);
      await reportHistoryWarning(renamed.historyWarning);
    } catch (error) {
      await message(`重命名失败: ${String(error)}`, { title: '错误', kind: 'error' });
    }
  }

  /**
   * 历史快照同步失败：文件操作已经成功，这里只做提示，绝不能把结果报成失败。
   * 出现频率极低（磁盘只读、回收站不可用），用模态框提醒一次是值得的——
   * 否则用户会以为历史版本还在，需要时才发现丢了。
   */
  async function reportHistoryWarning(warning?: string) {
    if (!warning) return;
    console.warn('[workspace] 历史版本同步失败:', warning);
    await message(warning, { title: '历史版本', kind: 'warning' });
  }

  /**
   * 移动后重写正文里的相对路径引用。
   *
   * 已打开的文档改内存缓冲并标脏（可复核、可撤销，随保存落盘）；
   * 没打开的 Markdown 只能就地重写，否则会留着一批指向旧路径的死链。
   */
  async function rewriteReferencesAfterMove(pairs: MovedPathPair[]) {
    let tabChanges = 0;
    let tabCount = 0;
    const openPaths: string[] = [];

    for (const tab of [...tabsStore.tabs]) {
      if (!tab.path) continue;
      openPaths.push(tab.path);
      // 标签路径此时已迁移到新位置，反推移动前的路径才能算对基准目录
      const before = reverseMapMovedPath(tab.path, pairs) ?? tab.path;
      const result = rewriteRelativeReferences(tab.content, {
        docPathBefore: before,
        docPathAfter: tab.path,
        moved: pairs,
      });
      if (result.changes === 0) continue;
      tabChanges += result.changes;
      tabCount += 1;
      // 必须先标「用户编辑」再写内容：syncEditorContent 只对脏标签保留原基准，
      // 顺序反了这次改写会被当成已保存，静默丢失。
      tabsStore.markUserEdit(tab.id);
      tabsStore.updateContent(tab.id, result.content);
    }

    const disk = rootFolder.value
      ? await rewriteWorkspaceReferences({
          rootFolder: rootFolder.value,
          moved: pairs,
          skipPaths: openPaths,
        })
      : { files: 0, changes: 0 };

    if (tabChanges === 0 && disk.changes === 0) return;

    const parts: string[] = [];
    if (tabChanges > 0) parts.push(`${tabCount} 个已打开文档中的 ${tabChanges} 处`);
    if (disk.files > 0) parts.push(`${disk.files} 个文件中（已落盘）的 ${disk.changes} 处`);
    await message(
      `已自动重写相对路径引用：${parts.join('，')}。打开的文档已标记为未保存，保存后生效。`,
      { title: '引用已更新', kind: 'info' },
    );
  }

  /**
   * 把文件/目录移动到另一个目录（文件树拖动）。
   *
   * 后端判定「目标就是原目录」时会原样返回源路径，此时不做任何刷新与迁移，
   * 避免空移动触发一次 watcher 往返。移动完成后会重写正文里的相对路径引用。
   */
  async function moveEntry(sourcePath: string, targetDir: string) {
    try {
      const moved = await moveWorkspaceEntry(sourcePath, targetDir);
      if (moved.path === sourcePath) return;
      await refreshTree();
      migrateEntryPaths(sourcePath, moved.path);
      // 目标目录若是折叠的，移动后文件会「凭空消失」——强制展开并重新列举一次，
      // 保证用户能立刻看到搬过去的东西。
      const targetNode = findNode(treeNodes.value, targetDir);
      if (targetNode?.is_dir) {
        try {
          const children = await listWorkspaceEntries(targetNode.path);
          targetNode.children = mergeChildren(children, targetNode.children ?? []);
        } catch {
          targetNode.children = targetNode.children ?? [];
        }
        targetNode.expanded = true;
        rebuildWikilinkIndex(treeNodes.value);
      }
      try {
        await rewriteReferencesAfterMove([{ from: sourcePath, to: moved.path }]);
      } catch (error) {
        // 引用重写属于移动的附加动作：失败不该把「移动成功」报成失败
        console.warn('[workspace] 重写相对引用失败:', error);
      }
      await reportHistoryWarning(moved.historyWarning);
    } catch (error) {
      await message(`移动失败: ${String(error)}`, { title: '错误', kind: 'error' });
    }
  }

  async function deleteEntry(path: string) {
    try {
      const result = await trashWorkspaceEntry(path);
      await refreshTree();
      // 历史清理失败不影响删除结果，但要说清「历史没跟文档一起进回收站」
      await reportHistoryWarning(result?.historyWarning);
      // 保留缓冲区，只打「文件已删除」标记：用户可能还想把内容另存到别处
      const hitIds = tabsStore.dropPath(path);
      if (hitIds.length > 0) {
        options.onCurrentDocumentDeleted?.();
        await message(
          hitIds.length === 1
            ? '文件已被删除，编辑器里保留了未保存的内容。'
            : `${hitIds.length} 个标签的文件已被删除，编辑器里保留了未保存的内容。`,
          { title: '文件已删除', kind: 'info' },
        );
      }
    } catch (error) {
      await message(`删除失败: ${String(error)}`, { title: '错误', kind: 'error' });
    }
  }

  async function createEntry(
    name: string,
    isFolder: boolean,
    targetDir = rootFolder.value,
  ) {
    if (!targetDir) {
      return;
    }

    if (name === '__AUTO_RENAME__' && !isFolder) {
      return createUntitledFile(targetDir);
    }

    try {
      const created = await createWorkspaceEntry(targetDir, isFolder ? 'folder' : 'file', name);
      await refreshTree();
      if (!isFolder) {
        await options.openDocument(created.path);
      }
    } catch (error) {
      await message(`创建失败: ${String(error)}`, { title: '错误', kind: 'error' });
    }
  }

  async function createUntitledFile(targetDir: string) {
    try {
      const created = await createWorkspaceEntry(targetDir, 'file', '未命名.md');
      await refreshTree();
      await options.openDocument(created.path);
      pendingRenamePath.value = created.path;
    } catch (error) {
      await message(`创建失败: ${String(error)}`, { title: '错误', kind: 'error' });
    }
  }

  function handleRenameCompleted() {
    pendingRenamePath.value = null;
  }

  async function revealInFinder(path: string) {
    try {
      await revealWorkspaceEntry(path);
    } catch (error) {
      await message(`无法在文件管理器中显示: ${String(error)}`, {
        title: '错误',
        kind: 'error',
      });
    }
  }

  function syncWorkspaceFromDocumentPath(filePath: string | null) {
    if (!filePath || rootFolder.value) {
      return;
    }

    const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    if (lastSlash === -1) {
      return;
    }

    const folder = filePath.slice(0, lastSlash);
    if (folder) {
      void loadWorkspace(folder);
    }
  }

  async function setup() {
    unlistenWorkspace = await listenWorkspaceChanged(async (payload) => {
      if (!rootFolder.value || payload.rootPath !== rootFolder.value) {
        return;
      }

      await refreshTree();
      await options.onWorkspaceChanged?.(payload);
    });
  }

  function closeWorkspace() {
    if (watchedFolder.value) {
      void unwatchWorkspace(watchedFolder.value);
      watchedFolder.value = null;
    }
    rootFolder.value = null;
    treeNodes.value = [];
    wikilinkResolver.clear();
  }

  function cleanup() {
    unlistenWorkspace?.();
    unlistenWorkspace = null;
    if (watchedFolder.value) {
      void unwatchWorkspace(watchedFolder.value);
      watchedFolder.value = null;
    }
  }

  onUnmounted(cleanup);

  return {
    rootFolder,
    treeNodes,
    flatFiles,
    pendingRenamePath,
    loadWorkspace,
    openWorkspacePicker,
    toggleDir,
    refreshTree,
    renameEntry,
    moveEntry,
    deleteEntry,
    createEntry,
    handleRenameCompleted,
    revealInFinder,
    syncWorkspaceFromDocumentPath,
    closeWorkspace,
    setup,
    cleanup,
  };
}
