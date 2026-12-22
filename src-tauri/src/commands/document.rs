use crate::error::AppError;
use crate::models::{
    DocumentImageImportResult, DocumentImageResolveResult, DocumentOpenResult, DocumentSaveResult,
    HistoryOptions, ImageAssetAuthorizationResult,
};
use crate::commands::history::SnapshotReason;
use base64::Engine;
use encoding_rs::{Encoding, UTF_8};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};

const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "svg"];

/// 将文件字节解码为 UTF-8 字符串。
///
/// 默认按 UTF-8 解码; 若不是合法 UTF-8(常见于中文 Windows 下以 GBK/GB2312
/// 保存的 Markdown/文本), 则回退到 GB18030(向下兼容 GBK、GB2312)解码,
/// 保证文件能被正常打开而不丢失数据。返回 (内容, 实际编码名称)。
///
/// `pub(crate)`：全文搜索（commands/search.rs）复用同一套解码口径，
/// 否则 GBK 文档在搜索里会被当成非法 UTF-8 而搜不到。
pub(crate) fn decode_bytes(bytes: &[u8]) -> (String, String) {
    // UTF_8.decode_without_bom_handling 对非法字节会返回替换字符而非报错,
    // 因此用它判断是否"疑似 UTF-8": 若解码后不含 U+FFFD 且能原样还原则视为 UTF-8。
    let (utf8_cow, had_errors) = UTF_8.decode_without_bom_handling(bytes);
    if !had_errors {
        return (utf8_cow.into_owned(), "utf-8".to_string());
    }

    // 回退到 GB18030 覆盖中文编码, 之后仍带替换字符也一并保留(尽量不丢内容)。
    if let Some(gb) = Encoding::for_label(b"gb18030") {
        let (cow, _) = gb.decode_without_bom_handling(bytes);
        return (cow.into_owned(), "gb18030".to_string());
    }

    // 极端兜底: 直接按-lossy 用 UTF-8 呈现(替换非法字节), 至少能打开。
    (String::from_utf8_lossy(bytes).into_owned(), "utf-8".to_string())
}

/// 将编辑后的内容按指定编码编码回字节。
/// 仅当 encoding 可被 encoding_rs 识别且非 UTF-8 时才做转码;
/// 其余情况(含未知的 utf-8)一律按 UTF-8 写回, 与原行为一致。
fn encode_content(content: &str, encoding: &str) -> Vec<u8> {
    if encoding.eq_ignore_ascii_case("utf-8") || encoding.eq_ignore_ascii_case("utf8") {
        return content.as_bytes().to_vec();
    }
    if let Some(enc) = Encoding::for_label(encoding.as_bytes()) {
        if enc == UTF_8 {
            return content.as_bytes().to_vec();
        }
        let (bytes, _, _) = enc.encode(content);
        return bytes.into_owned();
    }
    content.as_bytes().to_vec()
}

#[tauri::command]
pub fn open_document(path: String) -> Result<DocumentOpenResult, AppError> {
    let bytes = fs::read(&path)?;
    let (content, encoding) = decode_bytes(&bytes);
    let last_modified_ms = read_modified_time_ms(Path::new(&path))?;

    Ok(DocumentOpenResult {
        path,
        content,
        last_modified_ms,
        encoding,
    })
}

#[tauri::command]
pub fn save_document(
    path: String,
    content: String,
    expected_last_modified_ms: Option<u64>,
    force: bool,
    encoding: Option<String>,
    reason: Option<String>,
    history: Option<HistoryOptions>,
) -> Result<DocumentSaveResult, AppError> {
    let path_ref = Path::new(&path);
    if !force {
        if let Some(expected) = expected_last_modified_ms {
            if let Ok(current_modified) = read_modified_time_ms(path_ref) {
                if current_modified != expected {
                    return Err(AppError::conflict(
                        "文件已被外部修改，请重新加载或选择强制覆盖",
                    ));
                }
            }
        }
    }

    let encoding = encoding.unwrap_or_else(|| "utf-8".to_string());
    let bytes = encode_content(&content, &encoding);

    // 快照必须在 atomic_write 之前：备份的是磁盘上的旧内容，不是即将写入的新内容。
    // 快照失败只带一条告警，绝不阻断保存。
    let snapshot_warning = crate::commands::history::maybe_snapshot(
        path_ref,
        &bytes,
        SnapshotReason::from_param(reason.as_deref()),
        history.unwrap_or_default(),
    );

    atomic_write(path_ref, &bytes)?;
    let last_modified_ms = read_modified_time_ms(path_ref)?;

    Ok(DocumentSaveResult {
        path,
        last_modified_ms,
        encoding,
        snapshot_warning,
    })
}

#[tauri::command]
pub fn import_document_image(
    source_path: String,
    document_path: String,
) -> Result<DocumentImageImportResult, AppError> {
    let source = Path::new(&source_path);
    let filename = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::validation("无法解析图片文件名"))?;

    let document_dir = Path::new(&document_path)
        .parent()
        .ok_or_else(|| AppError::validation("无法获取文档目录"))?;
    let data = fs::read(&source)?;
    save_image_bytes(document_dir, filename, &data)
}

/// 把已存在于磁盘的图片源（拖拽导入）和剪贴板粘贴的图片字节统一落盘到
/// 文档所在目录下的 `.images/` 文件夹，文件名自动去重，返回相对文档目录的相对路径。
fn save_image_bytes(
    document_dir: &Path,
    file_name: &str,
    data: &[u8],
) -> Result<DocumentImageImportResult, AppError> {
    let images_dir = document_dir.join(".images");
    if !images_dir.exists() {
        fs::create_dir_all(&images_dir)?;
    }

    let (target_path, target_filename) = unique_image_target(&images_dir, file_name);
    atomic_write(&target_path, data)?;

    Ok(DocumentImageImportResult {
        relative_path: format!(".images/{}", target_filename),
    })
}

/// 将粘贴到剪贴板中的图片（前端已转为 base64）写入文档所在目录下的 `.images/` 文件夹。
#[tauri::command]
pub fn save_document_image(
    document_path: String,
    file_name: String,
    data: String,
) -> Result<DocumentImageImportResult, AppError> {
    let document_dir = Path::new(&document_path)
        .parent()
        .ok_or_else(|| AppError::validation("无法获取文档目录"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data)
        .map_err(|error| AppError::validation(format!("图片数据解码失败：{error}")))?;
    save_image_bytes(document_dir, &file_name, &bytes)
}

#[tauri::command]
pub fn resolve_document_image_path(
    document_path: String,
    relative_path: String,
) -> Result<DocumentImageResolveResult, AppError> {
    let document_dir = Path::new(&document_path)
        .parent()
        .ok_or_else(|| AppError::validation("无法获取文档目录"))?;
    let absolute_path = document_dir.join(relative_path);
    let absolute_path = absolute_path
        .to_str()
        .ok_or_else(|| AppError::validation("无法解析图片路径"))?;

    Ok(DocumentImageResolveResult {
        absolute_path: absolute_path.to_string(),
    })
}

#[tauri::command]
pub fn authorize_image_asset(
    app: AppHandle,
    path: String,
) -> Result<ImageAssetAuthorizationResult, AppError> {
    let canonical_path = validate_image_asset_path(Path::new(&path))?;
    app.asset_protocol_scope().allow_file(&canonical_path)?;

    Ok(ImageAssetAuthorizationResult {
        path: canonical_path.to_string_lossy().to_string(),
    })
}

pub(crate) fn atomic_write(path: &Path, content: &[u8]) -> Result<(), AppError> {
    crate::fs_utils::atomic_write(path, content)
}

fn validate_image_asset_path(path: &Path) -> Result<PathBuf, AppError> {
    let metadata = fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(AppError::validation("只能预览图片文件"));
    }

    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_lowercase())
        .ok_or_else(|| AppError::validation("无法识别图片类型"))?;

    if !IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Err(AppError::validation("不支持的图片类型"));
    }

    Ok(path.canonicalize()?)
}

/// 读取文件当前修改时间（毫秒）。
///
/// 返回 `None` 表示文件已不存在；前端在切换标签时用它做轻量外部修改检查，
/// 不必为每个标签读取整份文件。
#[tauri::command]
pub fn get_document_modified_time_ms(path: String) -> Result<Option<u64>, AppError> {
    let path_ref = Path::new(&path);
    if !path_ref.exists() {
        return Ok(None);
    }
    read_modified_time_ms(path_ref).map(Some)
}

fn read_modified_time_ms(path: &Path) -> Result<u64, AppError> {
    let metadata = fs::metadata(path)?;
    let modified = metadata.modified()?;
    let duration = modified
        .duration_since(UNIX_EPOCH)
        .map_err(|error| AppError::Io(error.to_string()))?;
    Ok(duration.as_millis() as u64)
}

fn unique_image_target(images_dir: &Path, filename: &str) -> (PathBuf, String) {
    let original = Path::new(filename);
    let stem = original
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("image");
    let extension = original.extension().and_then(|value| value.to_str());

    for suffix in 0.. {
        let candidate_name = if suffix == 0 {
            filename.to_string()
        } else if let Some(extension) = extension {
            format!("{stem}-{suffix}.{extension}")
        } else {
            format!("{stem}-{suffix}")
        };
        let candidate_path = images_dir.join(&candidate_name);
        if !candidate_path.exists() {
            return (candidate_path, candidate_name);
        }
    }

    unreachable!("unbounded suffix loop must return before exhausting usize");
}

#[cfg(test)]
mod tests {
    use super::{
        atomic_write, get_document_modified_time_ms, import_document_image, open_document,
        save_document, save_document_image, validate_image_asset_path,
    };
    use crate::error::AppError;
    use base64::Engine;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_dir() -> PathBuf {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let seq = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("markdown-ed-document-test-{}-{}", millis, seq));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn open_document_returns_content_and_mtime() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        atomic_write(&path, b"# demo").unwrap();

        let result = open_document(path.to_string_lossy().to_string()).unwrap();

        assert_eq!(result.content, "# demo");
        assert!(result.last_modified_ms > 0);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn get_document_modified_time_ms_matches_open_document() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        atomic_write(&path, b"# demo").unwrap();
        let path_str = path.to_string_lossy().to_string();

        let result = open_document(path_str.clone()).unwrap();
        let modified = get_document_modified_time_ms(path_str).unwrap();

        assert_eq!(modified, Some(result.last_modified_ms));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn get_document_modified_time_ms_returns_none_for_missing_file() {
        let dir = test_dir();
        let path = dir.join("missing.md").to_string_lossy().to_string();

        assert_eq!(get_document_modified_time_ms(path).unwrap(), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn save_document_reports_conflicts() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        atomic_write(&path, b"first").unwrap();
        let opened = open_document(path.to_string_lossy().to_string()).unwrap();
        thread::sleep(Duration::from_millis(5));
        atomic_write(&path, b"second").unwrap();

        let error = save_document(
            opened.path.clone(),
            "third".to_string(),
            Some(opened.last_modified_ms),
            false,
            None,
            None,
            None,
        )
        .unwrap_err();

        match error {
            AppError::Conflict(_) => {}
            other => panic!("expected conflict error, got {:?}", other),
        }

        let _ = fs::remove_dir_all(dir);
    }

    fn save(path: &std::path::Path, content: &str, force: bool, reason: Option<&str>) {
        save_document(
            path.to_string_lossy().to_string(),
            content.to_string(),
            None,
            force,
            None,
            reason.map(|value| value.to_string()),
            None,
        )
        .unwrap();
    }

    fn snapshot_entries(path: &std::path::Path) -> Vec<crate::models::DocumentHistoryEntryDto> {
        crate::commands::history::list_document_history(path.to_string_lossy().to_string()).unwrap()
    }

    #[test]
    fn save_document_snapshots_disk_old_content_before_overwrite() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        save(&path, "first", false, None);
        // 首次保存时文件还不存在，不该有快照
        assert!(snapshot_entries(&path).is_empty());

        save(&path, "second", false, None);

        let entries = snapshot_entries(&path);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].size, "first".len() as u64);
        let snapshot_name = entries[0].id.clone();
        let read = crate::commands::history::read_document_history(
            path.to_string_lossy().to_string(),
            snapshot_name,
        )
        .unwrap();
        assert_eq!(read.content, "first");
        assert_eq!(fs::read_to_string(&path).unwrap(), "second");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn conflict_produces_no_snapshot() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        fs::write(&path, b"disk").unwrap();
        let opened = open_document(path.to_string_lossy().to_string()).unwrap();
        thread::sleep(Duration::from_millis(5));
        atomic_write(&path, b"external").unwrap();

        let _ = save_document(
            opened.path.clone(),
            "mine".to_string(),
            Some(opened.last_modified_ms),
            false,
            None,
            None,
            None,
        )
        .unwrap_err();

        assert!(snapshot_entries(&path).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn force_save_still_snapshots() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        fs::write(&path, b"disk").unwrap();

        // force 覆盖是最需要历史的场景：必须照常快照。
        save(&path, "forced", true, None);

        assert_eq!(snapshot_entries(&path).len(), 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn snapshot_failure_yields_warning_but_keeps_save_successful() {
        let dir = test_dir();
        let path = dir.join("demo.md");
        fs::write(&path, b"old").unwrap();
        // 用同名普通文件占住历史目录路径，制造 create_dir_all 失败
        fs::write(dir.join(".md-writer-history"), b"blocker").unwrap();

        let result = save_document(
            path.to_string_lossy().to_string(),
            "new".to_string(),
            None,
            false,
            None,
            Some("manual".to_string()),
            None,
        )
        .unwrap();

        assert_eq!(result.path, path.to_string_lossy());
        assert!(result
            .snapshot_warning
            .as_deref()
            .unwrap_or_default()
            .contains("历史版本快照失败"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn import_document_image_does_not_overwrite_existing_image() {
        let dir = test_dir();
        let document_path = dir.join("demo.md");
        let source_dir = dir.join("source");
        let images_dir = dir.join(".images");
        fs::create_dir_all(&source_dir).unwrap();
        fs::create_dir_all(&images_dir).unwrap();
        fs::write(&document_path, b"# demo").unwrap();
        fs::write(images_dir.join("cover.png"), b"existing").unwrap();
        let source_path = source_dir.join("cover.png");
        fs::write(&source_path, b"new").unwrap();

        let imported = import_document_image(
            source_path.to_string_lossy().to_string(),
            document_path.to_string_lossy().to_string(),
        )
        .unwrap();

        assert_eq!(imported.relative_path, ".images/cover-1.png");
        assert_eq!(fs::read(images_dir.join("cover.png")).unwrap(), b"existing");
        assert_eq!(fs::read(images_dir.join("cover-1.png")).unwrap(), b"new");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn save_document_image_writes_bytes_to_images() {
        let dir = test_dir();
        let document_path = dir.join("demo.md");
        fs::write(&document_path, b"# demo").unwrap();

        let payload = b"fake-image-bytes";
        let encoded = base64::engine::general_purpose::STANDARD.encode(payload);
        let saved = save_document_image(
            document_path.to_string_lossy().to_string(),
            "pasted.png".to_string(),
            encoded,
        )
        .unwrap();

        assert_eq!(saved.relative_path, ".images/pasted.png");
        assert_eq!(
            fs::read(dir.join(".images").join("pasted.png")).unwrap(),
            payload
        );

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn save_document_image_rejects_invalid_base64() {
        let dir = test_dir();
        let document_path = dir.join("demo.md");
        fs::write(&document_path, b"# demo").unwrap();

        let error = save_document_image(
            document_path.to_string_lossy().to_string(),
            "pasted.png".to_string(),
            "not!valid!base64".to_string(),
        )
        .unwrap_err();

        match error {
            AppError::Validation(_) => {}
            other => panic!("expected validation error, got {:?}", other),
        }

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn validate_image_asset_path_rejects_non_images() {
        let dir = test_dir();
        let text_path = dir.join("demo.txt");
        fs::write(&text_path, b"not an image").unwrap();

        let error = validate_image_asset_path(&text_path).unwrap_err();

        match error {
            AppError::Validation(message) => assert_eq!(message, "不支持的图片类型"),
            other => panic!("expected validation error, got {:?}", other),
        }

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn validate_image_asset_path_returns_canonical_image_path() {
        let dir = test_dir();
        let image_path = dir.join("cover.PNG");
        fs::write(&image_path, b"image").unwrap();

        let validated = validate_image_asset_path(&image_path).unwrap();

        assert_eq!(validated, image_path.canonicalize().unwrap());

        let _ = fs::remove_dir_all(dir);
    }
}
