//! 统一的原子写实现。
//!
//! 历史上有两套写法：`commands/document.rs` 的「临时文件 + sync_all + rename」，
//! 与 `commands/config.rs` 的「临时文件 + rename」（无 sync_all、Windows 无特殊处理）。
//! 两套都不完整，这里合并为一份：
//!
//! - 临时文件与目标文件**同目录**，保证 `rename` 不跨卷；
//! - 写完 `sync_all`，内容真正落盘后再替换；
//! - Windows 不再「先 remove 目标再 rename」。`std::fs::rename` 在 Windows 上对应
//!   `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)`，本身就是替换语义；旧实现的
//!   `remove_file` + `rename` 两步之间一旦失败（崩溃、rename 被占用打断），
//!   用户文档就处于「已删除、新内容未就位」的状态——正是本次要消除的数据丢失窗口。
//! - Unix 上额外 fsync 父目录，避免 rename 之后目录项本身还留在缓存里。

use crate::error::AppError;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// 临时文件序号：同一毫秒内多次写入同一路径时避免互相覆盖临时文件。
static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 原子写入字节：写临时文件 → fsync → rename 覆盖目标。
///
/// 目标父目录不存在时按需创建。失败时清理临时文件并把错误原样上抛。
pub fn atomic_write(path: &Path, content: &[u8]) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::validation("无法获取父目录"))?;
    if !parent.exists() {
        fs::create_dir_all(parent)?;
    }

    let tmp_path = temp_path(path);
    write_synced(&tmp_path, content)?;

    // rename 失败（目标被其他进程占用、只读属性、权限不足）时清掉临时文件，
    // 避免在同一目录里堆一堆 .tmp 残留。
    if let Err(error) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::Io(format!(
            "写入 {} 失败：{error}（目标文件可能被其他程序占用或为只读）",
            path.display()
        )));
    }

    sync_parent_dir(parent);
    Ok(())
}

/// 原子写入文本（UTF-8）。
pub fn atomic_write_text(path: &Path, content: &str) -> Result<(), AppError> {
    atomic_write(path, content.as_bytes())
}

fn write_synced(path: &Path, content: &[u8]) -> Result<(), AppError> {
    let mut file = fs::File::create(path)?;
    file.write_all(content)?;
    file.sync_all()?;
    Ok(())
}

/// fsync 父目录，确保 rename 后的目录项也落盘。
/// Windows 不支持对目录 open + sync，直接跳过（MoveFileEx 自身已保证元数据一致）。
fn sync_parent_dir(parent: &Path) {
    #[cfg(unix)]
    {
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    #[cfg(not(unix))]
    {
        let _ = parent;
    }
}

fn temp_path(path: &Path) -> PathBuf {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("markdown-ed");
    // 隐藏文件前缀：避免临时文件在目录里「闪一下」被文件树/同步盘看到。
    path.with_file_name(format!(".{}.{}.{}.tmp", file_name, millis, seq))
}

#[cfg(test)]
mod tests {
    use super::atomic_write;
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
        let dir = std::env::temp_dir().join(format!("markdown-ed-fs-utils-{millis}-{seq}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn atomic_write_creates_parent_dirs() {
        let dir = test_dir();
        let path = dir.join("nested").join("demo.md");

        atomic_write(&path, b"# demo").unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"# demo");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn atomic_write_replaces_existing_without_leaving_temp_files() {
        let dir = test_dir();
        let path = dir.join("demo.md");

        atomic_write(&path, b"first").unwrap();
        atomic_write(&path, b"second-longer-content").unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"second-longer-content");
        // 目录里只应剩下目标文件本身（不含临时文件、不含 .bak）
        let names = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect::<Vec<_>>();
        assert_eq!(names, vec!["demo.md".to_string()]);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn atomic_write_keeps_old_content_when_target_is_a_directory() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        atomic_write(&path, b"keep-me").unwrap();
        // 制造 rename 失败：目标路径被一个非空目录占用
        let blocker = dir.join("blocked.md");
        fs::create_dir_all(blocker.join("child")).unwrap();

        let error = atomic_write(&blocker, b"payload").unwrap_err();

        assert_eq!(error.code(), "io_error");
        assert_eq!(fs::read(&path).unwrap(), b"keep-me");
        // 失败后临时文件被清理，不残留
        let leftovers = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .count();
        assert_eq!(leftovers, 0);

        let _ = fs::remove_dir_all(dir);
    }
}
