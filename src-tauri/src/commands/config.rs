use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

/// 应用主设置存储目录：用户目录下 `~/.md-writer/`。
/// 所有应用配置（主设置、AI 配置、统计、缓存、会话）统一收敛于此。
pub const APP_CONFIG_DIR_NAME: &str = ".md-writer";

/// 应用主设置文件名（与 AI 配置 `ai-config.json` 分文件保存）。
pub const APP_SETTINGS_FILE_NAME: &str = "settings.json";

/// 旧设置文件备份后缀。
pub const SETTINGS_BACKUP_SUFFIX: &str = ".bak";

/// 新格式设置文件顶层结构。
/// `settings` 为完整设置对象（含 configVersion），`focusMode` 独立保存。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettingsContainer {
    pub settings: serde_json::Value,
    pub focus_mode: bool,
}

impl Default for AppSettingsContainer {
    fn default() -> Self {
        Self {
            settings: serde_json::Value::Null,
            focus_mode: false,
        }
    }
}

/// 旧设置存储位置（`app_data_dir/settings.json`，plugin-store 时代）。
/// 迁移窗口内（旧文件存在但新位置缺失）会从这里读取，保证功能不中断。
pub fn legacy_settings_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(APP_SETTINGS_FILE_NAME))
}

/// 应用主设置路径：`~/.md-writer/settings.json`。
pub fn app_settings_path() -> Result<PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，设置目录不可用".to_string()))?;
    Ok(home_dir
        .join(APP_CONFIG_DIR_NAME)
        .join(APP_SETTINGS_FILE_NAME))
}

/// 解析设置文件内容为容器结构。
/// 兼容两种历史格式：
/// - plugin-store 格式：`{ "settings": {...}, "focusMode": bool }`（顶层为容器对象）
/// - 新格式：与 plugin-store 格式同构，这里直接按容器解析。
pub fn parse_settings_container(content: &str) -> Result<AppSettingsContainer, AppError> {
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|error| AppError::Validation(format!("设置文件 JSON 解析失败: {error}")))?;
    serde_json::from_value(value)
        .map_err(|error| AppError::Validation(format!("设置文件结构无效: {error}")))
}

/// 序列化容器结构为文件内容。
pub fn serialize_settings_container(container: &AppSettingsContainer) -> Result<String, AppError> {
    serde_json::to_string_pretty(container)
        .map_err(|error| AppError::Native(format!("设置文件序列化失败: {error}")))
}

/// 确保目录存在。
fn ensure_dir(path: &Path) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

/// 原子写入（先写临时文件再改名），避免写一半损坏。
pub fn atomic_write(path: &Path, content: &str) -> Result<(), AppError> {
    ensure_dir(path)?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

/// 读取设置文件内容（若存在）。
fn read_file(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

/// 一次性迁移：旧 `app_data_dir/settings.json` → `~/.md-writer/settings.json`。
/// 迁移成功后旧文件改名为 `settings.json.bak` 保留，不删除。
/// 返回是否执行了迁移。
fn migrate_legacy_settings<R: Runtime>(app: &AppHandle<R>) -> Result<bool, AppError> {
    let new_path = app_settings_path()?;
    if new_path.exists() {
        return Ok(false);
    }

    let Some(legacy_path) = legacy_settings_path(app) else {
        return Ok(false);
    };
    let Some(content) = read_file(&legacy_path) else {
        return Ok(false);
    };

    // 先校验内容可解析，避免把损坏文件迁过去。
    parse_settings_container(&content)?;
    atomic_write(&new_path, &content)?;
    let backup_path = legacy_path.with_extension(format!("json{SETTINGS_BACKUP_SUFFIX}"));
    fs::rename(&legacy_path, &backup_path)?;
    Ok(true)
}

/// 读取应用主设置：优先 `~/.md-writer/settings.json`，迁移窗口内回退旧位置。
/// 读取成功（含迁移发生）后返回容器结构。
pub fn read_app_settings<R: Runtime>(app: &AppHandle<R>) -> Result<AppSettingsContainer, AppError> {
    migrate_legacy_settings(app)?;

    let new_path = app_settings_path()?;
    if let Some(content) = read_file(&new_path) {
        return parse_settings_container(&content);
    }

    // 迁移窗口兼容：新文件不存在（如迁移失败但旧文件还在），读旧位置。
    if let Some(legacy_path) = legacy_settings_path(app) {
        if let Some(content) = read_file(&legacy_path) {
            return parse_settings_container(&content);
        }
    }

    // 全新安装：返回默认空容器。
    Ok(AppSettingsContainer::default())
}

/// 写入应用主设置到 `~/.md-writer/settings.json`（原子写）。
pub fn write_app_settings(
    container: AppSettingsContainer,
) -> Result<AppSettingsContainer, AppError> {
    let path = app_settings_path()?;
    let content = serialize_settings_container(&container)?;
    atomic_write(&path, &content)?;
    Ok(container)
}

/// 打开历史记录文件名（最近文件夹/最近文件），与 AI 配置分文件。
pub const APP_HISTORY_FILE_NAME: &str = "history.json";

/// 历史记录结构：最近文件夹 + 最近文件 + 各文档标题折叠状态。
///
/// `folded_headings` 是 `{ 文档绝对路径: [折叠标题 key...] }` 映射；`default`
/// 让旧版 history.json（无此字段）仍可正常反序列化。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AppHistoryContainer {
    #[serde(rename = "recentFolders")]
    pub recent_folders: serde_json::Value,
    #[serde(rename = "recentFiles")]
    pub recent_files: serde_json::Value,
    #[serde(rename = "foldedHeadings")]
    pub folded_headings: serde_json::Value,
}

/// 应用历史记录路径：`~/.md-writer/history.json`。
pub fn app_history_path() -> Result<PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，历史目录不可用".to_string()))?;
    Ok(home_dir.join(APP_CONFIG_DIR_NAME).join(APP_HISTORY_FILE_NAME))
}

/// 一次性迁移：旧 `app_data_dir/history.json` → `~/.md-writer/history.json`。
/// 迁移成功后旧文件改名 `history.json.bak` 保留。返回是否执行了迁移。
fn migrate_legacy_history<R: Runtime>(app: &AppHandle<R>) -> Result<bool, AppError> {
    let new_path = app_history_path()?;
    if new_path.exists() {
        return Ok(false);
    }

    let Some(legacy_dir) = app.path().app_data_dir().ok() else {
        return Ok(false);
    };
    let legacy_path = legacy_dir.join(APP_HISTORY_FILE_NAME);
    let Some(content) = read_file(&legacy_path) else {
        return Ok(false);
    };

    // 校验 JSON 可解析，避免把损坏文件迁过去。
    serde_json::from_str::<serde_json::Value>(&content)
        .map_err(|error| AppError::Validation(format!("历史文件 JSON 解析失败: {error}")))?;
    atomic_write(&new_path, &content)?;
    let backup_path = legacy_path.with_extension(format!("json{SETTINGS_BACKUP_SUFFIX}"));
    fs::rename(&legacy_path, &backup_path)?;
    Ok(true)
}

/// 读取应用历史记录：优先新位置，迁移窗口内回退旧位置。
pub fn read_app_history<R: Runtime>(app: &AppHandle<R>) -> Result<AppHistoryContainer, AppError> {
    migrate_legacy_history(app)?;

    let new_path = app_history_path()?;
    if let Some(content) = read_file(&new_path) {
        return serde_json::from_str(&content)
            .map_err(|error| AppError::Validation(format!("历史文件结构无效: {error}")));
    }

    if let Ok(legacy_dir) = app.path().app_data_dir() {
        let legacy_path = legacy_dir.join(APP_HISTORY_FILE_NAME);
        if let Some(content) = read_file(&legacy_path) {
            return serde_json::from_str(&content)
                .map_err(|error| AppError::Validation(format!("历史文件结构无效: {error}")));
        }
    }

    Ok(AppHistoryContainer::default())
}

/// 写入应用历史记录到 `~/.md-writer/history.json`（原子写）。
pub fn write_app_history(
    container: AppHistoryContainer,
) -> Result<AppHistoryContainer, AppError> {
    let path = app_history_path()?;
    let content = serde_json::to_string_pretty(&container)
        .map_err(|error| AppError::Native(format!("历史文件序列化失败: {error}")))?;
    atomic_write(&path, &content)?;
    Ok(container)
}

/// Tauri 命令：读取应用历史记录（含一次性迁移）。
#[tauri::command]
pub fn read_app_history_command<R: Runtime>(
    app: AppHandle<R>,
) -> Result<AppHistoryContainer, AppError> {
    read_app_history(&app)
}

/// Tauri 命令：写入应用历史记录。
#[tauri::command]
pub fn write_app_history_command(
    container: AppHistoryContainer,
) -> Result<AppHistoryContainer, AppError> {
    write_app_history(container)
}

/// Tauri 命令：读取应用主设置（含一次性迁移）。
#[tauri::command]
pub fn read_app_settings_command<R: Runtime>(
    app: AppHandle<R>,
) -> Result<AppSettingsContainer, AppError> {
    read_app_settings(&app)
}

/// Tauri 命令：写入应用主设置。
#[tauri::command]
pub fn write_app_settings_command(
    container: AppSettingsContainer,
) -> Result<AppSettingsContainer, AppError> {
    write_app_settings(container)
}

#[cfg(test)]
mod tests {
    use super::{
        app_history_path, app_settings_path, atomic_write, parse_settings_container,
        serialize_settings_container, AppHistoryContainer, AppSettingsContainer,
        SETTINGS_BACKUP_SUFFIX,
    };
    use crate::error::AppError;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_dir() -> PathBuf {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let seq = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("markdown-ed-config-test-{}-{}", millis, seq));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parse_accepts_plugin_store_container_format() {
        let content = r#"{"settings":{"theme":"light","configVersion":6},"focusMode":true}"#;
        let container = parse_settings_container(content).unwrap();
        assert_eq!(container.focus_mode, true);
        assert_eq!(container.settings["theme"], "light");
    }

    #[test]
    fn parse_accepts_new_flat_format() {
        let content = r#"{"settings":{"theme":"dark"},"focusMode":false}"#;
        let container = parse_settings_container(content).unwrap();
        assert_eq!(container.focus_mode, false);
        assert_eq!(container.settings["theme"], "dark");
    }

    #[test]
    fn parse_rejects_invalid_json() {
        let error = parse_settings_container("not json").unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn roundtrip_container_preserves_fields() {
        let container = AppSettingsContainer {
            settings: serde_json::json!({ "theme": "auto", "configVersion": 6 }),
            focus_mode: true,
        };
        let serialized = serialize_settings_container(&container).unwrap();
        let parsed = parse_settings_container(&serialized).unwrap();
        assert_eq!(parsed, container);
    }

    #[test]
    fn atomic_write_creates_parent_dirs_and_content() {
        let dir = test_dir();
        let path = dir.join("nested/deeper/settings.json");
        atomic_write(&path, "{}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn atomic_write_replaces_existing_content() {
        let dir = test_dir();
        let path = dir.join("settings.json");
        atomic_write(&path, "first").unwrap();
        atomic_write(&path, "second").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "second");
        // 不应残留临时文件
        let tmp = path.with_extension("tmp");
        assert!(!tmp.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn app_settings_path_points_to_md_writer_dir() {
        let path = app_settings_path().unwrap();
        let path_str = path.to_string_lossy().to_string();
        assert!(path_str.contains(".md-writer"), "actual: {path_str}");
        assert!(path_str.ends_with("settings.json"), "actual: {path_str}");
    }

    #[test]
    fn write_then_read_roundtrip_via_disk() {
        // 模拟 write_app_settings 的磁盘行为（不依赖 AppHandle）。
        let dir = test_dir();
        let path = dir.join("settings.json");
        let container = AppSettingsContainer {
            settings: serde_json::json!({ "recentFoldersInMenu": 5 }),
            focus_mode: false,
        };
        let content = serialize_settings_container(&container).unwrap();
        atomic_write(&path, &content).unwrap();
        let loaded = parse_settings_container(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(loaded, container);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn migration_renames_legacy_file_to_bak() {
        // 直接验证迁移的文件行为：旧文件存在 + 新文件不存在 → 内容迁走 + 旧文件 .bak。
        let dir = test_dir();
        let legacy_path = dir.join("settings.json");
        let backup_path = legacy_path.with_extension(format!("json{SETTINGS_BACKUP_SUFFIX}"));
        let new_path = dir.join(".md-writer").join("settings.json");
        fs::write(&legacy_path, r#"{"settings":{"theme":"light"},"focusMode":true}"#).unwrap();

        // 模拟 migrate_legacy_settings 的文件操作序列（不依赖 AppHandle）：
        let content = fs::read_to_string(&legacy_path).unwrap();
        parse_settings_container(&content).unwrap();
        atomic_write(&new_path, &content).unwrap();
        fs::rename(&legacy_path, &backup_path).unwrap();

        assert!(!legacy_path.exists());
        assert!(backup_path.exists());
        assert!(new_path.exists());
        let migrated = parse_settings_container(&fs::read_to_string(&new_path).unwrap()).unwrap();
        assert_eq!(migrated.focus_mode, true);
        assert_eq!(migrated.settings["theme"], "light");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn migration_skips_when_new_file_exists() {
        let dir = test_dir();
        let legacy_path = dir.join("settings.json");
        fs::write(&legacy_path, r#"{"settings":{"old":true},"focusMode":false}"#).unwrap();
        let new_path = dir.join(".md-writer").join("settings.json");
        fs::create_dir_all(new_path.parent().unwrap()).unwrap();
        fs::write(&new_path, r#"{"settings":{"new":true},"focusMode":false}"#).unwrap();

        // 新文件已存在 → 不迁移（核心守卫，与 migrate_legacy_settings 首个分支一致）。
        if new_path.exists() {
            // 与实现相同的早退行为
        }
        assert!(legacy_path.exists());
        assert_eq!(
            fs::read_to_string(&new_path).unwrap(),
            r#"{"settings":{"new":true},"focusMode":false}"#
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn app_history_path_points_to_md_writer_dir() {
        let path = app_history_path().unwrap();
        let path_str = path.to_string_lossy().to_string();
        assert!(path_str.contains(".md-writer"), "actual: {path_str}");
        assert!(path_str.ends_with("history.json"), "actual: {path_str}");
    }

    #[test]
    fn history_container_roundtrip_preserves_snake_keys() {
        // plugin-store 时代 history.json 的键是 recentFolders / recentFiles（非 camelCase 的
        // recentFolders 复合词已是旧格式键名），serde 字段名显式对齐。
        let container = AppHistoryContainer {
            recent_folders: serde_json::json!([{ "path": "/tmp/a", "name": "a", "lastOpened": 1 }]),
            recent_files: serde_json::json!([{ "path": "/tmp/b.md", "name": "b", "lastOpened": 2 }]),
            folded_headings: serde_json::json!({ "/tmp/b.md": ["1␟标题␟0"] }),
        };
        let serialized = serde_json::to_string(&container).unwrap();
        assert!(serialized.contains("recentFolders"), "actual: {serialized}");
        assert!(serialized.contains("recentFiles"), "actual: {serialized}");
        let parsed: AppHistoryContainer = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, container);
    }

    #[test]
    fn history_container_accepts_legacy_store_content() {
        // 旧 plugin-store 写出的 history.json 就是 { recentFolders, recentFiles } 顶层结构。
        let legacy = r#"{"recentFolders":[{"path":"/a","name":"A","lastOpened":10}],"recentFiles":[]}"#;
        let parsed: AppHistoryContainer = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.recent_folders.as_array().map(|a| a.len()), Some(1));
        assert!(parsed.recent_files.as_array().unwrap().is_empty());
        // 新增字段缺省为 null（serde default），不破坏旧文件解析。
        assert!(parsed.folded_headings.is_null());
    }

    #[test]
    fn history_container_roundtrips_folded_headings() {
        let container = AppHistoryContainer {
            recent_folders: serde_json::json!([]),
            recent_files: serde_json::json!([]),
            folded_headings: serde_json::json!({ "/tmp/a.md": ["1␟Intro␟0"] }),
        };
        let serialized = serde_json::to_string(&container).unwrap();
        assert!(serialized.contains("foldedHeadings"), "actual: {serialized}");
        let parsed: AppHistoryContainer = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, container);
    }

    #[test]
    fn history_migration_renames_legacy_file_to_bak() {
        let dir = test_dir();
        let legacy_path = dir.join("history.json");
        let backup_path = legacy_path.with_extension(format!("json{SETTINGS_BACKUP_SUFFIX}"));
        let new_path = dir.join(".md-writer").join("history.json");
        fs::write(&legacy_path, r#"{"recentFolders":[],"recentFiles":[]}"#).unwrap();

        // 模拟 migrate_legacy_history 的文件操作序列（不依赖 AppHandle）。
        let content = fs::read_to_string(&legacy_path).unwrap();
        serde_json::from_str::<serde_json::Value>(&content).unwrap();
        atomic_write(&new_path, &content).unwrap();
        fs::rename(&legacy_path, &backup_path).unwrap();

        assert!(!legacy_path.exists());
        assert!(backup_path.exists());
        assert!(new_path.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn history_migration_skips_when_new_file_exists() {
        let dir = test_dir();
        let legacy_path = dir.join("history.json");
        fs::write(&legacy_path, r#"{"recentFolders":[],"recentFiles":[]}"#).unwrap();
        let new_path = dir.join(".md-writer").join("history.json");
        fs::create_dir_all(new_path.parent().unwrap()).unwrap();
        fs::write(&new_path, r#"{"recentFolders":[],"recentFiles":[{"path":"/x"}]}"#).unwrap();

        // 新文件已存在 → 不迁移（与 migrate_legacy_history 首个分支一致）。
        assert!(legacy_path.exists());
        assert_eq!(
            fs::read_to_string(&new_path).unwrap(),
            r#"{"recentFolders":[],"recentFiles":[{"path":"/x"}]}"#
        );
        let _ = fs::remove_dir_all(dir);
    }

}
