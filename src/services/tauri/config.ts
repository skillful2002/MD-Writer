import { TAURI_COMMANDS } from './command-names';
import { invokeCommand } from './client';

/**
 * 应用主设置容器结构（与 Rust `AppSettingsContainer` 对应）。
 * `settings` 为完整设置对象（含 configVersion），`focusMode` 独立保存。
 * 持久化位置：`~/.md-writer/settings.json`（Rust 端管理，含旧位置一次性迁移）。
 */
export interface AppSettingsContainer {
  settings: unknown;
  focusMode: boolean;
}

export async function readAppSettings(): Promise<AppSettingsContainer> {
  return invokeCommand<AppSettingsContainer>(TAURI_COMMANDS.readAppSettings);
}

export async function writeAppSettings(container: AppSettingsContainer): Promise<void> {
  await invokeCommand(TAURI_COMMANDS.writeAppSettings, { container });
}
