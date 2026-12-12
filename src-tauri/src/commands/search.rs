//! 跨文件全文搜索。
//!
//! 设计要点：
//! - 无索引：每次实时遍历磁盘，范围限定在已打开的工作区根目录。
//! - 不阻塞 UI：命令为 `async`，扫描体在 `spawn_blocking` 里跑。
//! - 可取消：按 `requestId` 注册取消位，扫描循环周期性检查。
//! - 未保存内容优先：前端把脏标签内容作为 `buffer_overrides` 传入，
//!   命中路径时取代磁盘内容，保证搜索结果与编辑器一致。
//! - 复用既有口径：扩展名判定走 `workspace::file_kind_from_path`，
//!   字节解码走 `document::decode_bytes`（UTF-8 → GB18030 兜底）。

use crate::commands::document::decode_bytes;
use crate::commands::workspace::file_kind_from_path;
use crate::error::AppError;
use crate::models::{
    SearchBufferOverride, SearchFileResult, SearchMatch, SearchOptions, SearchResponse,
    WorkspaceEntryKind,
};
use crate::state::SearchCancelState;
use ignore::WalkBuilder;
use regex::{Regex, RegexBuilder};
use std::borrow::Cow;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tauri::State;

const DEFAULT_MAX_RESULTS: u32 = 500;
const DEFAULT_MAX_FILES: u32 = 20000;
const DEFAULT_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// 单个文件最多返回的命中详情条数（超出只计数不返回，避免单文件刷屏）。
const MAX_MATCHES_PER_FILE: u32 = 100;
/// 未保存缓冲区单文件体积上限。
const MAX_OVERRIDE_BYTES: usize = 2 * 1024 * 1024;
/// 未保存缓冲区总体积上限。
const MAX_OVERRIDES_TOTAL_BYTES: usize = 8 * 1024 * 1024;
/// 命中行显示窗口的字符数（超出以命中为中心截断）。
const MAX_LINE_CHARS: usize = 512;
/// 二进制探测字节数。
const BINARY_PROBE_BYTES: usize = 8192;

#[tauri::command]
pub async fn search_workspace(
    state: State<'_, SearchCancelState>,
    options: SearchOptions,
) -> Result<SearchResponse, AppError> {
    if options.request_id.trim().is_empty() {
        return Err(AppError::validation("缺少搜索请求 id"));
    }
    let matcher = Matcher::build(
        &options.query,
        options.case_sensitive,
        options.use_regex,
        options.whole_word,
    )?;

    let cancel = state.register(&options.request_id)?;
    let request_id = options.request_id.clone();

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        run_search(&options, &matcher, &cancel)
    })
    .await;

    state.unregister(&request_id);

    match outcome {
        Ok(result) => result,
        Err(error) => Err(AppError::Native(format!("搜索任务执行失败: {error}"))),
    }
}

#[tauri::command]
pub fn cancel_search(
    state: State<'_, SearchCancelState>,
    request_id: String,
) -> Result<bool, AppError> {
    state.cancel(&request_id)
}

// ---------------------------------------------------------------------------
// 匹配器
// ---------------------------------------------------------------------------

struct Matcher {
    regex: Regex,
    whole_word: bool,
}

impl Matcher {
    fn build(
        query: &str,
        case_sensitive: bool,
        use_regex: bool,
        whole_word: bool,
    ) -> Result<Self, AppError> {
        if query.trim().is_empty() {
            return Err(AppError::validation("搜索内容不能为空"));
        }

        // 字面量模式先转义再交给正则引擎：大小写不敏感与 Unicode 折叠都由引擎保证，
        // 不必手写 toLowerCase（那样中文与特殊字符的列号会对不上）。
        let pattern = if use_regex {
            query.to_string()
        } else {
            regex::escape(query)
        };

        let regex = RegexBuilder::new(&pattern)
            .case_insensitive(!case_sensitive)
            .build()
            .map_err(|error| AppError::validation(format!("正则表达式无效: {error}")))?;

        Ok(Self { regex, whole_word })
    }

    /// 返回行内命中的字节区间。零宽匹配（如 `^`）不产出结果，否则无法高亮也无跳转意义。
    fn find_in_line(&self, line: &str) -> Vec<(usize, usize)> {
        let mut hits = Vec::new();
        for capture in self.regex.find_iter(line) {
            let (start, end) = (capture.start(), capture.end());
            if end <= start {
                continue;
            }
            if self.whole_word && !has_word_boundary(line, start, end) {
                continue;
            }
            hits.push((start, end));
        }
        hits
    }
}

/// 整词边界：命中前后都不是 ASCII 字母/数字/下划线。
///
/// 不使用正则 `\b`：它把中文视为非单词字符，`\b搜索\b` 在「这是搜索啊」里
/// 恰好也成立，但 `\bhello\b` 的行为在混合文本里不稳定。这里显式定义
/// 「词字符」= `[A-Za-z0-9_]`，对中文而言等于「整词不生效」，与产品预期一致。
fn has_word_boundary(line: &str, start: usize, end: usize) -> bool {
    let before = line.get(..start).and_then(|value| value.chars().next_back());
    let after = line.get(end..).and_then(|value| value.chars().next());
    !before.map(is_word_char).unwrap_or(false) && !after.map(is_word_char).unwrap_or(false)
}

fn is_word_char(value: char) -> bool {
    value.is_ascii_alphanumeric() || value == '_'
}

// ---------------------------------------------------------------------------
// 扫描主体
// ---------------------------------------------------------------------------

fn run_search(
    options: &SearchOptions,
    matcher: &Matcher,
    cancel: &AtomicBool,
) -> Result<SearchResponse, AppError> {
    let started = Instant::now();
    let root = PathBuf::from(&options.root_path);
    if !root.is_dir() {
        return Err(AppError::validation("工作区文件夹不存在或不是目录"));
    }

    let max_results = options.max_results.unwrap_or(DEFAULT_MAX_RESULTS).max(1);
    let max_files = options.max_files.unwrap_or(DEFAULT_MAX_FILES).max(1);
    let max_file_bytes = options
        .max_file_bytes
        .unwrap_or(DEFAULT_MAX_FILE_BYTES)
        .max(1024);

    let (overrides, overrides_dropped) = build_overrides(&options.buffer_overrides, max_file_bytes);

    let mut files: Vec<SearchFileResult> = Vec::new();
    let mut total_matches: u32 = 0;
    let mut scanned_files: u32 = 0;
    let mut skipped_binary: u32 = 0;
    let mut skipped_large: u32 = 0;
    let mut truncated = false;
    let mut cancelled = false;

    let mut walker = WalkBuilder::new(&root);
    walker
        // 非 git 仓库目录里也让 .gitignore 生效：用户在工作区放 ignore 文件是明确意图。
        .require_git(false)
        // 显式跳过隐藏项（这是 WalkBuilder 的默认值，写出来是为了防回归）：
        // `.md-writer-history/` 下的历史快照不能被搜到，`.images/` 里的图片也不必进扫描。
        .hidden(true)
        .follow_links(false);
    let mut walk = walker.build();

    while let Some(entry) = walk.next() {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        if scanned_files >= max_files {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }

        let path = entry.path();
        if !is_searchable(path) {
            continue;
        }

        scanned_files += 1;
        // 预算已耗尽：不再进入扫描，避免“剩余为 0 但仍在遍历”的死循环。
        if total_matches >= max_results {
            truncated = true;
            break;
        }
        let remaining = max_results.saturating_sub(total_matches) as usize;
        let per_file_cap = MAX_MATCHES_PER_FILE.min(remaining as u32) as usize;

        // 未保存缓冲区优先。命中时跳过读盘、二进制探测与体积上限（体积在
        // build_overrides 阶段已校验，超限项被丢弃并计入 overrides_dropped）。
        let buffer = lookup_override(&overrides, path);
        let from_buffer = buffer.is_some();
        let content: Cow<'_, str> = match buffer {
            Some(text) => Cow::Borrowed(text),
            None => {
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                if metadata.len() == 0 {
                    continue;
                }
                if metadata.len() > max_file_bytes {
                    skipped_large += 1;
                    continue;
                }
                let Ok(bytes) = fs::read(path) else { continue };
                if is_binary(&bytes) {
                    skipped_binary += 1;
                    continue;
                }
                let (text, _encoding) = decode_bytes(&bytes);
                Cow::Owned(text)
            }
        };

        let (matches, count) = scan_content(&content, matcher, per_file_cap);
        if count == 0 {
            continue;
        }

        // total_matches 只统计真正返回的详情条数，与 matches 长度严格对齐；
        // 该文件的真实命中总数记在 match_count 里，供界面显示「还有 N 处」。
        if (matches.len() as u32) < count {
            truncated = true;
        }
        total_matches += matches.len() as u32;
        files.push(SearchFileResult {
            path: path.to_string_lossy().to_string(),
            relative_path: relative_path(&root, path),
            file_name: path
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default(),
            match_count: count,
            from_buffer,
            matches,
        });

        if total_matches >= max_results {
            truncated = true;
            break;
        }
    }

    files.sort_by(|left, right| {
        left.relative_path
            .to_lowercase()
            .cmp(&right.relative_path.to_lowercase())
    });

    Ok(SearchResponse {
        total_files: files.len() as u32,
        files,
        total_matches,
        scanned_files,
        truncated,
        cancelled,
        elapsed_ms: started.elapsed().as_millis() as u64,
        skipped_binary,
        skipped_large,
        overrides_dropped,
    })
}

/// 建立「路径 → 未保存内容」索引，同时登记原始路径与规范化路径。
///
/// macOS 上 `FSEvents`/`temp_dir()` 会出现 `/private/var/...` 与 `/var/...`
/// 两种写法指向同一文件，只按字面量比对会漏覆盖；规范化一次即可对齐口径。
fn build_overrides(
    overrides: &[SearchBufferOverride],
    max_file_bytes: u64,
) -> (HashMap<PathBuf, &str>, u32) {
    let mut map: HashMap<PathBuf, &str> = HashMap::new();
    let mut dropped: u32 = 0;
    let mut total_bytes: usize = 0;

    for item in overrides {
        let content_bytes = item.content.len();
        let per_file_limit = max_file_bytes.min(MAX_OVERRIDE_BYTES as u64);
        if content_bytes as u64 > per_file_limit
            || total_bytes.saturating_add(content_bytes) > MAX_OVERRIDES_TOTAL_BYTES
        {
            dropped += 1;
            continue;
        }
        total_bytes += content_bytes;

        let raw = PathBuf::from(&item.path);
        map.insert(raw.clone(), item.content.as_str());
        if let Ok(canonical) = fs::canonicalize(&raw) {
            if canonical != raw {
                map.insert(canonical, item.content.as_str());
            }
        }
    }

    (map, dropped)
}

/// 查找未保存内容：先按原始路径命中（常见且零开销），miss 再尝试规范化路径。
fn lookup_override<'a>(overrides: &'a HashMap<PathBuf, &'a str>, path: &Path) -> Option<&'a str> {
    if let Some(content) = overrides.get(path) {
        return Some(*content);
    }
    let canonical = fs::canonicalize(path).ok()?;
    overrides.get(canonical.as_path()).copied()
}

/// 与侧栏「可打开文件」口径保持一致：Markdown / 文本 / 代码参与搜索，图片与未识别类型跳过。
fn is_searchable(path: &Path) -> bool {
    matches!(
        file_kind_from_path(path),
        Some(WorkspaceEntryKind::Markdown | WorkspaceEntryKind::Text | WorkspaceEntryKind::Code)
    )
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes
        .iter()
        .take(BINARY_PROBE_BYTES)
        .any(|byte| *byte == 0)
}

fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 逐行扫描。返回（用于展示的命中详情，该文件命中总数）。
fn scan_content(
    content: &str,
    matcher: &Matcher,
    capture_cap: usize,
) -> (Vec<SearchMatch>, u32) {
    let mut captured: Vec<SearchMatch> = Vec::new();
    let mut total: u32 = 0;

    for (index, raw_line) in content.lines().enumerate() {
        // 兼容 CRLF 文件：行尾的 \r 不参与匹配，也不计入列宽。
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let hits = matcher.find_in_line(line);
        if hits.is_empty() {
            continue;
        }

        total += hits.len() as u32;
        if captured.len() >= capture_cap {
            continue;
        }
        for (start, end) in hits {
            if captured.len() >= capture_cap {
                break;
            }
            captured.push(build_match(line, index + 1, start, end));
        }
    }

    (captured, total)
}

fn build_match(line: &str, line_number: usize, start: usize, end: usize) -> SearchMatch {
    let char_start = line.get(..start).map(|value| value.chars().count()).unwrap_or(0);
    let char_len = line
        .get(start..end)
        .map(|value| value.chars().count())
        .unwrap_or(0)
        .max(1);
    let (line_text, display_start, truncated) = clip_line(line, char_start, char_len);

    SearchMatch {
        line: line_number as u32,
        // column 指向真实文件里的字符列，用于跳转；display_start 用于渲染高亮。
        column: char_start as u32 + 1,
        match_start: display_start as u32,
        match_len: char_len as u32,
        line_text,
        truncated,
    }
}

/// 超长行以命中为中心截断到 `MAX_LINE_CHARS` 字符，两端补省略号。
/// 返回（截断后的文本，命中在该文本内的 0-based 字符偏移，是否截断）。
fn clip_line(line: &str, match_char: usize, match_len: usize) -> (String, usize, bool) {
    let total = line.chars().count();
    if total <= MAX_LINE_CHARS {
        return (line.to_string(), match_char, false);
    }

    let half = MAX_LINE_CHARS / 2;
    let span_end = match_char.saturating_add(match_len);
    let mut start = match_char.saturating_sub(half);
    if start + MAX_LINE_CHARS < span_end {
        start = span_end.saturating_sub(MAX_LINE_CHARS);
    }
    let start = start.min(total - MAX_LINE_CHARS);

    let mut text: String = line.chars().skip(start).take(MAX_LINE_CHARS).collect();
    let has_prefix = start > 0;
    let has_suffix = start + MAX_LINE_CHARS < total;
    if has_prefix {
        text.insert(0, '…');
    }
    if has_suffix {
        text.push('…');
    }

    let display_start = match_char - start + usize::from(has_prefix);
    (text, display_start, true)
}

#[cfg(test)]
mod tests {
    use super::{clip_line, run_search, Matcher};
    use crate::models::{SearchBufferOverride, SearchOptions};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::AtomicU64;
    use std::sync::atomic::Ordering;
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_dir() -> PathBuf {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let seq = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("markdown-ed-search-test-{millis}-{seq}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn options(root: &PathBuf, query: &str) -> SearchOptions {
        SearchOptions {
            request_id: "test-request".to_string(),
            root_path: root.to_string_lossy().to_string(),
            query: query.to_string(),
            case_sensitive: false,
            use_regex: false,
            whole_word: false,
            max_results: None,
            max_files: None,
            max_file_bytes: None,
            buffer_overrides: Vec::new(),
        }
    }

    fn search(root: &PathBuf, query: &str) -> crate::models::SearchResponse {
        let matcher = Matcher::build(query, false, false, false).unwrap();
        run_search(&options(root, query), &matcher, &AtomicBool::new(false)).unwrap()
    }

    #[test]
    fn hidden_history_directory_is_not_searched() {
        let dir = test_dir();
        fs::create_dir_all(dir.join(".md-writer-history")).unwrap();
        fs::write(
            dir.join(".md-writer-history").join("notes.20251212-120000.md"),
            "needle\n",
        )
        .unwrap();
        fs::write(dir.join("notes.md"), "needle\n").unwrap();

        let response = search(&dir, "needle");

        assert_eq!(response.total_files, 1);
        assert_eq!(response.files[0].path, dir.join("notes.md").to_string_lossy());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn literal_search_reports_char_columns_for_cjk() {        let dir = test_dir();
        fs::write(dir.join("a.md"), "第一行\n这里有搜索关键字在中间\n").unwrap();

        let response = search(&dir, "搜索关键字");

        assert_eq!(response.total_files, 1);
        assert_eq!(response.total_matches, 1);
        let hit = &response.files[0].matches[0];
        assert_eq!(hit.line, 2);
        // 「这里有」3 个字符 → 命中从第 4 列开始（中文按字符计数）
        assert_eq!(hit.column, 4);
        assert_eq!(hit.match_len, 5);
        assert_eq!(hit.line_text, "这里有搜索关键字在中间");
        assert!(!hit.truncated);
        assert!(!response.files[0].from_buffer);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn case_sensitivity_switches_match_results() {
        let dir = test_dir();
        fs::write(dir.join("notes.txt"), "Hello World\n").unwrap();

        assert_eq!(search(&dir, "hello").total_matches, 1);

        let matcher = Matcher::build("hello", true, false, false).unwrap();
        let response = run_search(
            &options(&dir, "hello"),
            &matcher,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(response.total_matches, 0);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn regex_mode_matches_pattern_and_rejects_invalid_expression() {
        let dir = test_dir();
        fs::write(dir.join("a.md"), "v1.2.3\nv10.20.30\n").unwrap();

        let matcher = Matcher::build(r"v\d+\.\d+", false, true, false).unwrap();
        let response = run_search(&options(&dir, "v"), &matcher, &AtomicBool::new(false)).unwrap();
        assert_eq!(response.total_matches, 2);

        let invalid = Matcher::build("(unclosed", false, true, false);
        assert!(invalid.is_err());
        let message = format!("{}", invalid.err().unwrap());
        assert!(message.contains("正则表达式无效"));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn whole_word_filters_ascii_substring_hits() {
        let dir = test_dir();
        fs::write(dir.join("a.txt"), "cat scatter cat\n").unwrap();

        // 整词关闭：3 处（cat / scat ter 里的 cat / 末尾 cat）
        assert_eq!(search(&dir, "cat").total_matches, 3);

        let matcher = Matcher::build("cat", false, false, true).unwrap();
        let response = run_search(&options(&dir, "cat"), &matcher, &AtomicBool::new(false)).unwrap();
        assert_eq!(response.total_matches, 2);
        assert_eq!(response.files[0].matches[0].column, 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn skips_binary_and_oversized_files() {
        let dir = test_dir();
        fs::write(dir.join("bin.dat"), [0u8, 1, 2, 3, b'n', b'e', b'e', b'd']).unwrap();
        fs::write(dir.join("big.md"), "needle\n".repeat(200)).unwrap();
        fs::write(dir.join("ok.md"), "needle\n").unwrap();

        let mut opts = options(&dir, "needle");
        opts.max_file_bytes = Some(200);
        let matcher = Matcher::build("needle", false, false, false).unwrap();
        let response = run_search(&opts, &matcher, &AtomicBool::new(false)).unwrap();

        assert_eq!(response.total_files, 1);
        assert_eq!(response.files[0].file_name, "ok.md");
        assert_eq!(response.skipped_large, 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn binary_probe_detects_nul_bytes() {
        let dir = test_dir();
        fs::write(dir.join("blob.md"), [b'a', 0u8, b'b']).unwrap();
        fs::write(dir.join("text.md"), "ab\n").unwrap();

        let response = search(&dir, "a");

        assert_eq!(response.skipped_binary, 1);
        assert_eq!(response.total_files, 1);
        assert_eq!(response.files[0].file_name, "text.md");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn buffer_override_wins_over_disk_content() {
        let dir = test_dir();
        let path = dir.join("draft.md");
        fs::write(&path, "磁盘上的旧内容\n").unwrap();

        let mut opts = options(&dir, "未保存");
        opts.buffer_overrides = vec![SearchBufferOverride {
            path: path.to_string_lossy().to_string(),
            content: "这里有未保存的改动\n".to_string(),
        }];

        let matcher = Matcher::build("未保存", false, false, false).unwrap();
        let response = run_search(&opts, &matcher, &AtomicBool::new(false)).unwrap();

        assert_eq!(response.total_files, 1);
        assert!(response.files[0].from_buffer);
        assert_eq!(response.files[0].matches[0].line_text, "这里有未保存的改动");

        // 磁盘内容搜得到、缓冲区内容搜不到时，说明覆盖确实生效
        let matcher_disk = Matcher::build("磁盘上的旧内容", false, false, false).unwrap();
        let response_disk =
            run_search(&opts, &matcher_disk, &AtomicBool::new(false)).unwrap();
        assert_eq!(response_disk.total_matches, 0);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn oversized_override_is_dropped_and_disclosed() {
        let dir = test_dir();
        let path = dir.join("a.md");
        fs::write(&path, "needle\n").unwrap();

        let mut opts = options(&dir, "needle");
        opts.max_file_bytes = Some(1024);
        opts.buffer_overrides = vec![SearchBufferOverride {
            path: path.to_string_lossy().to_string(),
            content: "x".repeat(4096),
        }];

        let matcher = Matcher::build("needle", false, false, false).unwrap();
        let response = run_search(&opts, &matcher, &AtomicBool::new(false)).unwrap();

        assert_eq!(response.overrides_dropped, 1);
        assert_eq!(response.total_files, 1);
        assert!(!response.files[0].from_buffer);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn result_cap_truncates_and_keeps_per_file_counts() {
        let dir = test_dir();
        fs::write(dir.join("a.md"), "hit\nhit\nhit\nhit\n").unwrap();
        fs::write(dir.join("b.md"), "hit\n").unwrap();

        let mut opts = options(&dir, "hit");
        opts.max_results = Some(2);
        let matcher = Matcher::build("hit", false, false, false).unwrap();
        let response = run_search(&opts, &matcher, &AtomicBool::new(false)).unwrap();

        assert!(response.truncated);
        // 返回的详情条数严格受上限约束
        assert_eq!(response.total_matches, 2);
        let total_detail: usize = response.files.iter().map(|file| file.matches.len()).sum();
        assert_eq!(total_detail, 2);
        // 单文件真实命中总数仍如实统计（a.md 的 4 处不会因预算被写成 1）
        let a_count = response
            .files
            .iter()
            .find(|file| file.file_name == "a.md")
            .map(|file| file.match_count);
        assert_eq!(a_count, Some(4));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn gbk_encoded_file_is_searchable() {
        let dir = test_dir();
        let (bytes, _, _) = encoding_rs::GB18030.encode("中文内容关键字\n");
        fs::write(dir.join("gbk.md"), bytes.as_ref()).unwrap();

        let response = search(&dir, "关键字");

        assert_eq!(response.total_files, 1);
        assert_eq!(response.files[0].matches[0].line, 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn long_line_is_clipped_around_the_hit() {
        let line = format!("{}needle{}", "前".repeat(400), "后".repeat(400));
        let (text, start, truncated) = clip_line(&line, 400, 6);

        assert!(truncated);
        assert!(text.starts_with('…'));
        assert!(text.ends_with('…'));
        assert!(text.chars().count() <= 514);
        // 命中仍然落在返回文本内，前端切片不会越界
        let hit: String = text.chars().skip(start).take(6).collect();
        assert_eq!(hit, "needle");
    }

    #[test]
    fn extension_filter_excludes_images_and_unknown_types() {
        let dir = test_dir();
        fs::write(dir.join("a.md"), "needle\n").unwrap();
        fs::write(dir.join("pic.png"), "needle\n").unwrap();
        fs::write(dir.join("unknown.xyz"), "needle\n").unwrap();
        fs::write(dir.join("code.rs"), "let needle = 1;\n").unwrap();

        let response = search(&dir, "needle");

        let mut names: Vec<&str> = response
            .files
            .iter()
            .map(|file| file.file_name.as_str())
            .collect();
        names.sort();
        assert_eq!(names, vec!["a.md", "code.rs"]);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cancellation_stops_scan_early() {
        let dir = test_dir();
        for index in 0..5 {
            fs::write(dir.join(format!("f{index}.md")), "needle\n").unwrap();
        }

        let cancel = AtomicBool::new(true);
        let matcher = Matcher::build("needle", false, false, false).unwrap();
        let response = run_search(&options(&dir, "needle"), &matcher, &cancel).unwrap();

        assert!(response.cancelled);
        assert_eq!(response.total_files, 0);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_root_reports_validation_error() {
        let missing = std::env::temp_dir().join("markdown-ed-search-missing-root");
        let matcher = Matcher::build("x", false, false, false).unwrap();
        let result = run_search(&options(&missing, "x"), &matcher, &AtomicBool::new(false));
        assert!(result.is_err());
    }
}
