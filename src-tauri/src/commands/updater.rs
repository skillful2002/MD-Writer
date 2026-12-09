//! 版本更新检查：查询 GitHub / Gitee 最新 Release，与当前版本做语义化比较。
//!
//! 设计要点：
//! - 双源**并行**查询，取版本号更大的一个：任一端发布滞后也能拿到真正最新的版本。
//! - 任一端失败不影响另一端；两端都失败才返回 `AppError::Network`，前端据此静默处理。
//! - 版本比较支持 `v` 前缀、`+build` 元数据与 `-beta.1` 预发布标识。

use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Runtime};

/// 更新检查请求超时（公网请求，给足 12 秒）。
const UPDATE_HTTP_TIMEOUT: Duration = Duration::from_secs(12);

/// GitHub 最新 Release。
const GITHUB_LATEST_URL: &str =
    "https://api.github.com/repos/skillful2002/MD-Writer/releases/latest";
/// Gitee 最新 Release。
const GITEE_LATEST_URL: &str = "https://gitee.com/api/v5/repos/liuzhengguo/MD-Writer/releases/latest";

/// 更新检查结果（返回给前端，camelCase 与 TS 侧 `UpdateCheckResult` 对齐）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// 服务端最新版本是否高于当前运行版本。
    pub has_update: bool,
    /// 当前运行版本（已去掉前导 `v`）。
    pub current_version: String,
    /// 服务端最新版本（已去掉前导 `v`）。
    pub latest_version: String,
    /// 发布说明（Markdown 原文，可能为空）。
    pub release_notes: Option<String>,
    /// 发布页地址（供「前往下载」）。
    pub release_url: Option<String>,
    /// 发布标题。
    pub release_name: Option<String>,
    /// 命中的更新源：`github` 或 `gitee`。
    pub source: String,
    /// 是否为预发布版本。
    pub is_prerelease: bool,
    /// 检查时间（Unix 毫秒）。
    pub checked_at: u64,
}

/// 两个更新源的原始响应（只取需要的字段，均允许缺失）。
#[derive(Debug, Clone, Deserialize)]
struct ReleasePayload {
    #[serde(default)]
    tag_name: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    prerelease: Option<bool>,
    #[serde(default)]
    draft: Option<bool>,
}

/// 可比较的语义化版本：数字段 + 可选预发布标识。
#[derive(Debug, Clone, PartialEq, Eq)]
struct ReleaseVersion {
    parts: Vec<u64>,
    pre: Option<String>,
}

impl ReleaseVersion {
    /// 解析版本串：允许 `v` 前缀、`+build` 元数据、`-beta.1` 预发布后缀、缺位段（如 `2.0`）。
    fn parse(input: &str) -> Option<Self> {
        let mut text = input.trim();
        if let Some(rest) = text.strip_prefix('v').or_else(|| text.strip_prefix('V')) {
            text = rest;
        }
        // 去掉 build metadata（`+` 之后的内容不参与优先级比较）。
        let core = text.split('+').next().unwrap_or(text);
        let (numeric, pre) = match core.split_once('-') {
            Some((numeric, pre)) => (numeric, Some(pre.to_string())),
            None => (core, None),
        };

        let mut parts = Vec::new();
        for segment in numeric.split('.') {
            if segment.is_empty() {
                continue;
            }
            parts.push(segment.trim().parse::<u64>().ok()?);
        }
        if parts.is_empty() {
            return None;
        }

        Some(Self { parts, pre })
    }

    fn cmp_semver(&self, other: &Self) -> Ordering {
        let len = self.parts.len().max(other.parts.len());
        for index in 0..len {
            let left = self.parts.get(index).copied().unwrap_or(0);
            let right = other.parts.get(index).copied().unwrap_or(0);
            match left.cmp(&right) {
                Ordering::Equal => {}
                ordering => return ordering,
            }
        }

        // 主版本相同：正式版 > 预发布版；同类预发布按标识比较。
        match (&self.pre, &other.pre) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(left), Some(right)) => compare_prerelease(left, right),
        }
    }
}

/// 预发布标识比较：数字段按数值，其余按字典序。
fn compare_prerelease(left: &str, right: &str) -> Ordering {
    let left_parts: Vec<&str> = left.split('.').collect();
    let right_parts: Vec<&str> = right.split('.').collect();
    let len = left_parts.len().max(right_parts.len());

    for index in 0..len {
        match (left_parts.get(index), right_parts.get(index)) {
            (Some(a), Some(b)) => {
                let ordering = match (a.parse::<u64>(), b.parse::<u64>()) {
                    (Ok(na), Ok(nb)) => na.cmp(&nb),
                    _ => a.cmp(b),
                };
                if ordering != Ordering::Equal {
                    return ordering;
                }
            }
            (Some(_), None) => return Ordering::Greater,
            (None, Some(_)) => return Ordering::Less,
            (None, None) => break,
        }
    }
    Ordering::Equal
}

/// 去掉前导 `v` 与首尾空白，得到对外展示的版本号。
fn normalize_version(input: &str) -> String {
    let trimmed = input.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .to_string()
}

/// 把 reqwest 错误展开成「顶层信息 + 底层原因链」，便于排查网络问题。
fn describe_reqwest_error(context: &str, error: reqwest::Error) -> String {
    use std::error::Error as _;

    let mut detail = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let text = cause.to_string();
        if !text.is_empty() && !detail.contains(&text) {
            detail.push_str(": ");
            detail.push_str(&text);
        }
        source = cause.source();
    }
    if error.is_timeout() {
        detail.push_str("（请求超时）");
    }
    format!("{context}: {detail}")
}

/// 查询单个更新源的最新 Release。`Err(String)` 用于在调用方聚合成一条错误文案。
async fn fetch_latest_release(
    client: &reqwest::Client,
    source: &'static str,
    url: &str,
) -> Result<Option<(ReleasePayload, &'static str)>, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| describe_reqwest_error(&format!("检查 {source} 最新版本失败"), error))?;

    if !response.status().is_success() {
        return Err(format!(
            "检查 {source} 最新版本失败：HTTP {}",
            response.status().as_u16()
        ));
    }

    let payload = response
        .json::<ReleasePayload>()
        .await
        .map_err(|error| describe_reqwest_error(&format!("解析 {source} 发布信息失败"), error))?;

    // 草稿不对外可见，视为无效。
    if payload.draft.unwrap_or(false) {
        return Ok(None);
    }

    Ok(Some((payload, source)))
}

/// Tauri 命令：检查是否有新版本。
#[tauri::command]
pub async fn check_update<R: Runtime>(app: AppHandle<R>) -> Result<UpdateCheckResult, AppError> {
    let current_raw = app.package_info().version.to_string();
    let current = ReleaseVersion::parse(&current_raw)
        .ok_or_else(|| AppError::Validation(format!("无法解析当前版本号: {current_raw}")))?;

    let client = reqwest::Client::builder()
        .user_agent("MD-Writer-Updater/1.0 (+https://github.com/skillful2002/MD-Writer)")
        .timeout(UPDATE_HTTP_TIMEOUT)
        .build()
        .map_err(|error| AppError::Network(format!("创建更新检查客户端失败: {error}")))?;

    let (github_result, gitee_result) = tokio::join!(
        fetch_latest_release(&client, "github", GITHUB_LATEST_URL),
        fetch_latest_release(&client, "gitee", GITEE_LATEST_URL),
    );

    // 取版本号更大的一个；同版本时保留先命中的（GitHub）。
    let mut best: Option<(ReleaseVersion, ReleasePayload, String, String)> = None;
    let mut errors: Vec<String> = Vec::new();

    for result in [github_result, gitee_result] {
        match result {
            Ok(Some((payload, source))) => {
                let Some(tag) = payload.tag_name.clone() else {
                    continue;
                };
                let Some(version) = ReleaseVersion::parse(&tag) else {
                    continue;
                };
                let should_replace = match &best {
                    None => true,
                    Some((best_version, _, _, _)) => {
                        version.cmp_semver(best_version) == Ordering::Greater
                    }
                };
                if should_replace {
                    best = Some((version, payload, source.to_string(), tag));
                }
            }
            Ok(None) => {}
            Err(error) => errors.push(error),
        }
    }

    let Some((latest, payload, source, latest_tag)) = best else {
        let detail = if errors.is_empty() {
            "更新源未返回可用版本".to_string()
        } else {
            errors.join("；")
        };
        return Err(AppError::Network(format!("检查更新失败：{detail}")));
    };

    let has_update = latest.cmp_semver(&current) == Ordering::Greater;
    let checked_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default();

    Ok(UpdateCheckResult {
        has_update,
        current_version: normalize_version(&current_raw),
        latest_version: normalize_version(&latest_tag),
        release_notes: payload.body.filter(|body| !body.trim().is_empty()),
        release_url: payload
            .html_url
            .filter(|url| !url.trim().is_empty()),
        release_name: payload.name.filter(|name| !name.trim().is_empty()),
        source,
        is_prerelease: payload.prerelease.unwrap_or(false),
        checked_at,
    })
}

#[cfg(test)]
mod tests {
    use super::{normalize_version, ReleaseVersion};
    use std::cmp::Ordering;

    #[test]
    fn parses_versions_with_prefix_and_metadata() {
        let version = ReleaseVersion::parse("v2.0.0").unwrap();
        assert_eq!(version.parts, vec![2, 0, 0]);
        assert!(version.pre.is_none());
    }

    #[test]
    fn compares_numeric_segments() {
        let newer = ReleaseVersion::parse("1.2.10").unwrap();
        let older = ReleaseVersion::parse("1.2.9").unwrap();
        assert_eq!(newer.cmp_semver(&older), Ordering::Greater);
    }

    #[test]
    fn release_outranks_prerelease() {
        let stable = ReleaseVersion::parse("1.0.0").unwrap();
        let beta = ReleaseVersion::parse("1.0.0-beta.1").unwrap();
        assert_eq!(stable.cmp_semver(&beta), Ordering::Greater);
    }

    #[test]
    fn ignores_build_metadata() {
        let with_meta = ReleaseVersion::parse("1.2.3+build.5").unwrap();
        let plain = ReleaseVersion::parse("1.2.3").unwrap();
        assert_eq!(with_meta.cmp_semver(&plain), Ordering::Equal);
    }

    #[test]
    fn compares_different_segment_lengths() {
        let short = ReleaseVersion::parse("2.0").unwrap();
        let full = ReleaseVersion::parse("2.0.0").unwrap();
        assert_eq!(short.cmp_semver(&full), Ordering::Equal);
    }

    #[test]
    fn normalizes_leading_v_and_whitespace() {
        assert_eq!(normalize_version("v2.0.0"), "2.0.0");
        assert_eq!(normalize_version(" 2.0.0 "), "2.0.0");
    }
}
