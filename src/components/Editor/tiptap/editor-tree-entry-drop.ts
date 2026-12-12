import type { EditorView } from '@tiptap/pm/view';

import { basename, dirname, isAbsolutePath } from '../../../utils/path';
import { relativePathFrom, resolveDropPosition } from './editor-image-tree-drop';
import { emitImagePasteWarning } from './editor-image-paste';
import {
  isTreeEntryDrag,
  peekTreeEntry,
  takeTreeEntry,
  TREE_ENTRY_MIME,
  type TreeEntryDragPayload,
} from './tree-entry-drag';

/**
 * 文件树节点拖到编辑区的处理。
 *
 * 语义分工（落点决定行为）：
 * - 图片：不接管，交回 editor-image-drop 的原有插图逻辑；
 * - 目录：不处理（光标记为禁止，drop 只吃掉默认行为，不插入任何文本）；
 * - 拖的是当前文档自己：不处理，避免生成指向自己的 wikilink；
 * - 其余文件：插入 `<base>/...` 相对路径的 wikilink。
 */

function normalizeForCompare(path: string): string {
  const unified = path.replace(/\\/g, '/').replace(/\/+$/, '');
  // Windows 盘符路径不区分大小写；其余保持原样，避免在大小写敏感的文件系统上误判。
  return /^[A-Za-z]:\//.test(unified) ? unified.toLowerCase() : unified;
}

export function isSamePath(left: string, right: string): boolean {
  return normalizeForCompare(left) === normalizeForCompare(right);
}

/** 从 dataTransfer 读取载荷（pending 丢失时的兜底）。dragover 阶段通常读不到内容。 */
function readEntryFromDataTransfer(event: DragEvent): TreeEntryDragPayload | null {
  const raw = event.dataTransfer?.getData(TREE_ENTRY_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as TreeEntryDragPayload;
    if (parsed && typeof parsed.path === 'string' && typeof parsed.kind === 'string') {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function currentEntry(event: DragEvent): TreeEntryDragPayload | null {
  return peekTreeEntry() ?? readEntryFromDataTransfer(event);
}

/**
 * dragover 阶段决定光标反馈。返回 null 表示不是文件树拖拽，交给既有逻辑。
 * 'none' 让系统直接显示禁止光标，比「接受了但什么也不做」更清楚。
 */
export function resolveTreeEntryDropEffect(
  event: DragEvent,
  documentPath?: string | null,
): 'copy' | 'none' | null {
  if (!isTreeEntryDrag(event)) return null;

  const entry = currentEntry(event);
  // 类型可读但载荷暂不可读（跨进程拖拽的 dragover 阶段）时，先乐观放行。
  if (!entry) return 'copy';

  if (entry.kind === 'directory') return 'none';
  if (entry.kind !== 'image' && documentPath && isSamePath(entry.path, documentPath)) {
    return 'none';
  }
  return 'copy';
}

/** 把文件路径转成 wikilink target：相对文档目录，且必须带 ./ 前缀。 */
export function buildWikilinkTarget(baseDir: string, filePath: string): string {
  const relative = relativePathFrom(baseDir, filePath);
  if (isAbsolutePath(relative)) return relative;
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/** 在落点处插入一个 wikilink 行内节点。 */
export function insertWikilinkAtCoords(
  view: EditorView,
  event: DragEvent | null,
  target: string,
  alias: string,
): boolean {
  const wikilinkType = view.state.schema.nodes.wikilink;
  if (!wikilinkType) return false;

  const node = wikilinkType.create({ target, alias });
  const position = resolveDropPosition(view, event);

  try {
    view.dispatch(view.state.tr.insert(position, node).scrollIntoView());
  } catch {
    view.dispatch(view.state.tr.replaceSelectionWith(node).scrollIntoView());
  }
  return true;
}

/** 显示名：去掉扩展名的文件名；`.env` 这类点开头文件保留原名，避免别名被清空。 */
function aliasForPath(filePath: string): string {
  const name = basename(filePath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * 处理落到编辑区的文件树节点。返回 true 表示已接管（调用方应阻止默认行为）。
 * 图片返回 false，让 editor-image-drop 的原有插图逻辑接手。
 */
export function handleEditorTreeEntryDrop(
  view: EditorView,
  event: DragEvent,
  documentPath?: string | null,
): boolean {
  if (!isTreeEntryDrag(event)) return false;

  const entry = currentEntry(event);
  if (!entry) return false;

  // 图片：不消费 pending，交回原有逻辑（pending 由 dragend 统一清理）
  if (entry.kind === 'image') return false;

  event.preventDefault();
  takeTreeEntry();

  // 目录拖进编辑区不处理
  if (entry.kind === 'directory') return true;

  if (!documentPath) {
    emitImagePasteWarning('请先保存文档后再拖入文件引用。');
    return true;
  }

  // 自己不拖到自己：不生成指向当前文档的 wikilink
  if (isSamePath(entry.path, documentPath)) return true;

  const target = buildWikilinkTarget(dirname(documentPath), entry.path);
  const alias = aliasForPath(entry.path);
  insertWikilinkAtCoords(view, event, target, alias);
  return true;
}
