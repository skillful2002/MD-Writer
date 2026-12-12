import { computed, nextTick, ref, shallowRef, type ComponentPublicInstance } from 'vue';

import type { Settings } from '../../stores/settings';
import { confirm, open, save } from '../../services/tauri/dialog';
import { readTextFile, writeTextFile } from '../../services/tauri/workspace';
import { isMac } from '../../utils/platform';
import {
  detectShortcutConflicts,
  parseShortcutImport,
  serializeShortcutExport,
  type ResolvedShortcutCommand,
} from '../../utils/shortcut-io';
import {
  eventToKeyString,
  formatShortcutDisplay,
  getCommand,
  getShortcutCommands,
  getShortcutGroups,
  type ShortcutDef,
} from '../../utils/shortcuts';

function matchesQuery(item: ShortcutDef, query: string): boolean {
  return (
    item.description.toLowerCase().includes(query) ||
    item.title.toLowerCase().includes(query) ||
    item.id.toLowerCase().includes(query)
  );
}

export function useShortcutSettings(settings: Settings) {
  const editingId = shallowRef<string | null>(null);
  const editingKey = shallowRef('');
  const conflictWarning = shallowRef<string | null>(null);
  const captureInputRef = shallowRef<HTMLInputElement | null>(null);
  const filterText = ref('');
  const collapsedGroups = ref<Record<string, boolean>>({});

  const shortcutGroups = computed(() => {
    return getShortcutGroups(settings.customShortcuts);
  });

  // 搜索过滤：关键字命中描述 / 标题 / 命令 id；空分组整组隐藏。
  const filteredGroups = computed(() => {
    const query = filterText.value.trim().toLowerCase();
    if (!query) return shortcutGroups.value;
    return shortcutGroups.value
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => matchesQuery(item, query)),
      }))
      .filter((group) => group.items.length > 0);
  });

  function isGroupCollapsed(groupName: string): boolean {
    // 搜索期间强制展开全部分组，避免过滤后看不到命中项
    if (filterText.value.trim()) return false;
    return Boolean(collapsedGroups.value[groupName]);
  }

  function toggleGroupCollapse(groupName: string) {
    collapsedGroups.value[groupName] = !isGroupCollapsed(groupName);
  }

  function setCaptureInputRef(el: Element | ComponentPublicInstance | null) {
    captureInputRef.value = el instanceof HTMLInputElement ? el : null;
  }

  function startEdit(item: ShortcutDef) {
    editingId.value = item.id;
    editingKey.value = settings.customShortcuts[item.id] ?? item.defaultShortcut ?? '';
    conflictWarning.value = null;

    nextTick(() => {
      captureInputRef.value?.focus();
    });
  }

  function cancelEdit() {
    editingId.value = null;
    editingKey.value = '';
    conflictWarning.value = null;
  }

  function captureKeydown(event: KeyboardEvent, item: ShortcutDef) {
    if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) {
      return;
    }

    if (event.key === 'Escape') {
      cancelEdit();
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const keyStr = eventToKeyString(event);

    if (keyStr.endsWith('Mod-') || keyStr.endsWith('Shift-') || keyStr.endsWith('Alt-')) {
      return;
    }

    const nextCustom = { ...settings.customShortcuts, [item.id]: keyStr };
    const conflictingItems = getShortcutCommands(nextCustom).filter(
      (command) => command.shortcut === keyStr && command.id !== item.id,
    );

    editingKey.value = keyStr;

    if (conflictingItems.length > 0) {
      conflictWarning.value = `快捷键冲突: ${conflictingItems.map((command) => command.description).join('、')}`;
      return;
    }

    conflictWarning.value = null;
    settings.customShortcuts[item.id] = keyStr;
  }

  function resetShortcut(item: ShortcutDef) {
    const defaultDef = getCommand(item.id);
    if (defaultDef?.defaultShortcut && settings.customShortcuts[item.id]) {
      delete settings.customShortcuts[item.id];
    }
    conflictWarning.value = null;
  }

  async function resetAllShortcuts() {
    const confirmed = await confirm('确定要重置所有快捷键为默认值吗？', {
      title: '重置快捷键',
      kind: 'warning',
      okLabel: '重置',
      cancelLabel: '取消',
    });
    if (confirmed) {
      settings.customShortcuts = {};
      conflictWarning.value = null;
    }
  }

  function isDefaultShortcut(item: ShortcutDef): boolean {
    const defaultDef = getCommand(item.id);
    return (
      !settings.customShortcuts[item.id] ||
      settings.customShortcuts[item.id] === defaultDef?.defaultShortcut
    );
  }

  /** 导出当前自定义快捷键为 JSON 文件（默认值不导出，导入端回退默认）。 */
  async function exportShortcuts() {
    const filePath = await save({
      defaultPath: 'md-writer-shortcuts.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!filePath) return;
    await writeTextFile(filePath, serializeShortcutExport(settings.customShortcuts));
  }

  /** 导入快捷键配置：解析校验 → 冲突检测（冲突则整体取消）→ 合并写入。 */
  async function importShortcuts() {
    const selected = await open({
      multiple: false,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const filePath = Array.isArray(selected) ? selected[0] : selected;
    if (!filePath) return;

    let text: string;
    try {
      text = await readTextFile(filePath);
    } catch (error) {
      conflictWarning.value = `导入失败：无法读取文件（${String(error)}）`;
      return;
    }

    const result = parseShortcutImport(text, (commandId) => Boolean(getCommand(commandId)));
    if (!result.ok) {
      conflictWarning.value = `导入失败：${result.error}`;
      return;
    }

    const resolve = (customShortcuts: Record<string, string>): ResolvedShortcutCommand[] =>
      getShortcutCommands(customShortcuts).map((command) => ({
        id: command.id,
        description: command.description,
        shortcut: command.shortcut,
      }));

    const conflicting = detectShortcutConflicts(
      settings.customShortcuts,
      result.customShortcuts,
      resolve,
    );
    if (conflicting.length > 0) {
      conflictWarning.value = `导入取消：快捷键冲突（${conflicting.join('、')}）`;
      return;
    }

    settings.customShortcuts = { ...settings.customShortcuts, ...result.customShortcuts };
    conflictWarning.value = null;
  }

  return {
    conflictWarning,
    editingId,
    editingKey,
    filterText,
    filteredGroups,
    formatShortcutDisplay,
    isDefaultShortcut,
    isMac,
    resetAllShortcuts,
    resetShortcut,
    shortcutGroups,
    startEdit,
    setCaptureInputRef,
    cancelEdit,
    captureKeydown,
    exportShortcuts,
    importShortcuts,
    isGroupCollapsed,
    toggleGroupCollapse,
  };
}
