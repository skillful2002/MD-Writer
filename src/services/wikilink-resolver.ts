/**
 * Wikilink basename 解析器
 *
 * 维护一个 basename → 文件路径的索引，用于将 [[Page Name]] 解析为实际文件。
 * 索引从工作区文件树递归构建，当文件树变化时重建。
 *
 * 解析规则：
 * 1. target 以 ./ ../ / 开头或包含 / → 视为相对/绝对路径；调用方传入 baseDir 时
 *    拼成绝对路径（`./notes/a.md` → `<baseDir>/notes/a.md`），否则原样返回
 * 2. 否则按 basename 精确匹配（大小写敏感）查找索引
 * 3. 找不到 → 返回 null（未解析的 wikilink）
 */

import { isAbsolutePath, resolveFrom } from '../utils/path';

export interface WikilinkIndexEntry {
  /** basename（不含扩展名），如 "My Page" */
  basename: string;
  /** 文件完整路径 */
  path: string;
}

type IndexMap = Map<string, string>;

class WikilinkResolver {
  private index: IndexMap = new Map();

  /**
   * 从文件树递归构建索引。
   * 只收录 markdown 文件（.md / .markdown）。
   */
  buildFromTree(nodes: readonly { is_dir: boolean; is_md: boolean; path: string; children?: readonly unknown[] | null }[]): void {
    this.index.clear();
    this.collectFromNodes(nodes);
  }

  private collectFromNodes(nodes: readonly { is_dir: boolean; is_md: boolean; path: string; children?: readonly unknown[] | null }[]): void {
    for (const node of nodes) {
      if (node.is_dir && node.children) {
        this.collectFromNodes(node.children as { is_dir: boolean; is_md: boolean; path: string; children?: readonly unknown[] | null }[]);
      } else if (node.is_md) {
        const basename = basenameWithoutExtension(node.path);
        if (basename) {
          this.index.set(basename, node.path);
        }
      }
    }
  }

  /** 清空索引 */
  clear(): void {
    this.index.clear();
  }

  /**
   * 解析 wikilink target 为文件路径。
   *
   * @param target wikilink 文本，如 "My Page" 或 "./Other.md"
   * @param baseDir 当前文档所在目录。传入时，路径型 target 会拼成绝对路径
   *   （`./notes/a.md` → `<baseDir>/notes/a.md`）；不传则原样返回，保持旧行为。
   * @returns 解析到的文件路径；未解析返回 null
   */
  resolve(target: string, baseDir?: string): string | null {
    const trimmed = target.trim();
    if (!trimmed) return null;

    // 相对/绝对路径：有 baseDir 时拼成绝对路径，否则原样返回
    if (isPathLike(trimmed)) {
      return baseDir ? resolveFrom(baseDir, trimmed) : trimmed;
    }

    // basename 精确匹配（target 可能带 .md / .markdown 扩展名，也去掉）
    const key = basenameWithoutExtension(trimmed);
    return this.index.get(key) ?? null;
  }

  /** 索引大小（测试用） */
  get size(): number {
    return this.index.size;
  }
}

function isPathLike(target: string): boolean {
  return (
    isAbsolutePath(target) ||
    target.startsWith('./') ||
    target.startsWith('../') ||
    target.includes('/') ||
    target.includes('\\')
  );
}

function basenameWithoutExtension(path: string): string {
  // 提取文件名（不含目录）
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const fileName = slash === -1 ? path : path.slice(slash + 1);
  // 去掉扩展名
  const dot = fileName.lastIndexOf('.');
  if (dot > 0) {
    return fileName.slice(0, dot);
  }
  return fileName;
}

/** 单例 */
export const wikilinkResolver = new WikilinkResolver();
