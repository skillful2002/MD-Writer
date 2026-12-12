import { CODE_FILE_DROP_PATTERN, isCodeFilePath } from './code-language';

/** 可直接打开的文档类型：与 Rust 侧文件树白名单 + 代码文件识别保持一致。 */
const DOCUMENT_DROP_PATTERN = /\.(md|markdown|txt)$/i;

/** 拖入即插入文档的图片类型，与 editor-image-drop.ts 的 OS_IMAGE_EXTENSIONS 一致。 */
const IMAGE_DROP_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'bmp',
]);

export interface ClassifiedDropPaths {
  /** 直接打开为标签的文档 / 代码文件。 */
  documents: string[];
  /** 导入 .images/ 后插入当前文档的图片。 */
  images: string[];
  /** 作为工作区根目录打开的文件夹（无扩展名的路径按目录处理）。 */
  folders: string[];
}

export function isDocumentDropPath(path: string): boolean {
  return (
    DOCUMENT_DROP_PATTERN.test(path) ||
    CODE_FILE_DROP_PATTERN.test(path) ||
    isCodeFilePath(path)
  );
}

export function isImageDropPath(path: string): boolean {
  const ext = path.split(/[\\/]/).pop()?.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_DROP_EXTENSIONS.has(ext);
}

/** 无扩展名的拖入路径视为文件夹；带未知扩展名的路径一律忽略。 */
function looksLikeFolder(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1;
}

export function classifyDroppedPaths(paths: string[]): ClassifiedDropPaths {
  const result: ClassifiedDropPaths = { documents: [], images: [], folders: [] };
  for (const path of paths) {
    if (isDocumentDropPath(path)) result.documents.push(path);
    else if (isImageDropPath(path)) result.images.push(path);
    else if (looksLikeFolder(path)) result.folders.push(path);
  }
  return result;
}

export function pathBaseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export type DropChannel = 'dom' | 'native' | 'dom-fallback';

// ── 双通道去重 ────────────────────────────────────────────────
// macOS 上原生拖放（app-drop-paths 事件）与 HTML5 drop 兜底可能在同一次拖拽中
// 都到达前端；两者都处理会重复插图 / 重复开标签。这里按「文件名集合 +
// 时间窗」认领一次拖拽，先到的通道生效，后到的通道被跳过，与到达顺序无关。
const CLAIM_WINDOW_MS = 1500;

let recentClaim: { at: number; names: Set<string>; channel: DropChannel } | null = null;

/**
 * 认领一次拖拽。返回 true 表示同一次拖拽已被另一通道处理，本次应跳过。
 * 认领记录保留到时间窗结束（不随命中清除）：一次拖拽可能同时触发
 * dom-fallback、native、dom 三个通道，必须保证只有第一个通道真正处理。
 */
export function claimDrop(names: string[], channel: DropChannel, now = Date.now()): boolean {
  const claimedNames = new Set(names.map(pathBaseName));
  if (recentClaim && Math.abs(now - recentClaim.at) > CLAIM_WINDOW_MS) {
    recentClaim = null;
  }
  if (
    recentClaim &&
    recentClaim.channel !== channel &&
    Array.from(claimedNames).some((name) => recentClaim!.names.has(name))
  ) {
    return true;
  }
  recentClaim = { at: now, names: claimedNames, channel };
  return false;
}

/** 仅供测试：清空认领记录。 */
export function resetDropClaims() {
  recentClaim = null;
}

/**
 * 从 HTML5 DataTransfer 尽力提取本地绝对路径（原生拖放通道未启用/未送达时的兜底）。
 * 浏览器只保证 `files` 里能拿到文件名与字节，路径依赖宿主在 uri-list 中给出的 file:// URL。
 */
export function extractDropPaths(dataTransfer: DataTransfer | null): string[] {
  if (!dataTransfer) return [];
  const raw = [
    dataTransfer.getData('text/uri-list'),
    dataTransfer.getData('public.file-url'),
    dataTransfer.getData('URL'),
  ].join('\n');

  const paths: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#') || !text.startsWith('file://')) continue;
    try {
      const url = new URL(text);
      let path = decodeURIComponent(url.pathname);
      // Windows file URL 形如 file:///C:/Users/...，去掉前导斜杠还原盘符路径
      if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
      if (path) paths.push(path);
    } catch {
      // 非法 URL 忽略
    }
  }
  return paths;
}
