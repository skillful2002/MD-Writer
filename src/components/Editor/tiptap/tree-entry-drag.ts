import { dirname } from '../../../utils/path';
import { clearTreeImageDragData, setTreeImageDragData } from './editor-image-tree-drop';

/**
 * 文件树拖拽的统一契约。
 *
 * 一次拖动只写一种自定义 MIME，**语义由落点决定**：
 * 拖到编辑区 = 插入引用（见 editor-tree-entry-drop.ts），拖到目录节点 = 移动（见 canMoveInto）。
 * 这样用户不需要记修饰键，也不会出现「图片既能插图又能移动」的二义性。
 */
export const TREE_ENTRY_MIME = 'application/x-markdowned-tree-entry';

export type TreeEntryKind = 'image' | 'markdown' | 'text' | 'code' | 'directory';

export interface TreeEntryDragPayload {
  path: string;
  kind: TreeEntryKind;
}

/**
 * 同源拖拽（文件树 -> 编辑器）时，Tauri/macOS 的 WKWebView 常在 drop 阶段把
 * dataTransfer 清空，导致读不到载荷。拖拽两端都在本应用内，因此在 dragstart 时
 * 暂存到模块级变量，drop 时直接读取（与图片拖拽同一套兜底思路）。
 */
let pendingTreeEntry: TreeEntryDragPayload | null = null;

/** 拖拽开始时写入 dataTransfer，并暂存一份供 drop 阶段兜底。 */
export function setTreeEntryDragData(event: DragEvent, payload: TreeEntryDragPayload) {
  const dataTransfer = event.dataTransfer;
  if (dataTransfer) {
    dataTransfer.effectAllowed = 'copyMove';
    dataTransfer.setData(TREE_ENTRY_MIME, JSON.stringify(payload));
    dataTransfer.setData('text/plain', payload.path);
  }
  pendingTreeEntry = payload;

  // 图片额外走原来的 MIME，保证「拖图片进编辑器插图」链路零改动。
  if (payload.kind === 'image') {
    setTreeImageDragData(event, payload.path);
  }
}

/** 拖拽结束（含取消）时清理，避免影响后续拖拽。 */
export function clearTreeEntryDragData() {
  pendingTreeEntry = null;
  clearTreeImageDragData();
}

/** 只读查看当前拖拽载荷（dragover 阶段判落点用，不消费）。 */
export function peekTreeEntry(): TreeEntryDragPayload | null {
  return pendingTreeEntry;
}

/** 取出并清空当前拖拽载荷（真正处理完落点后调用）。 */
export function takeTreeEntry(): TreeEntryDragPayload | null {
  const entry = pendingTreeEntry;
  pendingTreeEntry = null;
  return entry;
}

/** dragover 阶段仅凭 types 也能判断是否为本应用内的文件树拖拽。 */
export function isTreeEntryDrag(event: DragEvent): boolean {
  if (pendingTreeEntry) return true;
  const types = event.dataTransfer?.types;
  return !!types && Array.from(types).includes(TREE_ENTRY_MIME);
}

/**
 * 文件树某一行的「目标目录」。
 *
 * 目录行落点就是它自己；**文件行也算落点**，落到该文件所在的文件夹——
 * 否则整个列表里只有目录行能接，拖动时的瞄准成本太高。
 * 返回 null 表示这一行没有可用目标（路径取不到父目录）。
 */
export function resolveDropTargetDir(node: { path: string; is_dir: boolean }): string | null {
  if (node.is_dir) return node.path || null;
  return dirname(node.path) || null;
}

/** 去掉末尾分隔符，用于「已在目标目录里」的判断。 */
function stripTrailingSeparator(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/, '') : path;
}

/**
 * 判断某个条目能否移动到目标目录（纯路径判断，不发 IPC）。
 *
 * 拦住三类无意义/危险落点：
 *   1. 目标就是条目自己（目录拖到自己身上）；
 *   2. 条目已经在目标目录里（移动是空操作，没必要触发一次磁盘写 + watcher 刷新）；
 *   3. 目录拖进自己的子树（会把整棵子树套进自己里面）。
 */
export function canMoveInto(
  entry: { path: string; kind: TreeEntryKind },
  targetDir: string,
): boolean {
  if (!targetDir || !entry.path) return false;

  const source = stripTrailingSeparator(entry.path);
  const target = stripTrailingSeparator(targetDir);
  if (source === target) return false;

  const sourceDir = dirname(source);
  if (sourceDir && stripTrailingSeparator(sourceDir) === target) return false;

  if (entry.kind === 'directory') {
    if (target === source) return false;
    const prefix = `${source}/`;
    const prefixAlt = `${source}\\`;
    if (target.startsWith(prefix) || target.startsWith(prefixAlt)) return false;
  }

  return true;
}

