import { TAURI_COMMANDS } from './command-names';
import { invokeCommand } from './client';

/**
 * 打开历史记录（最近文件夹/最近文件）service。
 * 持久化位置：`~/.md-writer/history.json`（Rust 端管理，含旧位置一次性迁移）。
 */
export interface RecentFolder {
  path: string;
  name: string;
  lastOpened: number;
}

export interface RecentFile {
  path: string;
  name: string;
  lastOpened: number;
}

/** 与 Rust `AppHistoryContainer` 对应的容器结构。 */
interface AppHistoryContainer {
  recentFolders: unknown;
  recentFiles: unknown;
  /** { 文档绝对路径: [折叠标题 key...] }；旧文件可能缺失。 */
  foldedHeadings?: unknown;
}

const MAX_RECENT_FOLDERS = 50;
const MAX_RECENT_FILES = 100;

function parseEntries(value: unknown): { path: string; name: string; lastOpened: number }[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is { path: string; name: string; lastOpened: number } =>
      item != null &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>).path === 'string' &&
      typeof (item as Record<string, unknown>).name === 'string' &&
      typeof (item as Record<string, unknown>).lastOpened === 'number',
  );
}

async function readHistory(): Promise<AppHistoryContainer> {
  return invokeCommand<AppHistoryContainer>(TAURI_COMMANDS.readAppHistory);
}

async function writeHistory(container: AppHistoryContainer): Promise<void> {
  await invokeCommand(TAURI_COMMANDS.writeAppHistory, { container });
}

export async function getRecentFolders(): Promise<RecentFolder[]> {
  const history = await readHistory();
  return parseEntries(history.recentFolders);
}

export async function addRecentFolder(path: string, name: string): Promise<void> {
  const list = await getRecentFolders();
  const filtered = list.filter((item) => item.path !== path);
  filtered.unshift({ path, name, lastOpened: Date.now() });
  const history = await readHistory();
  await writeHistory({
    ...history,
    recentFolders: trimmedFolders(filtered),
  });
}

function trimmedFolders(list: RecentFolder[]): RecentFolder[] {
  return list.slice(0, MAX_RECENT_FOLDERS);
}

export async function removeRecentFolder(path: string): Promise<void> {
  const history = await readHistory();
  await writeHistory({
    ...history,
    recentFolders: trimmedFolders(
      parseEntries(history.recentFolders).filter((item) => item.path !== path),
    ),
  });
}

export async function clearRecentFolders(): Promise<void> {
  const history = await readHistory();
  await writeHistory({ ...history, recentFolders: [] });
}

export async function getRecentFiles(): Promise<RecentFile[]> {
  const history = await readHistory();
  return parseEntries(history.recentFiles);
}

export async function addRecentFile(path: string, name: string): Promise<void> {
  const list = await getRecentFiles();
  const filtered = list.filter((item) => item.path !== path);
  filtered.unshift({ path, name, lastOpened: Date.now() });
  const history = await readHistory();
  await writeHistory({
    ...history,
    recentFiles: filtered.slice(0, MAX_RECENT_FILES),
  });
}

export async function removeRecentFile(path: string): Promise<void> {
  const history = await readHistory();
  await writeHistory({
    ...history,
    recentFiles: parseEntries(history.recentFiles)
      .filter((item) => item.path !== path)
      .slice(0, MAX_RECENT_FILES),
  });
}

export async function clearRecentFiles(): Promise<void> {
  const history = await readHistory();
  await writeHistory({ ...history, recentFiles: [] });
}

/** 折叠状态映射：文档绝对路径 → 折叠标题 key 列表。 */
export type FoldedHeadingsMap = Record<string, string[]>;

function parseFoldedHeadings(value: unknown): FoldedHeadingsMap {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: FoldedHeadingsMap = {};
  for (const [path, keys] of Object.entries(value as Record<string, unknown>)) {
    if (Array.isArray(keys)) {
      result[path] = keys.filter((k): k is string => typeof k === 'string');
    }
  }
  return result;
}

/** 读取全部文档的折叠状态映射。 */
export async function getFoldedHeadings(): Promise<FoldedHeadingsMap> {
  const history = await readHistory();
  return parseFoldedHeadings(history.foldedHeadings);
}

/** 覆盖写入某个文档的折叠状态；空数组视为删除该文档的条目。 */
export async function setFoldedHeadings(path: string, keys: string[]): Promise<void> {
  const history = await readHistory();
  const map = parseFoldedHeadings(history.foldedHeadings);
  if (keys.length === 0) {
    delete map[path];
  } else {
    map[path] = keys;
  }
  await writeHistory({ ...history, foldedHeadings: map });
}
