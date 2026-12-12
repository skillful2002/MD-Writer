//! 文档历史：保存前快照、完整性校验、恢复、清理，以及与文件树写操作的同步。
//!
//! 布局：文档同目录下的隐藏目录 `.md-writer-history/`，每个文档按
//! `<清洗后的文件名>.<YYYYMMDD-HHmmss>[-N].<扩展名>` 命名快照，旁边放同名
//! `.sha256`（十六进制摘要 + 换行）。
//!
//! 三个必须守住的口径：
//! 1. 快照保存的是**磁盘旧内容的原始字节**，不解码不重编码，因此 GB18030 / BOM 都能原样恢复。
//! 2. 历史目录是「每个目录一个」，同目录多文档共享，所以一切操作都必须按文档前缀分组，
//!    绝不能按目录整体删除。
//! 3. 快照链路的任何失败都不允许让主文件保存失败——调用方拿到的是告警文本，不是错误。

use crate::error::AppError;
use crate::fs_utils::atomic_write;
use crate::models::{
    DocumentHistoryEntryDto, DocumentHistoryReadDto, DocumentRestoreResult, HistoryOptions,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// 历史目录名（隐藏目录，同时被文件树 / watcher / 全文搜索过滤）。
pub(crate) const HISTORY_DIR_NAME: &str = ".md-writer-history";

/// 校验文件名后缀。
const DIGEST_SUFFIX: &str = ".sha256";

/// 自动保存的快照节流窗口：距最新快照不足 5 分钟就跳过。
pub(crate) const AUTO_THROTTLE_SECS: i64 = 300;

/// 全局快照锁。
///
/// 计划里写的是「按规范化路径加进程内互斥锁」，这里刻意退化成一把全局锁：
/// 临界区只包含「读目录 + 写几十 KB 快照 + 清理」，耗时远小于一次保存的 IO，
/// 而按路径维护锁表需要引用计数与泄漏清理，收益不值。多窗口同时保存同一文件时，
/// 这把锁保证不会写出两份同内容快照或互相删掉对方刚写的文件。
static SNAPSHOT_LOCK: Mutex<()> = Mutex::new(());

/// 快照触发来源：决定是否应用节流窗口。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SnapshotReason {
    Manual,
    Auto,
}

impl SnapshotReason {
    pub(crate) fn from_param(value: Option<&str>) -> Self {
        match value {
            Some("auto") => Self::Auto,
            _ => Self::Manual,
        }
    }
}

/// 一个已落盘的快照文件（内部结构，列表 DTO 由它派生）。
#[derive(Debug, Clone)]
struct SnapshotFile {
    /// 文件名，同时充当对外的 `id`。
    id: String,
    path: PathBuf,
    created_at_secs: i64,
    created_at_ms: u64,
    size: u64,
    timestamp: String,
    seq: Option<u32>,
    digest: Option<String>,
}

// ---------------------------------------------------------------------------
// 路径与命名
// ---------------------------------------------------------------------------

/// 文档所在目录的历史目录。
pub(crate) fn history_dir(doc_path: &Path) -> Result<PathBuf, AppError> {
    let parent = doc_path
        .parent()
        .ok_or_else(|| AppError::validation("无法获取文档目录"))?;
    Ok(parent.join(HISTORY_DIR_NAME))
}

/// 路径是否落在历史目录内（watcher 过滤用）。
///
/// 按路径分段比较而不是字符串包含：Windows 的分隔符、包含同名子串的用户目录
/// （比如 `notes.md-writer-history-old/`）都不会误判。
pub(crate) fn is_history_path(path: &Path) -> bool {
    path.components()
        .any(|component| component.as_os_str() == HISTORY_DIR_NAME)
}

/// 文档的「短名 + 扩展名」：快照命名与归属判定的依据。
///
/// 扩展名统一小写；无扩展名时按 `md` 处理（与保存时的默认编码路径一致）。
fn doc_prefix(doc_path: &Path) -> Result<(String, String), AppError> {
    let name = doc_path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| AppError::validation("无法解析文档文件名"))?;

    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("untitled");
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_lowercase())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "md".to_string());

    Ok((sanitize_stem(stem), ext))
}

/// 清洗文件名中的非法字符，保证跨平台可用。
///
/// Windows 不允许 `\ / : * ? " < > |` 与控制字符，且结尾的点和空格会被静默吞掉，
/// 所以一并替换 / 截断。结果为空时回退 `untitled`。
fn sanitize_stem(stem: &str) -> String {
    let mut cleaned = String::with_capacity(stem.len());
    for ch in stem.chars() {
        let illegal = matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            || (ch as u32) < 0x20
            || (ch as u32) == 0x7f;
        cleaned.push(if illegal { '-' } else { ch });
    }
    let trimmed = cleaned.trim_end_matches([' ', '.']).trim_start();
    if trimmed.is_empty() {
        "untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 解析快照文件名，确认它属于 `stem.ext` 这个文档，并取出时间戳。
fn parse_snapshot_name(name: &str, stem: &str, ext: &str) -> Option<(i64, String, Option<u32>)> {
    let prefix = format!("{stem}.");
    let rest = name.strip_prefix(&prefix)?;
    let suffix = format!(".{ext}");
    let core = rest.strip_suffix(&suffix)?;

    // core 形如 `YYYYMMDD-HHmmss` 或 `YYYYMMDD-HHmmss-2`
    let (timestamp, seq) = match core.split_once('-') {
        Some((date, time)) if date.len() == 8 => {
            // 时间部分可能是 `HHmmss` 或 `HHmmss-N`
            match time.split_once('-') {
                Some((time, seq)) => (format!("{date}-{time}"), seq.parse::<u32>().ok()),
                None => (format!("{date}-{time}"), None),
            }
        }
        _ => return None,
    };

    let seconds = parse_timestamp(&timestamp)?;
    Some((seconds, timestamp, seq))
}

/// 快照文件名：`<stem>.<timestamp>[-seq].<ext>`。
fn build_snapshot_name(stem: &str, timestamp: &str, seq: Option<u32>, ext: &str) -> String {
    match seq {
        Some(seq) => format!("{stem}.{timestamp}-{seq}.{ext}"),
        None => format!("{stem}.{timestamp}.{ext}"),
    }
}

fn digest_path_for(snapshot: &Path) -> PathBuf {
    let mut name = snapshot
        .file_name()
        .map(|value| value.to_os_string())
        .unwrap_or_default();
    name.push(DIGEST_SUFFIX);
    snapshot.with_file_name(name)
}

// ---------------------------------------------------------------------------
// 时间工具（不引入 chrono）
// ---------------------------------------------------------------------------

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

/// UTC 秒 → `YYYYMMDD-HHmmss`。
fn format_timestamp(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let rem = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    format!(
        "{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}"
    )
}

/// `YYYYMMDD-HHmmss` → UTC 秒。
fn parse_timestamp(value: &str) -> Option<i64> {
    let (date, time) = value.split_once('-')?;
    if date.len() != 8 || time.len() != 6 {
        return None;
    }
    let year: i64 = date[0..4].parse().ok()?;
    let month: i64 = date[4..6].parse().ok()?;
    let day: i64 = date[6..8].parse().ok()?;
    let hour: i64 = time[0..2].parse().ok()?;
    let minute: i64 = time[2..4].parse().ok()?;
    let second: i64 = time[4..6].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    Some(days_from_civil(year, month as u32, day as u32) * 86_400
        + hour * 3_600
        + minute * 60
        + second)
}

/// Howard Hinnant 的 civil_from_days。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

/// days_from_civil：与上面的函数互逆。
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = ((month + 9) % 12) as i64;
    let doy = (153 * mp + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn modified_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// 摘要
// ---------------------------------------------------------------------------

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// 读取校验文件内容（去掉空白）。文件缺失或格式非法返回 None。
fn read_digest(snapshot: &Path) -> Option<String> {
    let content = fs::read_to_string(digest_path_for(snapshot)).ok()?;
    let trimmed = content.trim().to_lowercase();
    if trimmed.len() == 64 && trimmed.chars().all(|ch| ch.is_ascii_hexdigit()) {
        Some(trimmed)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------

/// 列出本文档的所有快照（按时间倒序）。历史目录不存在时返回空。
fn scan_snapshots(doc_path: &Path) -> Result<Vec<SnapshotFile>, AppError> {
    let (stem, ext) = doc_prefix(doc_path)?;
    let dir = history_dir(doc_path)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut snapshots = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let metadata = match entry.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => continue,
        };
        let name = entry.file_name().to_string_lossy().to_string();
        let Some((created_at_secs, timestamp, seq)) = parse_snapshot_name(&name, &stem, &ext) else {
            continue;
        };
        let path = entry.path();
        let created_at_ms = (created_at_secs as u64).saturating_mul(1_000);
        let digest = read_digest(&path);
        snapshots.push(SnapshotFile {
            id: name,
            path,
            created_at_secs,
            // 文件名时间戳精度只到秒；同一秒多份时用 mtime 兜底排序。
            created_at_ms: if created_at_ms == 0 {
                modified_ms(&entry.path())
            } else {
                created_at_ms
            },
            size: metadata.len(),
            timestamp,
            seq,
            digest,
        });
    }

    snapshots.sort_by(|left, right| {
        right
            .created_at_secs
            .cmp(&left.created_at_secs)
            .then(right.seq.unwrap_or(0).cmp(&left.seq.unwrap_or(0)))
            .then(right.id.cmp(&left.id))
    });
    Ok(snapshots)
}

fn latest_snapshot(doc_path: &Path) -> Result<Option<SnapshotFile>, AppError> {
    Ok(scan_snapshots(doc_path)?.into_iter().next())
}

// ---------------------------------------------------------------------------
// 快照写入
// ---------------------------------------------------------------------------

/// 保存前快照：失败只返回告警文本，绝不阻断主保存。
pub(crate) fn maybe_snapshot(
    doc_path: &Path,
    new_bytes: &[u8],
    reason: SnapshotReason,
    options: HistoryOptions,
) -> Option<String> {
    if !options.enabled {
        return None;
    }
    match snapshot_before_save(doc_path, new_bytes, reason, options, now_secs()) {
        Ok(()) => None,
        Err(error) => Some(format!("历史版本快照失败：{error}")),
    }
}

/// 供测试 / 覆盖式恢复使用的时间可控版本。
fn snapshot_before_save(
    doc_path: &Path,
    new_bytes: &[u8],
    reason: SnapshotReason,
    options: HistoryOptions,
    now: i64,
) -> Result<(), AppError> {
    let old_bytes = match fs::read(doc_path) {
        Ok(bytes) => bytes,
        // 文件不存在（首次保存 / 另存为）时没有旧内容可备份。
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(AppError::from(error)),
    };

    let old_digest = sha256_hex(&old_bytes);
    // 内容没变（保存是空操作），不必制造副本。
    if old_digest == sha256_hex(new_bytes) {
        return Ok(());
    }

    let latest = latest_snapshot(doc_path)?;
    if let Some(latest) = &latest {
        // 与最新一份快照内容相同：说明这个旧版本已经在历史里了。
        if latest.digest.as_deref() == Some(old_digest.as_str()) {
            return Ok(());
        }
        // 自动保存节流：距最新快照不足 5 分钟就跳过。
        if reason == SnapshotReason::Auto && now.saturating_sub(latest.created_at_secs) < AUTO_THROTTLE_SECS
        {
            return Ok(());
        }
    }

    let _guard = SNAPSHOT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    write_snapshot_at(doc_path, &old_bytes, now)?;
    let _ = cleanup(doc_path, options, now);
    Ok(())
}

/// 在 `now` 时刻写入一份快照，返回落盘路径。
fn write_snapshot_at(doc_path: &Path, bytes: &[u8], now: i64) -> Result<PathBuf, AppError> {
    let (stem, ext) = doc_prefix(doc_path)?;
    let dir = history_dir(doc_path)?;
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
    }

    let timestamp = format_timestamp(now);
    let mut seq = None;
    let mut name = build_snapshot_name(&stem, &timestamp, seq, &ext);
    let mut target = dir.join(&name);
    // 同秒冲突：`-2`、`-3`……
    let mut counter = 2;
    while target.exists() {
        seq = Some(counter);
        name = build_snapshot_name(&stem, &timestamp, seq, &ext);
        target = dir.join(&name);
        counter += 1;
    }

    atomic_write(&target, bytes)?;
    atomic_write(
        &digest_path_for(&target),
        format!("{}\n", sha256_hex(bytes)).as_bytes(),
    )?;
    Ok(target)
}

// ---------------------------------------------------------------------------
// 清理（按份数 / 天数，仅作用于本文档前缀）
// ---------------------------------------------------------------------------

fn cleanup(doc_path: &Path, options: HistoryOptions, now: i64) -> Result<(), AppError> {
    let snapshots = scan_snapshots(doc_path)?;
    if snapshots.is_empty() {
        return Ok(());
    }

    let max_count = options.max_count.max(1) as usize;
    let max_days_secs = (options.max_days.max(1) as i64).saturating_mul(86_400);

    for (index, snapshot) in snapshots.iter().enumerate() {
        let too_many = index >= max_count;
        let too_old = now.saturating_sub(snapshot.created_at_secs) > max_days_secs;
        if !too_many && !too_old {
            continue;
        }
        if let Err(error) = remove_snapshot_file(&snapshot.path, false) {
            // 清理失败只记日志：不能因为删不掉旧快照就让保存失败。
            eprintln!("[history] 清理快照失败 {}: {error}", snapshot.id);
        }
    }
    Ok(())
}

/// 删除一份快照及其校验文件。`to_trash` 为真时优先走系统回收站。
fn remove_snapshot_file(path: &Path, to_trash: bool) -> Result<(), AppError> {
    let digest = digest_path_for(path);
    remove_one(path, to_trash)?;
    if digest.exists() {
        remove_one(&digest, to_trash)?;
    }
    Ok(())
}

/// 删单个文件：优先回收站，不可用时退化为直接删除。
///
/// macOS 上 `trash` 走 Finder 的 AppleScript，App 没有「控制 Finder」的自动化权限时
/// 会报 `-10004 权限违例`。历史快照是派生数据（用户文档本身另走 `trash_workspace_entry`），
/// 因此这里不能因为回收站不可用就把删除 / 清理报成失败，否则会留下谁都删不掉的孤儿文件。
fn remove_one(path: &Path, to_trash: bool) -> Result<(), AppError> {
    if to_trash && trash::delete(path).is_ok() {
        return Ok(());
    }
    fs::remove_file(path)?;
    Ok(())
}

fn remove_dir_if_empty(dir: &Path) {
    if let Ok(mut entries) = fs::read_dir(dir) {
        if entries.next().is_none() {
            let _ = fs::remove_dir(dir);
        }
    }
}

// ---------------------------------------------------------------------------
// 命令：列表 / 预览 / 恢复 / 删除 / 清空
// ---------------------------------------------------------------------------

/// 列出文档的历史版本。
///
/// 只读目录元信息与 `.sha256` 文件内容，**不读快照正文、不重算摘要**：
/// 面板打开时不会因为几十份大文件而卡顿；真正的校验发生在 `read` / `restore`。
#[tauri::command]
pub fn list_document_history(path: String) -> Result<Vec<DocumentHistoryEntryDto>, AppError> {
    let doc_path = PathBuf::from(&path);
    let snapshots = scan_snapshots(&doc_path)?;
    Ok(snapshots
        .into_iter()
        .map(|snapshot| DocumentHistoryEntryDto {
            id: snapshot.id,
            created_at_ms: snapshot.created_at_ms,
            size: snapshot.size,
            digest_missing: snapshot.digest.is_none(),
            sha256: snapshot.digest,
        })
        .collect())
}

/// 校验快照并返回其原始字节。
fn verified_bytes(doc_path: &Path, id: &str) -> Result<(PathBuf, Vec<u8>), AppError> {
    let snapshot_path = resolve_snapshot_path(doc_path, id)?;
    let bytes = fs::read(&snapshot_path)?;
    let expected = read_digest(&snapshot_path)
        .ok_or_else(|| AppError::validation("版本已损坏：缺少校验信息"))?;
    let actual = sha256_hex(&bytes);
    if actual != expected {
        return Err(AppError::validation("版本已损坏：校验值不匹配"));
    }
    Ok((snapshot_path, bytes))
}

/// 把 `id` 解析成历史目录内的真实路径，并拒绝一切越界写法。
fn resolve_snapshot_path(doc_path: &Path, id: &str) -> Result<PathBuf, AppError> {
    if id.is_empty()
        || id == "."
        || id == ".."
        || id.contains('/')
        || id.contains('\\')
        || id.contains('\0')
    {
        return Err(AppError::validation("非法的历史版本标识"));
    }
    let (stem, ext) = doc_prefix(doc_path)?;
    if parse_snapshot_name(id, &stem, &ext).is_none() {
        return Err(AppError::validation("非法的历史版本标识"));
    }
    let dir = history_dir(doc_path)?;
    let path = dir.join(id);
    if !path.exists() {
        return Err(AppError::validation("历史版本不存在"));
    }
    Ok(path)
}

/// 只读预览：先校验摘要，再按原始字节解码（UTF-8 优先，回退 GB18030）。
#[tauri::command]
pub fn read_document_history(path: String, id: String) -> Result<DocumentHistoryReadDto, AppError> {
    let doc_path = PathBuf::from(&path);
    let (_, bytes) = verified_bytes(&doc_path, &id)?;
    let (content, encoding) = crate::commands::document::decode_bytes(&bytes);
    Ok(DocumentHistoryReadDto {
        content,
        encoding,
        sha256: sha256_hex(&bytes),
    })
}

/// 恢复历史版本。默认另存为；覆盖当前文档必须显式确认，且覆盖前再快照现场。
#[tauri::command]
pub fn restore_document_history(
    path: String,
    id: String,
    mode: String,
    target_path: Option<String>,
    confirm_overwrite: bool,
) -> Result<DocumentRestoreResult, AppError> {
    let doc_path = PathBuf::from(&path);
    let (_, bytes) = verified_bytes(&doc_path, &id)?;
    let doc_dir = doc_path
        .parent()
        .ok_or_else(|| AppError::validation("无法获取文档目录"))?
        .to_path_buf();

    match mode.as_str() {
        "overwrite" => {
            if !confirm_overwrite {
                return Err(AppError::validation("覆盖恢复需要二次确认"));
            }
            // 覆盖前把磁盘现场再快照一次：恢复本身也不该丢内容。
            let _ = snapshot_before_save(
                &doc_path,
                &bytes,
                SnapshotReason::Manual,
                HistoryOptions::default(),
                now_secs(),
            );
            atomic_write(&doc_path, &bytes)?;
            Ok(DocumentRestoreResult {
                path,
                last_modified_ms: modified_ms(&doc_path),
                snapshot_warning: None,
            })
        }
        _ => {
            let target = match target_path {
                Some(value) if !value.trim().is_empty() => PathBuf::from(value),
                _ => default_restore_target(&doc_path)?,
            };
            ensure_within_dir(&doc_dir, &target)?;
            let target = unique_target(&target);

            // 快照原始字节直接落盘：不经解码 / 编码，保证与快照逐字节相同。
            atomic_write(&target, &bytes).map_err(|_| AppError::validation("无法写入目标文件"))?;
            Ok(DocumentRestoreResult {
                path: target.to_string_lossy().to_string(),
                last_modified_ms: modified_ms(&target),
                snapshot_warning: None,
            })
        }
    }
}

/// 另存为的默认目标：`<stem>.restored-<timestamp>.<ext>`。
fn default_restore_target(doc_path: &Path) -> Result<PathBuf, AppError> {
    let (stem, ext) = doc_prefix(doc_path)?;
    let dir = doc_path
        .parent()
        .ok_or_else(|| AppError::validation("无法获取文档目录"))?;
    Ok(dir.join(format!(
        "{stem}.restored-{}.{ext}",
        format_timestamp(now_secs())
    )))
}

/// 目标已存在时追加序号，绝不覆盖用户已有文件。
fn unique_target(target: &Path) -> PathBuf {
    if !target.exists() {
        return target.to_path_buf();
    }
    let stem = target
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("restored");
    let ext = target.extension().and_then(|value| value.to_str());
    for suffix in 2.. {
        let name = match ext {
            Some(ext) => format!("{stem}-{suffix}.{ext}"),
            None => format!("{stem}-{suffix}"),
        };
        let candidate = target.with_file_name(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!("unbounded suffix loop must return before exhausting usize");
}

/// 目标必须落在文档目录（或其子目录）内。
///
/// 用规范化后的**父目录**做 `starts_with` 组件比较，避免 `/a/doc` 前缀误放行 `/a/doc-secret`，
/// 同时挡住符号链接越界（`canonicalize` 会解析链接）。
fn ensure_within_dir(base: &Path, target: &Path) -> Result<(), AppError> {
    let base_canonical = base
        .canonicalize()
        .map_err(|_| AppError::validation("文档目录不可用"))?;
    let parent = target
        .parent()
        .ok_or_else(|| AppError::validation("无法解析目标路径"))?;
    let parent_canonical = parent
        .canonicalize()
        .map_err(|_| AppError::validation("目标目录不存在"))?;
    if !parent_canonical.starts_with(&base_canonical) {
        return Err(AppError::validation("目标路径必须位于文档所在目录内"));
    }
    Ok(())
}

/// 删除单份历史版本（同时删校验文件）。
#[tauri::command]
pub fn delete_document_history(path: String, id: String) -> Result<(), AppError> {
    let doc_path = PathBuf::from(&path);
    let snapshot_path = resolve_snapshot_path(&doc_path, &id)?;
    remove_snapshot_file(&snapshot_path, true)?;
    Ok(())
}

/// 清空**本文档**的历史版本（不是清空整个历史目录）。
#[tauri::command]
pub fn clear_document_history(path: String) -> Result<(), AppError> {
    let doc_path = PathBuf::from(&path);
    let snapshots = scan_snapshots(&doc_path)?;
    let mut first_error: Option<AppError> = None;
    for snapshot in snapshots {
        if let Err(error) = remove_snapshot_file(&snapshot.path, true) {
            first_error.get_or_insert(error);
        }
    }
    match first_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

// ---------------------------------------------------------------------------
// 与文件树写操作同步：重命名 / 移动 / 删除
// ---------------------------------------------------------------------------

/// 文档重命名 / 移动后，把历史快照迁到新位置并改前缀。
///
/// - 同目录改名：只改前缀；
/// - 跨目录移动：把快照搬到目标目录的 `.md-writer-history/`；
/// - 目录本身改名 / 移动不需要调用（历史目录在目录内部，会跟着走）。
pub(crate) fn relocate_document_history(old_doc: &Path, new_doc: &Path) -> Result<(), AppError> {
    let old_dir = history_dir(old_doc)?;
    if !old_dir.exists() {
        return Ok(());
    }
    let (old_stem, old_ext) = doc_prefix(old_doc)?;
    let (new_stem, new_ext) = doc_prefix(new_doc)?;
    let new_dir = history_dir(new_doc)?;

    let snapshots = scan_snapshots(old_doc)?;
    if snapshots.is_empty() {
        return Ok(());
    }

    if old_dir != new_dir && !new_dir.exists() {
        fs::create_dir_all(&new_dir)?;
    }

    for snapshot in snapshots {
        if old_dir == new_dir && old_stem == new_stem && old_ext == new_ext {
            break;
        }
        let mut target_name =
            build_snapshot_name(&new_stem, &snapshot.timestamp, snapshot.seq, &new_ext);
        let mut target = new_dir.join(&target_name);
        // 目标目录已有同名快照（两个同名文件来自不同目录）时追加序号，不覆盖。
        let mut counter = match snapshot.seq {
            Some(seq) => seq + 1,
            None => 2,
        };
        while target.exists() {
            target_name = build_snapshot_name(&new_stem, &snapshot.timestamp, Some(counter), &new_ext);
            target = new_dir.join(&target_name);
            counter += 1;
        }

        move_file(&snapshot.path, &target)?;
        let digest = digest_path_for(&snapshot.path);
        if digest.exists() {
            let target_digest = digest_path_for(&target);
            move_file(&digest, &target_digest)?;
        }
    }

    if old_dir != new_dir {
        remove_dir_if_empty(&old_dir);
    }
    Ok(())
}

/// 文档删除后，把它的历史快照与校验文件一并送入系统回收站。
///
/// 失败不阻断文档删除，返回告警文本给前端。
pub(crate) fn trash_document_history(doc_path: &Path) -> Option<String> {
    let snapshots = match scan_snapshots(doc_path) {
        Ok(snapshots) => snapshots,
        Err(error) => return Some(format!("历史版本清理失败：{error}")),
    };
    if snapshots.is_empty() {
        return None;
    }

    let mut failures = Vec::new();
    for snapshot in snapshots {
        if let Err(error) = remove_snapshot_file(&snapshot.path, true) {
            failures.push(format!("{}（{error}）", snapshot.id));
        }
    }

    if let Ok(dir) = history_dir(doc_path) {
        remove_dir_if_empty(&dir);
    }

    if failures.is_empty() {
        None
    } else {
        Some(format!(
            "部分历史版本未能移入回收站：{}",
            failures.join("、")
        ))
    }
}

/// 同卷走 rename；跨卷（EXDEV）退化为复制 + 删源。
fn move_file(from: &Path, to: &Path) -> Result<(), AppError> {
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(error) if error.raw_os_error() == Some(18) => {
            fs::copy(from, to)?;
            fs::remove_file(from)?;
            Ok(())
        }
        Err(error) => Err(AppError::from(error)),
    }
}

/// 供测试使用：按前缀筛出本文档的快照名集合，验证作用域隔离。
#[cfg(test)]
use std::collections::HashSet;

#[cfg(test)]
fn snapshot_ids(doc_path: &Path) -> HashSet<String> {
    scan_snapshots(doc_path)
        .unwrap()
        .into_iter()
        .map(|snapshot| snapshot.id)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_dir() -> PathBuf {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let seq = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("markdown-ed-history-{millis}-{seq}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn history_options() -> HistoryOptions {
        HistoryOptions::default()
    }

    #[test]
    fn timestamp_format_and_parse_roundtrip() {
        let stamp = format_timestamp(1_765_000_000);
        assert_eq!(stamp, "20251206-054640");
        assert_eq!(parse_timestamp(&stamp), Some(1_765_000_000));
        assert_eq!(parse_timestamp("20251399-000000"), None);
        assert_eq!(parse_timestamp("2025-1206"), None);
    }

    #[test]
    fn first_save_creates_no_snapshot() {
        let dir = test_dir();
        let doc = dir.join("notes.md");

        let warning = maybe_snapshot(&doc, b"# first", SnapshotReason::Manual, history_options());

        assert!(warning.is_none());
        assert!(!history_dir(&doc).unwrap().exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn identical_content_skips_snapshot() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"same").unwrap();

        maybe_snapshot(&doc, b"same", SnapshotReason::Manual, history_options());

        assert!(snapshot_ids(&doc).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn manual_save_snapshots_old_bytes_verbatim() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        // GB18030 的“中文”，不是合法 UTF-8：快照必须原样保存，解码会损坏它。
        let old_bytes = vec![0xd6, 0xd0, 0xce, 0xc4];
        fs::write(&doc, &old_bytes).unwrap();

        let warning = maybe_snapshot(&doc, b"# new", SnapshotReason::Manual, history_options());

        assert!(warning.is_none());
        let snapshots = scan_snapshots(&doc).unwrap();
        assert_eq!(snapshots.len(), 1);
        assert_eq!(fs::read(&snapshots[0].path).unwrap(), old_bytes);
        assert_eq!(
            snapshots[0].digest.as_deref(),
            Some(sha256_hex(&old_bytes).as_str())
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn same_old_bytes_are_not_snapshotted_twice() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"v1").unwrap();

        maybe_snapshot(&doc, b"v2", SnapshotReason::Manual, history_options());
        // 磁盘仍是 v1（模拟上次保存失败），再来一次不应产生第二份同内容快照。
        maybe_snapshot(&doc, b"v3", SnapshotReason::Manual, history_options());

        assert_eq!(snapshot_ids(&doc).len(), 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn auto_save_is_throttled_but_manual_is_not() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"v1").unwrap();
        let now = now_secs();

        snapshot_before_save(&doc, b"v2", SnapshotReason::Manual, history_options(), now).unwrap();
        fs::write(&doc, b"v2").unwrap();
        // 60 秒后的自动保存：节流窗口内，跳过
        snapshot_before_save(
            &doc,
            b"v3",
            SnapshotReason::Auto,
            history_options(),
            now + 60,
        )
        .unwrap();
        assert_eq!(snapshot_ids(&doc).len(), 1);

        // 同一时刻的手动保存不受节流限制
        snapshot_before_save(&doc, b"v4", SnapshotReason::Manual, history_options(), now + 60)
            .unwrap();
        assert_eq!(snapshot_ids(&doc).len(), 2);

        // 超过 5 分钟的自动保存放行（窗口相对「最新一份快照」，那份在 now+60）
        fs::write(&doc, b"v4").unwrap();
        snapshot_before_save(
            &doc,
            b"v5",
            SnapshotReason::Auto,
            history_options(),
            now + AUTO_THROTTLE_SECS + 61,
        )
        .unwrap();
        assert_eq!(snapshot_ids(&doc).len(), 3);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn same_second_snapshots_get_sequence_suffix() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let now = now_secs();

        let first = write_snapshot_at(&doc, b"a", now).unwrap();
        let second = write_snapshot_at(&doc, b"b", now).unwrap();

        assert_ne!(first, second);
        assert!(second
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains("-2."));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn list_reads_only_metadata_and_flags_missing_digest() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let now = now_secs();
        let snapshot = write_snapshot_at(&doc, b"body", now).unwrap();
        fs::remove_file(digest_path_for(&snapshot)).unwrap();

        let entries = list_document_history(doc.to_string_lossy().to_string()).unwrap();

        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].size, 4);
        assert!(entries[0].digest_missing);
        assert!(entries[0].sha256.is_none());
        assert_eq!(entries[0].created_at_ms, (now as u64) * 1_000);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn list_only_covers_current_document_prefix() {
        let dir = test_dir();
        let notes = dir.join("notes.md");
        let other = dir.join("other.md");
        write_snapshot_at(&notes, b"a", now_secs()).unwrap();
        write_snapshot_at(&other, b"b", now_secs()).unwrap();

        let entries = list_document_history(notes.to_string_lossy().to_string()).unwrap();

        assert_eq!(entries.len(), 1);
        assert!(entries[0].id.starts_with("notes."));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_rejects_tampered_snapshot() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let snapshot = write_snapshot_at(&doc, b"original", now_secs()).unwrap();
        fs::write(&snapshot, b"tampered").unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();

        let error = read_document_history(doc.to_string_lossy().to_string(), id).unwrap_err();

        match error {
            AppError::Validation(message) => assert!(message.contains("版本已损坏")),
            other => panic!("expected validation error, got {:?}", other),
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_rejects_missing_digest_file() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let snapshot = write_snapshot_at(&doc, b"original", now_secs()).unwrap();
        fs::remove_file(digest_path_for(&snapshot)).unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();

        let error = read_document_history(doc.to_string_lossy().to_string(), id).unwrap_err();

        assert!(error.to_string().contains("缺少校验信息"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_decodes_gb18030_snapshot() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let bytes = vec![0xd6, 0xd0, 0xce, 0xc4];
        let snapshot = write_snapshot_at(&doc, &bytes, now_secs()).unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();

        let result = read_document_history(doc.to_string_lossy().to_string(), id).unwrap();

        assert_eq!(result.content, "中文");
        assert_eq!(result.encoding, "gb18030");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn restore_save_as_writes_exact_bytes_and_keeps_original_untouched() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"current").unwrap();
        let snapshot = write_snapshot_at(&doc, b"old-bytes", now_secs()).unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();

        let result = restore_document_history(
            doc.to_string_lossy().to_string(),
            id,
            "saveAs".to_string(),
            None,
            false,
        )
        .unwrap();

        let restored = PathBuf::from(&result.path);
        assert_eq!(fs::read(&restored).unwrap(), b"old-bytes");
        assert_eq!(fs::read(&doc).unwrap(), b"current");
        assert!(restored
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains(".restored-"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn restore_save_as_appends_suffix_when_target_exists() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"current").unwrap();
        let snapshot = write_snapshot_at(&doc, b"old", now_secs()).unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();
        let target = dir.join("restored.md");
        fs::write(&target, b"occupied").unwrap();

        let result = restore_document_history(
            doc.to_string_lossy().to_string(),
            id,
            "saveAs".to_string(),
            Some(target.to_string_lossy().to_string()),
            false,
        )
        .unwrap();

        assert_eq!(fs::read(&result.path).unwrap(), b"old");
        assert_eq!(fs::read(&target).unwrap(), b"occupied");
        assert!(result.path.ends_with("restored-2.md"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn restore_save_as_rejects_target_outside_document_dir() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"current").unwrap();
        let snapshot = write_snapshot_at(&doc, b"old", now_secs()).unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();
        // 文档目录的兄弟目录（既不在文档目录内，也不能被 `/a/doc` 前缀误放行）
        let sibling = dir.with_file_name(format!(
            "{}-secret",
            dir.file_name().unwrap().to_string_lossy()
        ));
        fs::create_dir_all(&sibling).unwrap();

        for target in [sibling.join("x.md"), sibling.join("nested").join("x.md")] {
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let error = restore_document_history(
                doc.to_string_lossy().to_string(),
                id.clone(),
                "saveAs".to_string(),
                Some(target.to_string_lossy().to_string()),
                false,
            )
            .unwrap_err();
            assert!(error.to_string().contains("目标路径必须位于文档所在目录内"));
        }
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(sibling);
    }

    #[test]
    fn restore_overwrite_requires_confirmation_and_snapshots_current_disk() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"current").unwrap();
        let snapshot = write_snapshot_at(&doc, b"old", now_secs()).unwrap();
        let id = snapshot.file_name().unwrap().to_string_lossy().to_string();

        let error = restore_document_history(
            doc.to_string_lossy().to_string(),
            id.clone(),
            "overwrite".to_string(),
            None,
            false,
        )
        .unwrap_err();
        assert!(error.to_string().contains("二次确认"));
        assert_eq!(fs::read(&doc).unwrap(), b"current");

        restore_document_history(
            doc.to_string_lossy().to_string(),
            id,
            "overwrite".to_string(),
            None,
            true,
        )
        .unwrap();

        assert_eq!(fs::read(&doc).unwrap(), b"old");
        // 覆盖前的 "current" 进入历史
        let ids = snapshot_ids(&doc);
        assert!(ids.len() >= 2);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn path_escape_ids_are_rejected() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let escape = dir.join("..").join("evil.md");
        fs::write(&escape, b"x").unwrap();

        for bad in ["../evil.md", "/etc/passwd", "evil.md", "notes.md", ".notes.md"] {
            let error = read_document_history(doc.to_string_lossy().to_string(), bad.to_string())
                .unwrap_err();
            assert!(error.to_string().contains("非法的历史版本标识"), "id={bad}");
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn delete_and_clear_only_touch_current_document() {
        let dir = test_dir();
        let notes = dir.join("notes.md");
        let other = dir.join("other.md");
        let first = write_snapshot_at(&notes, b"a", now_secs()).unwrap();
        write_snapshot_at(&other, b"b", now_secs()).unwrap();

        let first_id = first.file_name().unwrap().to_string_lossy().to_string();
        delete_document_history(notes.to_string_lossy().to_string(), first_id).unwrap();
        assert!(snapshot_ids(&notes).is_empty());
        assert_eq!(snapshot_ids(&other).len(), 1);

        write_snapshot_at(&notes, b"c", now_secs()).unwrap();
        clear_document_history(notes.to_string_lossy().to_string()).unwrap();
        assert!(snapshot_ids(&notes).is_empty());
        assert_eq!(snapshot_ids(&other).len(), 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cleanup_respects_max_count_and_max_days() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        let now = now_secs();
        // 造 5 份：4 份近期的 + 1 份 10 天前的
        for offset in [60, 50, 40, 30] {
            write_snapshot_at(&doc, b"x", now - offset).unwrap();
        }
        write_snapshot_at(&doc, b"x", now - 10 * 86_400).unwrap();
        fs::write(&doc, b"disk").unwrap();

        let options = HistoryOptions {
            enabled: true,
            max_count: 3,
            max_days: 7,
        };
        snapshot_before_save(&doc, b"next", SnapshotReason::Manual, options, now).unwrap();

        let ids = snapshot_ids(&doc);
        // 新写 1 份 + 保留最近 3 份中的 2 份（第 4 份超份数），10 天前那份按天数被清
        assert_eq!(ids.len(), 3);
        assert!(ids.iter().all(|id| !id.contains(&format_timestamp(now - 10 * 86_400))));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn disabled_history_writes_nothing() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"v1").unwrap();
        let options = HistoryOptions {
            enabled: false,
            max_count: 30,
            max_days: 7,
        };

        let warning = maybe_snapshot(&doc, b"v2", SnapshotReason::Manual, options);

        assert!(warning.is_none());
        assert!(snapshot_ids(&doc).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn relocate_same_dir_renames_prefix() {
        let dir = test_dir();
        let old = dir.join("old-name.md");
        let new = dir.join("new-name.md");
        fs::write(&old, b"v1").unwrap();
        write_snapshot_at(&old, b"v1", now_secs()).unwrap();

        relocate_document_history(&old, &new).unwrap();

        assert!(snapshot_ids(&old).is_empty());
        let ids = snapshot_ids(&new);
        assert_eq!(ids.len(), 1);
        assert!(ids.iter().all(|id| id.starts_with("new-name.")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn relocate_across_dirs_moves_bytes_and_keeps_timestamp() {
        let dir = test_dir();
        let from_dir = dir.join("from");
        let to_dir = dir.join("to");
        fs::create_dir_all(&from_dir).unwrap();
        fs::create_dir_all(&to_dir).unwrap();
        let old = from_dir.join("notes.md");
        let new = to_dir.join("notes.md");
        fs::write(&old, b"v1").unwrap();
        let snapshot = write_snapshot_at(&old, b"v1-bytes", now_secs()).unwrap();
        let old_id = snapshot.file_name().unwrap().to_string_lossy().to_string();

        relocate_document_history(&old, &new).unwrap();

        let ids = snapshot_ids(&new);
        assert_eq!(ids.len(), 1);
        assert!(ids.contains(&old_id));
        let snapshot_path = history_dir(&new).unwrap().join(&old_id);
        assert_eq!(fs::read(&snapshot_path).unwrap(), b"v1-bytes");
        assert!(digest_path_for(&snapshot_path).exists());
        // 源目录的历史目录被移除
        assert!(!history_dir(&old).unwrap().exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn trash_document_history_moves_snapshots_out() {
        let dir = test_dir();
        let doc = dir.join("notes.md");
        fs::write(&doc, b"v1").unwrap();
        write_snapshot_at(&doc, b"v1", now_secs()).unwrap();

        // 测试里不真的调用系统回收站（CI 无桌面会话），直接用内部删除路径验证扫描逻辑
        for snapshot in scan_snapshots(&doc).unwrap() {
            remove_snapshot_file(&snapshot.path, false).unwrap();
        }

        assert!(scan_snapshots(&doc).unwrap().is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sanitize_stem_replaces_illegal_chars() {
        assert_eq!(sanitize_stem("a/b:c*?"), "a-b-c--");
        assert_eq!(sanitize_stem("   "), "untitled");
        assert_eq!(sanitize_stem("名字"), "名字");
    }
}
