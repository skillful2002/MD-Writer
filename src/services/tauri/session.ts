import { TAURI_COMMANDS } from './command-names';
import { invokeCommand } from './client';
import type { TabSessionEntry, TabSessionPayload } from '../../stores/tabs';

/**
 * 窗口级会话持久化 service。
 *
 * 落盘位置：`~/.md-writer/sessions/<window label>.json`（Rust 侧 `commands/session.rs`）。
 * 与 settings / history 分开保存：会话是运行时状态，写坏了不能影响用户设置。
 *
 * 读取做防御式解析——文件损坏、字段缺失、旧版本结构一律退化为「无会话」，
 * 启动流程绝不能因为一份坏文件而卡住。
 */

/** 会话结构版本，与 `TabSessionPayload.version` 对齐。 */
export const SESSION_VERSION = 1;

const MAX_TABS_PER_SESSION = 60;
const MAX_CONTENT_LENGTH = 2 * 1024 * 1024;
const MAX_SEARCH_QUERY_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toCount(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return Math.min(Math.floor(value), max);
}

function toText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function toNullableText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseCursor(value: unknown): { line: number; col: number } {
  if (!isRecord(value)) return { line: 1, col: 1 };
  return {
    line: Math.max(1, toCount(value.line, 1, 10_000_000)),
    col: Math.max(1, toCount(value.col, 1, 10_000_000)),
  };
}

function parseSearch(value: unknown): TabSessionEntry['search'] {
  const search = isRecord(value) ? value : {};
  return {
    query: toText(search.query, MAX_SEARCH_QUERY_LENGTH),
    replace: toText(search.replace, MAX_SEARCH_QUERY_LENGTH),
    useRegex: search.useRegex === true,
    caseSensitive: search.caseSensitive === true,
  };
}

function parseSnapshot(value: unknown): TabSessionEntry['snapshot'] {
  if (!isRecord(value)) return undefined;
  const content = toText(value.content, MAX_CONTENT_LENGTH);
  const baseline = toText(value.baseline, MAX_CONTENT_LENGTH);
  return {
    content,
    baseline: baseline || content,
    lastModifiedTime:
      typeof value.lastModifiedTime === 'number' && Number.isFinite(value.lastModifiedTime)
        ? value.lastModifiedTime
        : null,
    encoding: typeof value.encoding === 'string' && value.encoding ? value.encoding : 'utf-8',
    encodingResolved: value.encodingResolved === true,
    language: toNullableText(value.language),
  };
}

function parseEntry(value: unknown): TabSessionEntry | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || !value.id) return null;

  const view = isRecord(value.view) ? value.view : {};
  const viewMode = view.viewMode === 'image' ? 'image' : 'editor';
  const search = parseSearch(value.search);
  const snapshot = parseSnapshot(value.snapshot);
  const path = toNullableText(value.path);

  // 图片标签可能拿不到路径（授权失败时），此时保持 null 也能恢复为图片视图
  if (!path && viewMode !== 'image' && !snapshot) {
    // 既没有路径也没有内容快照，恢复出来只是一个空标签，丢弃
    return null;
  }

  return {
    id: value.id,
    path,
    cursor: parseCursor(value.cursor),
    scrollTop: toCount(value.scrollTop, 0, 100_000_000),
    hasUserEdit: value.hasUserEdit === true,
    view: {
      viewMode,
      isSourceMode: view.isSourceMode === true,
      imagePath: toNullableText(view.imagePath),
    },
    search,
    snapshot,
  };
}

/** 防御式解析会话文件内容；无法解析时返回 null（等同于没有会话）。 */
export function parseSession(value: unknown): TabSessionPayload | null {
  if (!isRecord(value)) return null;
  if (value.version !== SESSION_VERSION) return null;
  if (!Array.isArray(value.tabs)) return null;

  const tabs: TabSessionEntry[] = [];
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  for (const raw of value.tabs) {
    if (tabs.length >= MAX_TABS_PER_SESSION) break;
    const entry = parseEntry(raw);
    if (!entry) continue;
    if (seenIds.has(entry.id)) continue;
    // 同一路径只保留一个标签（与 store 去重不变量一致）
    if (entry.path) {
      if (seenPaths.has(entry.path)) continue;
      seenPaths.add(entry.path);
    }
    seenIds.add(entry.id);
    tabs.push(entry);
  }

  const activeTabId =
    typeof value.activeTabId === 'string' && seenIds.has(value.activeTabId)
      ? value.activeTabId
      : (tabs[0]?.id ?? '');

  return {
    version: SESSION_VERSION,
    activeTabId,
    tabs,
    truncated: value.truncated === true,
  };
}

/** 读取当前窗口会话；无会话 / 损坏时返回 null。 */
export async function readSession(label: string): Promise<TabSessionPayload | null> {
  const raw = await invokeCommand<unknown>(TAURI_COMMANDS.readSession, { label });
  return parseSession(raw);
}

/** 写入当前窗口会话（Rust 侧原子写）。 */
export async function writeSession(label: string, payload: TabSessionPayload): Promise<void> {
  await invokeCommand<void>(TAURI_COMMANDS.writeSession, { label, payload });
}

/** 删除当前窗口会话文件（窗口彻底关闭时清理）。 */
export async function clearSession(label: string): Promise<void> {
  await invokeCommand<void>(TAURI_COMMANDS.clearSession, { label });
}
