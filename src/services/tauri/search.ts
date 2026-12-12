import { invokeCommand } from './client';
import { TAURI_COMMANDS } from './command-names';

/** 有未保存改动的标签内容：按路径覆盖磁盘内容参与搜索。 */
export interface SearchBufferOverride {
  path: string;
  content: string;
}

export interface SearchOptions {
  /** 前端生成的请求 id，用于精确取消（多窗口互不干扰）。 */
  requestId: string;
  rootPath: string;
  query: string;
  caseSensitive: boolean;
  useRegex: boolean;
  wholeWord: boolean;
  maxResults?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  bufferOverrides?: SearchBufferOverride[];
}

export interface SearchMatch {
  /** 1-based 行号 */
  line: number;
  /** 1-based 字符列，用于跳转 */
  column: number;
  /** lineText 内的 0-based 字符偏移，用于渲染高亮 */
  matchStart: number;
  /** 命中字符数 */
  matchLen: number;
  lineText: string;
  truncated: boolean;
}

export interface SearchFileResult {
  path: string;
  relativePath: string;
  fileName: string;
  /** 该文件真实命中总数，可能大于 matches.length */
  matchCount: number;
  /** 结果来自未保存缓冲区 */
  fromBuffer: boolean;
  matches: SearchMatch[];
}

export interface SearchResponse {
  files: SearchFileResult[];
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

export async function searchWorkspace(options: SearchOptions) {
  return invokeCommand<SearchResponse>(TAURI_COMMANDS.searchWorkspace, { options });
}

export async function cancelSearch(requestId: string) {
  return invokeCommand<boolean>(TAURI_COMMANDS.cancelSearch, { requestId });
}
