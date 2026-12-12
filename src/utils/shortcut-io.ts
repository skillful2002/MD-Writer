/**
 * 快捷键配置导入 / 导出的纯逻辑层。
 * 与 UI 解耦，便于单测：导出 payload 构建、导入文件解析与校验、导入冲突检测。
 */

export const SHORTCUT_EXPORT_VERSION = 1;

export interface ShortcutExportPayload {
  version: number;
  exportedAt: string;
  customShortcuts: Record<string, string>;
}

export type ShortcutImportResult =
  | { ok: true; customShortcuts: Record<string, string> }
  | { ok: false; error: string };

/** 导入文件解析后、冲突检测所需的命令视图（由 registry 层提供，避免循环依赖）。 */
export interface ResolvedShortcutCommand {
  id: string;
  description: string;
  shortcut: string;
}

export type ShortcutResolver = (customShortcuts: Record<string, string>) => ResolvedShortcutCommand[];

/** 构建导出 payload：只包含自定义快捷键（默认值不需要导出，导入端会回退到默认）。 */
export function buildShortcutExportPayload(
  customShortcuts: Record<string, string>,
): ShortcutExportPayload {
  return {
    version: SHORTCUT_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    customShortcuts: { ...customShortcuts },
  };
}

/** 序列化为导出文件文本。 */
export function serializeShortcutExport(customShortcuts: Record<string, string>): string {
  return JSON.stringify(buildShortcutExportPayload(customShortcuts), null, 2);
}

/**
 * 解析导入文件。接受两种形态：
 * - 完整导出文件（含 version / exportedAt / customShortcuts）
 * - 裸 customShortcuts 对象（向前兼容手写文件）
 * 校验：所有键必须是已注册命令 id，所有值必须是非空字符串。
 */
export function parseShortcutImport(
  text: string,
  isKnownCommand: (commandId: string) => boolean,
): ShortcutImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: '文件不是合法的 JSON' };
  }

  let raw: unknown;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    // 完整导出文件取 customShortcuts；裸对象直接当作快捷键表
    const maybeCustomShortcuts = (parsed as Record<string, unknown>).customShortcuts;
    raw = maybeCustomShortcuts !== undefined ? maybeCustomShortcuts : parsed;
  } else {
    raw = parsed;
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '文件缺少 customShortcuts 对象' };
  }

  const customShortcuts = raw as Record<string, unknown>;
  for (const [commandId, value] of Object.entries(customShortcuts)) {
    if (typeof commandId !== 'string' || !isKnownCommand(commandId)) {
      return { ok: false, error: `未知命令：${commandId}` };
    }
    if (typeof value !== 'string' || value.trim() === '') {
      return { ok: false, error: `命令 ${commandId} 的快捷键值无效` };
    }
  }

  return { ok: true, customShortcuts: { ...(customShortcuts as Record<string, string>) } };
}

/**
 * 导入冲突检测：把 incoming 合并进 current 后，任何两个命令共用一个
 * 快捷键即冲突（含 incoming 与现有自定义/默认值之间）。返回冲突命令描述列表。
 */
export function detectShortcutConflicts(
  current: Record<string, string>,
  incoming: Record<string, string>,
  resolve: ShortcutResolver,
): string[] {
  const merged: Record<string, string> = { ...current, ...incoming };
  const holders = new Map<string, string[]>();

  for (const command of resolve(merged)) {
    const list = holders.get(command.shortcut) ?? [];
    list.push(command.description);
    holders.set(command.shortcut, list);
  }

  return Array.from(holders.values())
    .filter((descriptions) => descriptions.length > 1)
    .flatMap((descriptions) => descriptions);
}
