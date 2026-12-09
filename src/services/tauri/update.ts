import { TAURI_COMMANDS } from './command-names';
import { invokeCommand } from './client';

/**
 * 更新检查领域 service：调用 Rust `check_update`，返回结果与
 * `src-tauri/src/commands/updater.rs` 的 `UpdateCheckResult` 一一对应（camelCase）。
 */
export interface UpdateCheckResult {
  /** 服务端最新版本是否高于当前版本。 */
  hasUpdate: boolean;
  /** 当前运行版本（已去掉前导 v）。 */
  currentVersion: string;
  /** 服务端最新版本（已去掉前导 v）。 */
  latestVersion: string;
  /** 发布说明（Markdown 原文）。 */
  releaseNotes: string | null;
  /** 发布页地址。 */
  releaseUrl: string | null;
  /** 发布标题。 */
  releaseName: string | null;
  /** 命中的更新源。 */
  source: 'github' | 'gitee';
  /** 是否为预发布版本。 */
  isPrerelease: boolean;
  /** 检查时间（Unix 毫秒）。 */
  checkedAt: number;
}

export async function checkUpdate(): Promise<UpdateCheckResult> {
  return invokeCommand<UpdateCheckResult>(TAURI_COMMANDS.checkUpdate);
}

/** GitHub Release 列表页，作为下载地址缺失时的兜底。 */
export const RELEASES_PAGE_URL = 'https://github.com/skillful2002/MD-Writer/releases';
