import { invokeCommand } from './client';
import { TAURI_COMMANDS } from './command-names';

/**
 * 历史快照设置：Rust 侧不读 settings.json（保存是高频路径），
 * 由前端在每次保存时带上当前设置值。
 */
export interface HistoryOptions {
  enabled: boolean;
  maxCount: number;
  maxDays: number;
}

/** 保存触发来源：`auto` 会应用 5 分钟快照节流。 */
export type SaveReason = 'auto' | 'manual';

export interface DocumentHistoryEntry {
  /** 快照文件名，同时作为 read / restore / delete 的 id。 */
  id: string;
  createdAtMs: number;
  size: number;
  /** 校验文件里的摘要；`digestMissing` 为真时为空。 */
  sha256?: string;
  /** 校验文件缺失或格式非法。 */
  digestMissing: boolean;
}

export interface DocumentHistoryRead {
  content: string;
  encoding: string;
  sha256: string;
}

export interface DocumentRestoreResult {
  path: string;
  lastModifiedMs: number;
  snapshotWarning?: string;
}

export async function listDocumentHistory(path: string) {
  return invokeCommand<DocumentHistoryEntry[]>(TAURI_COMMANDS.listDocumentHistory, { path });
}

export async function readDocumentHistory(path: string, id: string) {
  return invokeCommand<DocumentHistoryRead>(TAURI_COMMANDS.readDocumentHistory, { path, id });
}

export async function restoreDocumentHistory(
  path: string,
  id: string,
  mode: 'saveAs' | 'overwrite',
  targetPath?: string,
  confirmOverwrite = false,
) {
  return invokeCommand<DocumentRestoreResult>(TAURI_COMMANDS.restoreDocumentHistory, {
    path,
    id,
    mode,
    targetPath,
    confirmOverwrite,
  });
}

export async function deleteDocumentHistory(path: string, id: string) {
  await invokeCommand<void>(TAURI_COMMANDS.deleteDocumentHistory, { path, id });
}

export async function clearDocumentHistory(path: string) {
  await invokeCommand<void>(TAURI_COMMANDS.clearDocumentHistory, { path });
}
