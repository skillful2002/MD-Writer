/**
 * 把「移动后重写相对引用」落到磁盘上（未打开的文档）。
 *
 * 已打开的文档由 `useWorkspaceSession` 直接改内存缓冲（标脏、可复核、可撤销）；
 * 没打开的文档没有缓冲可审阅，只能就地重写——否则它们会保留一批指向旧路径的死链。
 *
 * 边界：
 *   - 只扫 Markdown（引用语法只在这里有）；隐藏目录（`.git` / `.obsidian` / `.images`）跳过；
 *   - 文件数有上限，避免一次拖动在大仓库里扫几千个文件；
 *   - 读不出来（非 UTF-8 / 权限）就跳过，绝不盲目回写；
 *   - 只有真的改出内容才写盘，且写入失败只跳过该文件。
 */
import { listWorkspaceEntries, readTextFile, writeTextFile } from './tauri/workspace';
import {
  reverseMapMovedPath,
  rewriteRelativeReferences,
  type MovedPathPair,
} from './reference-rewriter';

/** 单次移动最多扫描的 Markdown 文件数。 */
const DEFAULT_MAX_FILES = 600;

export interface WorkspaceRewriteOptions {
  rootFolder: string;
  moved: MovedPathPair[];
  /** 已打开标签的路径（走内存缓冲，不要再动磁盘） */
  skipPaths?: string[];
  maxFiles?: number;
}

export interface WorkspaceRewriteResult {
  /** 实际写入的文件数 */
  files: number;
  /** 改写的引用处数 */
  changes: number;
}

const toPosix = (value: string) => value.replace(/\\/g, '/');

async function collectMarkdownFiles(rootFolder: string, maxFiles: number): Promise<string[]> {
  const files: string[] = [];
  const queue: string[] = [rootFolder];

  while (queue.length > 0 && files.length < maxFiles) {
    const dir = queue.shift() as string;
    let entries;
    try {
      entries = await listWorkspaceEntries(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.kind === 'directory') {
        if (entry.name.startsWith('.')) continue;
        queue.push(entry.path);
        continue;
      }
      if (entry.kind !== 'markdown') continue;
      files.push(entry.path);
      if (files.length >= maxFiles) break;
    }
  }

  return files;
}

export async function rewriteWorkspaceReferences(
  options: WorkspaceRewriteOptions,
): Promise<WorkspaceRewriteResult> {
  if (!options.rootFolder || options.moved.length === 0) {
    return { files: 0, changes: 0 };
  }

  const skip = new Set((options.skipPaths ?? []).map(toPosix));
  const targets = await collectMarkdownFiles(
    options.rootFolder,
    options.maxFiles ?? DEFAULT_MAX_FILES,
  );

  let files = 0;
  let changes = 0;

  for (const path of targets) {
    if (skip.has(toPosix(path))) continue;

    let content: string;
    try {
      content = await readTextFile(path);
    } catch {
      continue;
    }

    // 文件自己也可能在被移动的子树里：反推它移动前的路径才能算对基准目录
    const before = reverseMapMovedPath(path, options.moved) ?? path;
    const result = rewriteRelativeReferences(content, {
      docPathBefore: before,
      docPathAfter: path,
      moved: options.moved,
    });
    if (result.changes === 0) continue;

    try {
      await writeTextFile(path, result.content);
    } catch {
      continue;
    }
    files += 1;
    changes += result.changes;
  }

  return { files, changes };
}
