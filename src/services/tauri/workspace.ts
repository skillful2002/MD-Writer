import { invokeCommand } from './client';
import { TAURI_COMMANDS } from './command-names';

export type WorkspaceEntryKind = 'directory' | 'markdown' | 'text' | 'image' | 'code';
export type WorkspaceEntryCreateKind = 'file' | 'folder';

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: WorkspaceEntryKind;
}

export interface WorkspaceEntryHandle {
  path: string;
  kind: WorkspaceEntryCreateKind;
}

export async function listWorkspaceEntries(rootPath: string) {
  return invokeCommand<WorkspaceEntry[]>(TAURI_COMMANDS.listWorkspaceEntries, { rootPath });
}

export async function createWorkspaceEntry(
  parentPath: string,
  kind: WorkspaceEntryCreateKind,
  name: string,
) {
  return invokeCommand<WorkspaceEntryHandle>(TAURI_COMMANDS.createWorkspaceEntry, {
    parentPath,
    kind,
    name,
  });
}

export interface WorkspacePathResult {
  path: string;
  /** 重命名 / 移动成功后历史快照同步失败时的告警（文件操作本身已成功）。 */
  historyWarning?: string;
}

export interface WorkspaceTrashResult {
  /** 文档删除成功、但历史快照清理失败时的告警。 */
  historyWarning?: string;
}

export async function renameWorkspaceEntry(path: string, newName: string) {
  return invokeCommand<WorkspacePathResult>(TAURI_COMMANDS.renameWorkspaceEntry, {
    path,
    newName,
  });
}

/** 把条目移动到另一个目录（文件树拖动）。目标目录等于源目录时后端原样返回源路径。 */
export async function moveWorkspaceEntry(sourcePath: string, targetDir: string) {
  return invokeCommand<WorkspacePathResult>(TAURI_COMMANDS.moveWorkspaceEntry, {
    sourcePath,
    targetDir,
  });
}

export async function trashWorkspaceEntry(path: string) {
  return invokeCommand<WorkspaceTrashResult>(TAURI_COMMANDS.trashWorkspaceEntry, { path });
}

export async function watchWorkspace(rootPath: string) {
  await invokeCommand<void>(TAURI_COMMANDS.watchWorkspace, { rootPath });
}

export async function unwatchWorkspace(rootPath: string) {
  await invokeCommand<void>(TAURI_COMMANDS.unwatchWorkspace, { rootPath });
}

export async function writeTextFile(path: string, content: string) {
  await invokeCommand<void>(TAURI_COMMANDS.writeTextFile, { path, content });
}

/** 原子写二进制文件（docx / PNG 等导出），前端传 base64。 */
export async function writeBinaryFile(path: string, base64: string) {
  await invokeCommand<void>(TAURI_COMMANDS.writeBinaryFile, { path, base64 });
}

export async function readTextFile(path: string) {
  return invokeCommand<string>(TAURI_COMMANDS.readTextFile, { path });
}

export async function revealWorkspaceEntry(path: string) {
  await invokeCommand<void>(TAURI_COMMANDS.revealInFinder, { path });
}
