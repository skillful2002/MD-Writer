use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

use super::config::{atomic_write, APP_CONFIG_DIR_NAME};

/// 会话目录名：`~/.md-writer/sessions/`。
/// 目录与 `settings.json` / `history.json` 同级，运行时状态不进 settings。
pub const SESSIONS_DIR_NAME: &str = "sessions";

/// 会话文件名后缀。
pub const SESSION_FILE_EXTENSION: &str = "json";

/// 会话容器：`payload` 由前端定义结构，Rust 侧不关心字段，
/// 与 `AppSettingsContainer` 同策略（前端加字段不必改 Rust）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct AppSessionContainer {
    #[serde(default)]
    pub payload: serde_json::Value,
}

/// label 允许的字符集：字母、数字、`-`、`_`、`.`。
/// 窗口 label 形如 `main` / `main-1`，其余字符一律替换为 `_`，避免路径穿越。
pub fn sanitize_label(label: &str) -> String {
    let cleaned: String = label
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.').trim();
    // 只剩替换出来的下划线（如 "///" → "___"）同样视为无效 label
    if trimmed.is_empty() || trimmed.chars().all(|ch| ch == '_') {
        return "main".to_string();
    }
    trimmed.chars().take(64).collect()
}

/// 会话目录：`~/.md-writer/sessions`。
pub fn sessions_dir() -> Result<PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，会话目录不可用".to_string()))?;
    Ok(home_dir.join(APP_CONFIG_DIR_NAME).join(SESSIONS_DIR_NAME))
}

/// 单个窗口的会话文件路径：`~/.md-writer/sessions/<label>.json`。
pub fn session_path(label: &str) -> Result<PathBuf, AppError> {
    Ok(sessions_dir()?.join(format!(
        "{}.{}",
        sanitize_label(label),
        SESSION_FILE_EXTENSION
    )))
}

/// 从给定路径读取会话文件。
/// 文件不存在、内容损坏、结构不符都返回空 payload：会话是尽力而为的恢复手段，
/// 读失败绝不能阻塞启动。
pub fn read_session_at(path: &Path) -> serde_json::Value {
    let Ok(content) = fs::read_to_string(path) else {
        return serde_json::Value::Null;
    };
    match serde_json::from_str::<AppSessionContainer>(&content) {
        Ok(container) => container.payload,
        Err(error) => {
            eprintln!(
                "[session] 会话文件解析失败，按空会话处理: {} ({error})",
                path.display()
            );
            serde_json::Value::Null
        }
    }
}

/// 写入会话文件（原子写），自动创建目录。
pub fn write_session_at(path: &Path, payload: serde_json::Value) -> Result<(), AppError> {
    let container = AppSessionContainer { payload };
    let content = serde_json::to_string(&container)
        .map_err(|error| AppError::Native(format!("会话序列化失败: {error}")))?;
    atomic_write(path, &content)
}

/// 删除会话文件（窗口彻底关闭时可清理）。
pub fn clear_session_at(path: &Path) -> Result<(), AppError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AppError::Io(format!("删除会话文件失败: {error}"))),
    }
}

/// Tauri 命令：读取指定窗口的会话。
#[tauri::command]
pub fn read_session(label: String) -> Result<serde_json::Value, AppError> {
    let path = session_path(&label)?;
    Ok(read_session_at(&path))
}

/// Tauri 命令：写入指定窗口的会话。
#[tauri::command]
pub fn write_session(label: String, payload: serde_json::Value) -> Result<(), AppError> {
    let path = session_path(&label)?;
    write_session_at(&path, payload)
}

/// Tauri 命令：删除指定窗口的会话文件。
#[tauri::command]
pub fn clear_session(label: String) -> Result<(), AppError> {
    let path = session_path(&label)?;
    clear_session_at(&path)
}

#[cfg(test)]
mod tests {
    use super::{
        clear_session_at, read_session_at, sanitize_label, session_path, write_session_at,
    };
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
        let dir = std::env::temp_dir().join(format!("markdown-ed-session-test-{millis}-{seq}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn sanitize_label_keeps_safe_characters() {
        assert_eq!(sanitize_label("main"), "main");
        assert_eq!(sanitize_label("main-1"), "main-1");
        assert_eq!(sanitize_label("main_2.v3"), "main_2.v3");
    }

    #[test]
    fn sanitize_label_replaces_path_separators() {
        // 防止 ../ 之类的 label 把会话写到目录外
        assert_eq!(sanitize_label("../etc/passwd"), "_etc_passwd");
        assert_eq!(sanitize_label("a\\b"), "a_b");
        assert_eq!(sanitize_label("a:b"), "a_b");
    }

    #[test]
    fn sanitize_label_falls_back_when_empty() {
        assert_eq!(sanitize_label(""), "main");
        assert_eq!(sanitize_label("..."), "main");
        assert_eq!(sanitize_label("///"), "main");
    }

    #[test]
    fn session_path_points_inside_md_writer_sessions_dir() {
        let path = session_path("main-1").unwrap();
        let text = path.to_string_lossy().to_string();
        assert!(text.contains(".md-writer"), "actual: {text}");
        assert!(text.contains("sessions"), "actual: {text}");
        assert!(text.ends_with("main-1.json"), "actual: {text}");
    }

    #[test]
    fn write_then_read_roundtrip() {
        let dir = test_dir();
        let path = dir.join("main.json");
        let payload = serde_json::json!({
            "version": 1,
            "activeId": "tab-2",
            "tabs": [{ "id": "tab-2", "path": "/tmp/a.md", "content": "# A" }]
        });
        write_session_at(&path, payload.clone()).unwrap();
        assert_eq!(read_session_at(&path), payload);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn write_creates_parent_directory_and_leaves_no_tmp() {
        let dir = test_dir();
        let path = dir.join("nested/sessions/main.json");
        write_session_at(&path, serde_json::json!({ "tabs": [] })).unwrap();
        assert!(path.exists());
        assert!(!path.with_extension("tmp").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_missing_file_returns_null() {
        let dir = test_dir();
        let path = dir.join("missing.json");
        assert!(read_session_at(&path).is_null());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_corrupted_file_returns_null_instead_of_failing() {
        let dir = test_dir();
        let path = dir.join("broken.json");
        fs::write(&path, "{ this is not json").unwrap();
        // 启动不能因为一个坏文件卡住
        assert!(read_session_at(&path).is_null());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_file_without_payload_field_returns_null() {
        let dir = test_dir();
        let path = dir.join("legacy.json");
        fs::write(&path, r#"{"somethingElse":true}"#).unwrap();
        assert!(read_session_at(&path).is_null());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn clear_session_is_idempotent() {
        let dir = test_dir();
        let path = dir.join("main.json");
        write_session_at(&path, serde_json::json!({ "tabs": [] })).unwrap();
        clear_session_at(&path).unwrap();
        assert!(!path.exists());
        // 再删一次不报错
        clear_session_at(&path).unwrap();
        let _ = fs::remove_dir_all(dir);
    }
}
