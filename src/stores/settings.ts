import { defineStore } from 'pinia';
import { watch, type WatchStopHandle } from 'vue';
import type { Theme as AppTheme, ThemeId } from '../themes/types';
import { applyTheme, generateThemeId, getAllPresetThemes, getTheme } from '../themes/manager';
import {
  readAppSettings,
  writeAppSettings,
  type AppSettingsContainer,
} from '../services/tauri/config';
import { PANEL_WIDTH_LIMITS } from '../composables/usePanelResize';
import { applyTypographyVars } from '../utils/typography';

export interface Settings {
  /** Current app theme ID */
  activeThemeId: ThemeId;
  /** Custom themes */
  customThemes: AppTheme[];
  /** Font size (px) */
  fontSize: number;
  /** Font family */
  fontFamily: string;
  /** Auto save */
  autoSave: boolean;
  /** Auto save interval in seconds */
  autoSaveInterval: number;
  /** Show line numbers */
  showLineNumbers: boolean;
  /** Tab width */
  tabWidth: number;
  /** Spell check */
  spellCheck: boolean;
  /** 自动配对括号 / 引号（默认关闭，避免与 Markdown 实时语法转换抢输入） */
  autoPair: boolean;
  /** 打字机滚动：光标所在行始终保持在编辑区垂直中线（默认关闭） */
  typewriterScroll: boolean;
  /** Outline expanded by default */
  outlineExpanded: boolean;
  /** 当前行高亮（编辑模式常开；阅读模式下淡化其余行） */
  lineFocus: boolean;
  /** Editor line height */
  lineHeight: number;
  /** 阅读模式（旧称焦点模式）内容区宽度预设：按窗口宽度比例 narrow 60% / medium 75% / wide 95% */
  readingWidth: 'narrow' | 'medium' | 'wide';
  /** Export theme */
  wechatTheme: string;
  /** Custom shortcuts */
  customShortcuts: Record<string, string>;
  /** Custom editor CSS */
  customEditorCSS: string;
  /** 左侧文件列表中显示的最近打开文件夹数量 */
  recentFoldersInSidebar: number;
  /** 左侧初始/关闭文件夹后显示的最近打开文件数量 */
  recentFilesInSidebar: number;
  /** 菜单「打开历史记录」中显示的最近打开文件夹数量 */
  recentFoldersInMenu: number;
  /** 左侧文件列表面板宽度（px） */
  sidebarWidth: number;
  /** 右侧大纲面板宽度（px） */
  outlineWidth: number;
  /** Config version */
  configVersion: number;
}
const DEFAULT_SETTINGS: Settings = {
  activeThemeId: 'default-light',
  customThemes: [],
  fontSize: 14,
  fontFamily: 'system-ui',
  autoSave: false,
  autoSaveInterval: 30,
  showLineNumbers: false,
  tabWidth: 4,
  spellCheck: true,
  autoPair: false,
  typewriterScroll: false,
  outlineExpanded: true,
  lineFocus: true,
  lineHeight: 1.6,
  readingWidth: 'medium',
  wechatTheme: 'blue',
  customShortcuts: {},
  customEditorCSS: '',
  recentFoldersInSidebar: 10,
  recentFoldersInMenu: 10,
  recentFilesInSidebar: 10,
  sidebarWidth: PANEL_WIDTH_LIMITS.sidebar.default,
  outlineWidth: PANEL_WIDTH_LIMITS.outline.default,
  configVersion: 6,
};

const CURRENT_CONFIG_VERSION = 10;
let saveTimeout: ReturnType<typeof setTimeout> | null = null;
let stopSettingsWatcher: WatchStopHandle | null = null;
let stopFocusModeWatcher: WatchStopHandle | null = null;

/**
 * 配置迁移（v10）：`Mod-Shift-f` 从「聚焦模式」让给「在文件中搜索」，
 * 聚焦模式改用默认 `Mod-Shift-d`。
 *
 * 只在旧版本配置上执行一次：用户若在新版本里主动把聚焦模式设回
 * `Mod-Shift-f`，那是他的明确选择，后续加载不再覆盖。
 */
function migrateSettings(stored: Partial<Settings>): Partial<Settings> {
  const version = stored.configVersion ?? 0;
  if (version >= CURRENT_CONFIG_VERSION) return stored;

  const shortcuts = { ...(stored.customShortcuts ?? {}) };
  if (shortcuts['view.focusMode'] === 'Mod-Shift-f') {
    // 删除而非改写：让它回落到 registry 里的新默认值，避免留下与默认值重复的冗余项
    delete shortcuts['view.focusMode'];
  }
  return { ...stored, customShortcuts: shortcuts };
}

export function normalizeSettings(storedSettings?: Partial<Settings> | null): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...migrateSettings(storedSettings ?? {}) };
  return {
    ...merged,
    customShortcuts: merged.customShortcuts ?? {},
    configVersion: CURRENT_CONFIG_VERSION,
  };
}

interface SettingsStoreState {
  settings: Settings;
  isModalOpen: boolean;
  isFocusMode: boolean;
  isLoaded: boolean;
  presetThemes: AppTheme[];
  allThemes: AppTheme[];
  currentTheme: AppTheme | null;
}

export const useSettingsStore = defineStore('settings', {
  state: (): SettingsStoreState => ({
    settings: normalizeSettings(),
    isModalOpen: false,
    isFocusMode: false,
    isLoaded: false,
    presetThemes: getAllPresetThemes(),
    allThemes: [],
    currentTheme: null,
  }),

  actions: {
    async saveSettingsToStore(newSettings: Settings) {
      if (!this.isLoaded) {
        return;
      }

      if (saveTimeout) {
        clearTimeout(saveTimeout);
      }

      saveTimeout = setTimeout(async () => {
        try {
          await writeAppSettings({
            settings: {
              ...newSettings,
              configVersion: CURRENT_CONFIG_VERSION,
            },
            focusMode: this.isFocusMode,
          });
        } catch (error) {
          console.error('[Settings] 保存配置失败:', error);
        }
      }, 300);
    },

    async loadSettingsFromStore(): Promise<void> {
      let shouldPersistNormalizedState: boolean;

      try {
        const container = await readAppSettings();
        const storedSettings = (container.settings ?? undefined) as Partial<Settings> | undefined;
        const storedFocusMode = container.focusMode;

        if (storedSettings) {
          this.settings = normalizeSettings(storedSettings);
          shouldPersistNormalizedState =
            (storedSettings.configVersion ?? 0) !== CURRENT_CONFIG_VERSION;
          if (storedFocusMode !== undefined) {
            this.isFocusMode = storedFocusMode;
          } else {
            this.isFocusMode = false;
            shouldPersistNormalizedState = true;
          }
        } else {
          this.settings = normalizeSettings();
          this.isFocusMode = false;
          shouldPersistNormalizedState = true;
        }

        if (shouldPersistNormalizedState) {
          await writeAppSettings(this.buildSettingsContainer());
        }
      } catch (error) {
        console.error('[Settings] 加载配置失败:', error);
        this.settings = normalizeSettings();
        this.isFocusMode = false;
        try {
          await writeAppSettings(this.buildSettingsContainer());
        } catch (saveError) {
          console.error('[Settings] 保存配置失败:', saveError);
        }
      }

      this.isLoaded = true;
    },

    buildSettingsContainer(): AppSettingsContainer {
      return {
        settings: {
          ...this.settings,
          configVersion: CURRENT_CONFIG_VERSION,
        },
        focusMode: this.isFocusMode,
      };
    },

    updateAllThemes() {
      this.allThemes = [...this.presetThemes, ...this.settings.customThemes];
    },

    ensureThemeId(themeId: ThemeId): ThemeId {
      const theme = getTheme(themeId, this.settings.customThemes);
      if (theme) {
        return theme.id;
      }

      const fallbackAppearance = this.currentTheme?.appearance ?? 'light';
      const fallbackId = fallbackAppearance === 'dark' ? 'default-dark' : 'default-light';
      return getTheme(fallbackId, this.settings.customThemes)
        ? fallbackId
        : DEFAULT_SETTINGS.activeThemeId;
    },

    /** 把「排版与阅读」设置写成全局 CSS 变量，供编辑器/目录树/大纲/AI Dock 共用。 */
    applyTypography() {
      applyTypographyVars(this.settings);
    },

    applyCurrentTheme(themeId: ThemeId) {
      const resolvedThemeId = this.ensureThemeId(themeId);
      if (resolvedThemeId !== this.settings.activeThemeId) {
        this.settings.activeThemeId = resolvedThemeId;
      }

      const theme = getTheme(resolvedThemeId, this.settings.customThemes);
      if (!theme) {
        return;
      }

      this.currentTheme = theme;
      applyTheme(theme);
    },

    setColorTheme(themeId: ThemeId) {
      this.settings.activeThemeId = themeId;
      this.applyCurrentTheme(themeId);
    },

    addCustomTheme(theme: AppTheme) {
      const nextTheme: AppTheme = {
        ...theme,
        id: theme.id || generateThemeId(),
        type: 'custom',
      };
      this.settings.customThemes.push(nextTheme);
      this.updateAllThemes();
    },

    updateCustomTheme(themeId: ThemeId, updatedTheme: AppTheme) {
      const index = this.settings.customThemes.findIndex((theme) => theme.id === themeId);
      if (index === -1) {
        return;
      }

      this.settings.customThemes[index] = {
        ...updatedTheme,
        id: themeId,
        type: 'custom',
      };
      this.updateAllThemes();

      if (this.settings.activeThemeId === themeId) {
        this.applyCurrentTheme(themeId);
      }
    },

    removeCustomTheme(themeId: ThemeId) {
      const index = this.settings.customThemes.findIndex((theme) => theme.id === themeId);
      if (index === -1) {
        return;
      }

      this.settings.customThemes.splice(index, 1);
      this.updateAllThemes();

      if (this.settings.activeThemeId === themeId) {
        this.setColorTheme(DEFAULT_SETTINGS.activeThemeId);
      }
    },

    startWatchers() {
      if (!stopSettingsWatcher) {
        stopSettingsWatcher = watch(
          () => this.settings,
          (newSettings) => {
            void this.saveSettingsToStore(newSettings);
            this.updateAllThemes();
            this.applyCurrentTheme(newSettings.activeThemeId);
            this.applyTypography();
          },
          { deep: true },
        );
      }

      if (!stopFocusModeWatcher) {
        stopFocusModeWatcher = watch(
          () => this.isFocusMode,
          (value) => {
            if (this.isLoaded) {
              void writeAppSettings(this.buildSettingsContainer()).catch((error) => {
                console.error('[Settings] 保存 focus mode 配置失败:', error);
              });
            }
            this.applyFocusMode(value);
          },
        );
      }
    },

    applyFocusMode(enabled: boolean) {
      document.documentElement.classList.toggle('focus-mode', enabled);
    },

    toggleFocusMode() {
      this.isFocusMode = !this.isFocusMode;
    },

    updateSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
      this.settings[key] = value;
    },

    updateSettings(newSettings: Partial<Settings>) {
      this.settings = normalizeSettings({
        ...this.settings,
        ...newSettings,
      });
    },

    resetSettings() {
      this.settings = normalizeSettings();
    },

    openModal() {
      this.isModalOpen = true;
    },

    closeModal() {
      this.isModalOpen = false;
    },

    initTheme() {
      this.updateAllThemes();
      this.applyCurrentTheme(this.settings.activeThemeId);
      this.applyTypography();
    },

    initFocusMode() {
      this.applyFocusMode(this.isFocusMode);
    },

    async init() {
      await this.loadSettingsFromStore();
      this.startWatchers();
      this.initTheme();
      this.initFocusMode();
    },
  },
});
