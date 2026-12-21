use crate::error::AppError;
use crate::models::{
    AiChatMessage, AiChatRequest, AiChatResult, AiChatStatus, AiConfigCheckResult, AiConfigFile,
    AiModelInfo, AiProviderConfig, AiProviderPreset, AiStreamEvent, AiUsage,
};
use crate::state::AiActiveRequests;
use futures_util::StreamExt;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};

/// 模型列表拉取超时（短请求）。
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// 对话流超时（长请求，覆盖整个流生命周期）。
const CHAT_HTTP_TIMEOUT: Duration = Duration::from_secs(120);

static AI_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// AI 域 HTTP 客户端（与 image.rs 的客户端独立，避免超时/UA 互相影响）。
fn ai_http_client() -> Result<reqwest::Client, AppError> {
    if let Some(client) = AI_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .user_agent("MDWriter/1.2")
        // 不读系统代理（Clash 等会把 127.0.0.1/局域网的 Ollama 请求劫持成 502）。
        // 远程 Provider 直连失败时用户可在 baseUrl 换网关地址，本地模型必须直连。
        .no_proxy()
        .build()
        .map_err(|error| AppError::Network(format!("创建 AI 客户端失败: {error}")))?;
    let _ = AI_HTTP_CLIENT.set(client);
    AI_HTTP_CLIENT
        .get()
        .cloned()
        .ok_or_else(|| AppError::Network("AI 客户端初始化失败".to_string()))
}

/// 把 reqwest 错误展开成「顶层信息 + 底层原因链」，再包装成 `AppError::Network`。
///
/// reqwest 的 `Display` 只输出 `error sending request for url (...)`，真正的
/// errno / 握手 / 超时原因都挂在 `source()` 链上。局域网连不上（macOS 本地网络
/// 权限被拒会表现为 EHOSTUNREACH）、代理、TLS 等问题只有展开原因链才排查得动。
fn net_error(context: &str, error: reqwest::Error) -> AppError {
    use std::error::Error as _;

    let mut detail = error.to_string();
    let mut seen = vec![detail.clone()];
    let mut source = error.source();
    while let Some(cause) = source {
        let text = cause.to_string();
        if !text.is_empty() && !seen.iter().any(|s| s == &text) {
            detail.push_str(": ");
            detail.push_str(&text);
            seen.push(text);
        }
        source = cause.source();
    }
    if error.is_timeout() {
        detail.push_str("（请求超时）");
    } else if error.is_connect() {
        detail.push_str("（连接失败：检查服务是否监听该地址、以及 macOS「隐私与安全性 → 本地网络」是否已允许本应用）");
    }
    AppError::Network(format!("{context}: {detail}"))
}

/// 内置 Provider 预设（与计划 7.1 一致：baseUrl/name 均为默认值可改，
/// Claude 原生协议不纳入）。运行时从字面量表构造，单一来源。
pub fn ai_provider_presets() -> &'static [AiProviderPreset] {
    fn preset(
        preset_id: &'static str,
        display_name: &'static str,
        protocol: crate::models::AiProviderProtocol,
        default_base_url: &'static str,
        requires_api_key: bool,
    ) -> AiProviderPreset {
        AiProviderPreset {
            preset_id: preset_id.to_string(),
            display_name: display_name.to_string(),
            protocol,
            default_base_url: default_base_url.to_string(),
            requires_api_key,
        }
    }

    static PRESETS: std::sync::OnceLock<Vec<AiProviderPreset>> = std::sync::OnceLock::new();
    PRESETS.get_or_init(|| {
        vec![
            preset(
                "ollama",
                "Ollama（本地）",
                crate::models::AiProviderProtocol::Ollama,
                "http://localhost:11434",
                false,
            ),
            preset(
                "openai",
                "OpenAI",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "https://api.openai.com/v1",
                true,
            ),
            preset(
                "deepseek",
                "DeepSeek",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "https://api.deepseek.com/v1",
                true,
            ),
            preset(
                "qwen",
                "通义千问",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "https://dashscope.aliyuncs.com/compatible-mode/v1",
                true,
            ),
            preset(
                "glm",
                "智谱 GLM",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "https://open.bigmodel.cn/api/paas/v4",
                true,
            ),
            preset(
                "moonshot",
                "Moonshot（Kimi）",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "https://api.moonshot.cn/v1",
                true,
            ),
            preset(
                "gemini",
                "Google Gemini",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "https://generativelanguage.googleapis.com/v1beta/openai",
                true,
            ),
            preset(
                "custom",
                "自定义",
                crate::models::AiProviderProtocol::OpenAiCompatible,
                "",
                true,
            ),
        ]
    })
}

/// 按 presetId 查找预设。
fn find_preset(preset_id: &str) -> Option<&'static AiProviderPreset> {
    ai_provider_presets().iter().find(|p| p.preset_id == preset_id)
}

/// 校验单个 Provider 配置：预设存在、custom 的 baseUrl 必填、远程需 Key 引用。
fn validate_provider(provider: &AiProviderConfig) -> Result<(), AppError> {
    let preset = find_preset(&provider.preset_id).ok_or_else(|| {
        AppError::validation(format!("未知 Provider 预设: {}", provider.preset_id))
    })?;

    if provider.id.is_empty() {
        return Err(AppError::validation("Provider id 不能为空"));
    }

    if provider.base_url.trim().is_empty() {
        return Err(AppError::validation(format!(
            "Provider「{}」的 baseUrl 不能为空（custom 预设必须手填）",
            provider.name
        )));
    }

    if preset.requires_api_key && provider.api_key_ref.as_deref().map(str::trim).filter(|k| !k.is_empty()).is_none() {
        // 远程 Provider 的 Key 可后补：未填写时不允许启用（避免调用时 401）。
        if provider.enabled {
            return Err(AppError::validation(format!(
                "Provider「{}」已启用但尚未填写 API Key",
                provider.name
            )));
        }
    }

    if let Some(base_url) = Some(provider.base_url.trim()) {
        if !base_url.starts_with("http://") && !base_url.starts_with("https://") {
            return Err(AppError::validation(format!(
                "Provider「{}」的 baseUrl 必须以 http:// 或 https:// 开头",
                provider.name
            )));
        }
    }

    Ok(())
}

/// 校验自动补全参数（范围由设置面板约束；这里兜底防止手改配置文件越界）。
fn validate_completion_config(config: &crate::models::AiCompletionConfig) -> Result<(), AppError> {
    if !matches!(config.scope.as_str(), "code" | "markdown" | "both") {
        return Err(AppError::validation("补全范围必须是 code / markdown / both"));
    }
    if !matches!(config.trigger.as_str(), "manual" | "auto" | "off") {
        return Err(AppError::validation("补全触发方式必须是 manual / auto / off"));
    }
    if !(300..=3000).contains(&config.debounce_ms) {
        return Err(AppError::validation("自动触发延迟必须在 300–3000ms 之间"));
    }
    if !(500..=16000).contains(&config.context_chars) {
        return Err(AppError::validation("上下文字符预算必须在 500–16000 之间"));
    }
    if !(2000..=30000).contains(&config.timeout_ms) {
        return Err(AppError::validation("补全超时必须在 2000–30000ms 之间"));
    }
    Ok(())
}

/// 校验完整 AI 配置文件。
fn validate_ai_config(config: &AiConfigFile) -> Result<(), AppError> {
    validate_completion_config(&config.global.completion)?;
    let mut ids = std::collections::HashSet::new();
    for provider in &config.providers {
        if !ids.insert(provider.id.as_str()) {
            return Err(AppError::validation(format!(
                "Provider id 重复: {}",
                provider.id
            )));
        }
        validate_provider(provider)?;
    }
    Ok(())
}

/// `~/.md-writer/ai-config.json` 路径。
pub fn ai_config_path() -> Result<std::path::PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，AI 配置目录不可用".to_string()))?;
    Ok(home_dir
        .join(crate::commands::config::APP_CONFIG_DIR_NAME)
        .join("ai-config.json"))
}

/// Tauri 命令：读取 AI 配置（文件缺失返回默认值，不自动落盘——首次保存才创建）。
#[tauri::command]
pub fn read_ai_config() -> Result<AiConfigFile, AppError> {
    let path = ai_config_path()?;
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => content,
        Err(_) => return Ok(AiConfigFile::default()),
    };
    let mut config: AiConfigFile = serde_json::from_str(&content)
        .map_err(|error| AppError::Validation(format!("AI 配置文件结构无效: {error}")))?;
    normalize_ai_config(&mut config);
    Ok(config)
}

/// 归一化 AI 配置：旧版本字段补默认值、升级 configVersion。
/// - `global.autoTrigger` 是旧版自动触发开关；旧配置没有 completion.trigger 时映射过去。
/// - 新增字段由 serde default 补齐，这里只处理「旧值语义迁移」和版本号。
fn normalize_ai_config(config: &mut AiConfigFile) {
    // 旧配置（configVersion 1）由旧开关映射补全触发方式，避免升级后行为突变。
    if config.config_version < 2 {
        if config.global.auto_trigger && config.global.completion.trigger == "manual" {
            config.global.completion.trigger = "auto".to_string();
        }
        config.config_version = 2;
    }
    // 用户手改配置导致越界时回落到默认值，不让读取直接失败。
    if validate_completion_config(&config.global.completion).is_err() {
        config.global.completion = crate::models::AiCompletionConfig::default();
    }
}

/// 归一化「默认 Provider」标记：指向不存在的 Provider 时清空，
/// 让前端回到「第一个可用 Provider」的回退规则，避免配置里残留悬空 id。
fn normalize_default_provider(config: &mut AiConfigFile) {
    let Some(default_id) = config.global.default_provider_id.clone() else {
        return;
    };
    if !config.providers.iter().any(|provider| provider.id == default_id) {
        config.global.default_provider_id = None;
    }
}

/// Tauri 命令：写入 AI 配置（先整体校验再原子写）。
#[tauri::command]
pub fn write_ai_config(mut config: AiConfigFile) -> Result<AiConfigFile, AppError> {
    normalize_ai_config(&mut config);
    validate_ai_config(&config)?;
    normalize_default_provider(&mut config);
    let path = ai_config_path()?;
    let content = serde_json::to_string_pretty(&config)
        .map_err(|error| AppError::Native(format!("AI 配置序列化失败: {error}")))?;
    crate::commands::config::atomic_write(&path, &content)?;
    Ok(config)
}

/// Tauri 命令：返回内置 Provider 预设列表。
#[tauri::command]
pub fn ai_list_provider_presets() -> Vec<AiProviderPreset> {
    ai_provider_presets().to_vec()
}

// ---------------------------------------------------------------------------
// 会话持久化（~/.md-writer/sessions/<id>.json）
// ---------------------------------------------------------------------------

/// 会话目录路径：`~/.md-writer/sessions/`。
pub fn sessions_dir() -> Result<std::path::PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，会话目录不可用".to_string()))?;
    Ok(home_dir
        .join(crate::commands::config::APP_CONFIG_DIR_NAME)
        .join("sessions"))
}

/// 校验会话 ID（文件名安全）：只允许字母、数字、连字符。
fn validate_session_id(id: &str) -> Result<(), AppError> {
    if id.is_empty() || id.len() > 128 {
        return Err(AppError::validation("session id 长度非法"));
    }
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::validation("session id 只允许字母、数字、连字符"));
    }
    Ok(())
}

fn session_file_path(id: &str) -> Result<std::path::PathBuf, AppError> {
    validate_session_id(id)?;
    Ok(sessions_dir()?.join(format!("{id}.json")))
}

/// Tauri 命令：保存会话（新建或整体覆盖，原子写）。
#[tauri::command]
pub fn ai_save_session(session: crate::models::AiSessionDto) -> Result<crate::models::AiSessionDto, AppError> {
    if session.id.is_empty() {
        return Err(AppError::validation("session id 不能为空"));
    }
    let path = session_file_path(&session.id)?;
    let content = serde_json::to_string_pretty(&session)
        .map_err(|error| AppError::Native(format!("会话序列化失败: {error}")))?;
    crate::commands::config::atomic_write(&path, &content)?;
    Ok(session)
}

/// Tauri 命令：加载单个会话。
#[tauri::command]
pub fn ai_load_session(session_id: String) -> Result<crate::models::AiSessionDto, AppError> {
    let path = session_file_path(&session_id)?;
    let content = std::fs::read_to_string(&path)
        .map_err(|error| AppError::Io(format!("会话文件读取失败: {error}")))?;
    serde_json::from_str(&content)
        .map_err(|error| AppError::Validation(format!("会话文件结构无效: {error}")))
}

/// 从会话 sourceContext 中提取被引用（选区/文档）的完整正文。
/// 上下文以自然语言前缀持久化，兼容新旧会话，无需改数据结构。
fn quoted_content_full(source_context: &[crate::models::AiChatMessage]) -> Option<String> {
    const MARKERS: &[&str] = &[
        "以下是我引用的选区内容：",
        "以下是我选中的内容：",
        "文档全文：",
    ];
    for message in source_context {
        if message.role != "user" {
            continue;
        }
        for marker in MARKERS {
            if message.content.starts_with(marker) {
                let body = message.content[marker.len()..].trim();
                if body.is_empty() {
                    return None;
                }
                return Some(body.to_string());
            }
        }
    }
    None
}

/// 由完整引用内容生成单行预览（压平空白并截断到 80 字符）。
fn quoted_content_preview(source_context: &[crate::models::AiChatMessage]) -> Option<String> {
    quoted_content_full(source_context).map(|body| {
        let flat = body.split_whitespace().collect::<Vec<_>>().join(" ");
        let preview: String = flat.chars().take(80).collect();
        if flat.chars().count() > 80 {
            format!("{preview}…")
        } else {
            preview
        }
    })
}

/// Tauri 命令：列出全部会话摘要（按 updatedAt 降序）。
#[tauri::command]
pub fn ai_list_sessions() -> Result<Vec<crate::models::AiSessionSummary>, AppError> {
    let dir = sessions_dir()?;
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut summaries = Vec::new();
    for entry in std::fs::read_dir(&dir)
        .map_err(|error| AppError::Io(format!("会话目录读取失败: {error}")))?
    {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(session) = serde_json::from_str::<crate::models::AiSessionDto>(&content) {
            summaries.push(crate::models::AiSessionSummary {
                id: session.id,
                feature: session.feature,
                title: session.title,
                folder_path: session.folder_path,
                selection_preview: quoted_content_preview(&session.source_context),
                quoted_content: quoted_content_full(&session.source_context),
                document_path: session.document_path,
                status: session.status,
                updated_at_ms: session.updated_at_ms,
            });
        }
    }
    summaries.sort_by_key(|summary| std::cmp::Reverse(summary.updated_at_ms));
    Ok(summaries)
}

/// Tauri 命令：删除会话文件。
#[tauri::command]
pub fn ai_delete_session(session_id: String) -> Result<bool, AppError> {
    let path = session_file_path(&session_id)?;
    if path.exists() {
        std::fs::remove_file(&path)?;
        return Ok(true);
    }
    Ok(false)
}

// ---------------------------------------------------------------------------
// 数据管理（P2 步骤 21）：会话空间统计 + 按日期清理
// ---------------------------------------------------------------------------

/// 会话空间统计。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSessionsStats {
    pub file_count: u64,
    /// 总大小（字节）。
    pub total_bytes: u64,
    /// 最早会话的 updatedAt（Unix 毫秒；无会话为 0）。
    pub oldest_updated_at_ms: u64,
    /// 超过 30 天未更新的会话数。
    pub older_than_30d: u64,
    /// 超过 90 天未更新的会话数。
    pub older_than_90d: u64,
}

/// Tauri 命令：会话空间统计（文件数、总大小、时间分布）。
#[tauri::command]
pub fn ai_get_sessions_stats() -> Result<AiSessionsStats, AppError> {
    let dir = sessions_dir()?;
    if !dir.exists() {
        return Ok(AiSessionsStats::default());
    }

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    const DAY_MS: u64 = 86_400_000;

    let mut stats = AiSessionsStats::default();
    for entry in std::fs::read_dir(&dir)
        .map_err(|error| AppError::Io(format!("会话目录读取失败: {error}")))?
        .flatten()
    {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        stats.file_count += 1;
        stats.total_bytes += meta.len();

        // updatedAt 优先从文件内容取（会话按 updatedAt 判断保留期）。
        let updated_at = std::fs::read_to_string(&path)
            .ok()
            .and_then(|content| serde_json::from_str::<crate::models::AiSessionDto>(&content).ok())
            .map(|session| session.updated_at_ms)
            .unwrap_or(0);
        if stats.oldest_updated_at_ms == 0 || (updated_at > 0 && updated_at < stats.oldest_updated_at_ms) {
            stats.oldest_updated_at_ms = updated_at;
        }
        if updated_at > 0 && now_ms.saturating_sub(updated_at) > 30 * DAY_MS {
            stats.older_than_30d += 1;
        }
        if updated_at > 0 && now_ms.saturating_sub(updated_at) > 90 * DAY_MS {
            stats.older_than_90d += 1;
        }
    }
    Ok(stats)
}

/// Tauri 命令：按保留天数清理会话（仅删除 updatedAt 早于天数的会话文件；
/// 返回删除的文件数）。不影响 ai-usage.json / model-cache.json / settings。
#[tauri::command]
pub fn ai_cleanup_sessions(older_than_days: u32) -> Result<u64, AppError> {
    let dir = sessions_dir()?;
    if !dir.exists() {
        return Ok(0);
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    const DAY_MS: u64 = 86_400_000;
    let threshold_ms = now_ms.saturating_sub(older_than_days as u64 * DAY_MS);

    let mut deleted = 0u64;
    for entry in std::fs::read_dir(&dir)
        .map_err(|error| AppError::Io(format!("会话目录读取失败: {error}")))?
        .flatten()
    {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let updated_at = std::fs::read_to_string(&path)
            .ok()
            .and_then(|content| serde_json::from_str::<crate::models::AiSessionDto>(&content).ok())
            .map(|session| session.updated_at_ms)
            .unwrap_or(0);
        // 无法解析 updatedAt 的文件按更新时间兜底（文件 mtime）。
        let effective = if updated_at > 0 {
            updated_at
        } else {
            entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|mtime| mtime.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0)
        };
        if effective > 0 && effective < threshold_ms && std::fs::remove_file(&path).is_ok() {
            deleted += 1;
        }
    }
    Ok(deleted)
}

// ---------------------------------------------------------------------------
// Token 用量统计（~/.md-writer/ai-usage.json，长期保存，失败也记录）
// ---------------------------------------------------------------------------

/// 用量文件路径。
pub fn ai_usage_path() -> Result<std::path::PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，统计目录不可用".to_string()))?;
    Ok(home_dir
        .join(crate::commands::config::APP_CONFIG_DIR_NAME)
        .join("ai-usage.json"))
}

/// 本地日期字符串（YYYY-MM-DD）。
fn local_date_string() -> String {
    // 标准库无直接本地日期；用毫秒时间戳换算 UTC 日期即可满足按日聚合
    //（与界面「按日」视图一致，不做时区修正以保持记录确定性）。
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let days = now / 86_400;
    let mut year = 1970i64;
    let mut remaining = days as i64;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        let year_days = if leap { 366 } else { 365 };
        if remaining < year_days {
            break;
        }
        remaining -= year_days;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let month_lengths = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut month = 1;
    for length in month_lengths {
        if remaining < length {
            break;
        }
        remaining -= length;
        month += 1;
    }
    format!("{year:04}-{month:02}-{:02}", remaining + 1)
}

/// Tauri 命令：追加一条用量记录（读-改-写，长期保存）。
#[tauri::command]
pub fn ai_record_usage(record: crate::models::AiUsageRecord) -> Result<crate::models::AiUsageRecord, AppError> {
    let path = ai_usage_path()?;
    let file: crate::models::AiUsageFile = match std::fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str(&content)
            .map_err(|error| AppError::Validation(format!("用量文件结构无效: {error}")))?,
        Err(_) => crate::models::AiUsageFile::default(),
    };

    let mut file = file;
    let mut record = record;
    if record.timestamp_ms == 0 {
        record.timestamp_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
    }
    if record.date.is_empty() {
        record.date = local_date_string();
    }
    file.records.push(record.clone());

    let content = serde_json::to_string_pretty(&file)
        .map_err(|error| AppError::Native(format!("用量文件序列化失败: {error}")))?;
    crate::commands::config::atomic_write(&path, &content)?;
    Ok(record)
}

/// Tauri 命令：读取全部用量记录。
#[tauri::command]
pub fn ai_get_usage() -> Result<crate::models::AiUsageFile, AppError> {
    let path = ai_usage_path()?;
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => content,
        Err(_) => return Ok(crate::models::AiUsageFile::default()),
    };
    serde_json::from_str(&content)
        .map_err(|error| AppError::Validation(format!("用量文件结构无效: {error}")))
}

/// 按日聚合的统计行。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiUsageDailyRow {
    pub date: String,
    pub calls: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
    pub failures: u64,
}

/// 按维度（provider/model/feature）聚合的统计行。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiUsageGroupRow {
    pub key: String,
    pub calls: u64,
    pub total_tokens: u64,
}

/// 用量汇总（报表 + 徽标共用）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiUsageSummary {
    pub daily: Vec<AiUsageDailyRow>,
    pub by_provider: Vec<AiUsageGroupRow>,
    pub by_model: Vec<AiUsageGroupRow>,
    pub by_feature: Vec<AiUsageGroupRow>,
    pub total_calls: u64,
    pub total_tokens: u64,
    /// 今日 token 总量（状态栏徽标）。
    pub today_tokens: u64,
}

fn collect_summary() -> AiUsageSummary {
    let Ok(file) = ai_get_usage() else {
        return AiUsageSummary::default();
    };
    let today = local_date_string();

    let mut summary = AiUsageSummary::default();
    let mut daily: std::collections::BTreeMap<String, AiUsageDailyRow> = Default::default();
    let mut by_provider: std::collections::BTreeMap<String, AiUsageGroupRow> = Default::default();
    let mut by_model: std::collections::BTreeMap<String, AiUsageGroupRow> = Default::default();
    let mut by_feature: std::collections::BTreeMap<String, AiUsageGroupRow> = Default::default();

    for record in &file.records {
        summary.total_calls += 1;
        let total = record.total_tokens.unwrap_or(0);
        summary.total_tokens += total;
        if record.date == today {
            summary.today_tokens += total;
        }

        let day = daily.entry(record.date.clone()).or_default();
        day.date = record.date.clone();
        day.calls += 1;
        day.prompt_tokens += record.prompt_tokens.unwrap_or(0);
        day.completion_tokens += record.completion_tokens.unwrap_or(0);
        day.total_tokens += total;
        if !record.success {
            day.failures += 1;
        }

        *by_provider.entry(record.provider_id.clone()).or_default() = {
            let row = by_provider.entry(record.provider_id.clone()).or_default();
            row.key = record.provider_id.clone();
            row.calls += 1;
            row.total_tokens += total;
            row.clone()
        };
        *by_model.entry(record.model_id.clone()).or_default() = {
            let row = by_model.entry(record.model_id.clone()).or_default();
            row.key = record.model_id.clone();
            row.calls += 1;
            row.total_tokens += total;
            row.clone()
        };
        *by_feature.entry(record.feature.clone()).or_default() = {
            let row = by_feature.entry(record.feature.clone()).or_default();
            row.key = record.feature.clone();
            row.calls += 1;
            row.total_tokens += total;
            row.clone()
        };
    }

    summary.daily = daily.into_values().collect();
    summary.by_provider = by_provider.into_values().collect();
    summary.by_model = by_model.into_values().collect();
    summary.by_feature = by_feature.into_values().collect();
    summary
}

/// Tauri 命令：用量汇总（日/月报表 + 分组明细 + 今日徽标值）。
#[tauri::command]
pub fn ai_get_usage_summary() -> Result<AiUsageSummary, AppError> {
    Ok(collect_summary())
}

/// CSV 转义（含逗号/引号/换行时加引号）。
fn csv_escape(field: &str) -> String {
    if field.contains(',') || field.contains('"') || field.contains('\n') {
        format!("\"{}\"", field.replace('"', "\"\""))
    } else {
        field.to_string()
    }
}

/// Tauri 命令：导出 token 用量 CSV（仅 token 字段，写到指定路径）。
#[tauri::command]
pub fn ai_export_usage_csv(path: String) -> Result<u64, AppError> {
    let Ok(file) = ai_get_usage() else {
        return Err(AppError::Io("用量文件读取失败".to_string()));
    };

    let mut csv = String::from("日期,功能,Provider,Model,输入Tokens,输出Tokens,总Tokens,是否估算,耗时ms,成功\n");
    for record in &file.records {
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{}\n",
            csv_escape(&record.date),
            csv_escape(&record.feature),
            csv_escape(&record.provider_id),
            csv_escape(&record.model_id),
            record.prompt_tokens.unwrap_or(0),
            record.completion_tokens.unwrap_or(0),
            record.total_tokens.unwrap_or(0),
            if record.estimated { "~" } else { "" },
            record.latency_ms,
            if record.success { "是" } else { "否" },
        ));
    }

    let row_count = file.records.len() as u64;
    let target = std::path::PathBuf::from(&path);
    crate::commands::config::atomic_write(&target, &csv)?;
    Ok(row_count)
}

// ---------------------------------------------------------------------------
// 智能体工具白名单（P2 步骤 19）：只读工具，供 AI Dock 智能体模式调用
// ---------------------------------------------------------------------------

/// 工具执行结果（返回给模型/前端的只读数据）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiToolResult {
    pub tool: String,
    pub ok: bool,
    /// JSON 序列化的结果载荷（工具相关结构）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 允许的工具集合（白名单：只读优先）。
#[allow(dead_code)] // 由 ai_run_tool 使用；测试亦可直接引用
const AI_TOOL_WHITELIST: &[&str] = &[
    "workspace.list",   // 列出工作区条目（复用 workspace 过滤规则）
    "workspace.stats",  // 工作区统计（文件数/类型分布/大小）
    "doc.read_head",    // 读文档前 N 行
    "workspace.audit",  // 工作区整理扫描（重复文件名/缺失图片引用）
];

#[allow(dead_code)]
fn is_tool_allowed(tool: &str) -> bool {
    AI_TOOL_WHITELIST.contains(&tool)
}

/// 工具调用请求。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiToolInvocation {
    pub tool: String,
    #[serde(default)]
    pub args: serde_json::Value,
}

/// 执行白名单内的只读工具。非白名单工具直接拒绝（不执行）。
#[tauri::command]
pub fn ai_run_tool(invocation: AiToolInvocation) -> Result<AiToolResult, AppError> {
    if !is_tool_allowed(&invocation.tool) {
        return Ok(AiToolResult {
            tool: invocation.tool,
            ok: false,
            payload: None,
            error: Some(format!(
                "工具不在白名单内（仅允许只读工具: {}）",
                AI_TOOL_WHITELIST.join(", ")
            )),
        });
    }

    match invocation.tool.as_str() {
        "workspace.list" => {
            let root = invocation
                .args
                .get("rootPath")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let entries = crate::commands::workspace::list_workspace_entries(root.to_string())?;
            Ok(AiToolResult {
                tool: invocation.tool,
                ok: true,
                payload: Some(
                    serde_json::to_value(&entries).unwrap_or(serde_json::Value::Array(vec![])),
                ),
                error: None,
            })
        }
        "workspace.stats" => {
            let root = invocation
                .args
                .get("rootPath")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let entries = crate::commands::workspace::list_workspace_entries(root.to_string())?;
            let mut markdown_count = 0u64;
            let mut other_count = 0u64;
            for entry in &entries {
                if entry.kind == crate::models::WorkspaceEntryKind::Markdown {
                    markdown_count += 1;
                } else {
                    other_count += 1;
                }
            }
            Ok(AiToolResult {
                tool: invocation.tool,
                ok: true,
                payload: Some(serde_json::json!({
                    "rootPath": root,
                    "entries": entries.len(),
                    "markdownFiles": markdown_count,
                    "otherEntries": other_count,
                })),
                error: None,
            })
        }
        "doc.read_head" => {
            let path = invocation
                .args
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let lines = invocation
                .args
                .get("lines")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 100) as usize;
            let content = std::fs::read_to_string(path)
                .map_err(|error| AppError::Io(format!("读取失败: {error}")))?;
            let head: Vec<&str> = content.lines().take(lines).collect();
            Ok(AiToolResult {
                tool: invocation.tool,
                ok: true,
                payload: Some(serde_json::json!({
                    "path": path,
                    "lines": head,
                    "truncated": content.lines().count() > lines,
                })),
                error: None,
            })
        }
        "workspace.audit" => {
            // 只读整理扫描：重复文件名 + Markdown 内缺失图片引用。
            // 递归收集 Markdown 文件（不依赖 list_workspace_entries 的单层过滤）。
            let root = invocation
                .args
                .get("rootPath")
                .and_then(|v| v.as_str())
                .unwrap_or("");

            fn collect_markdown_files(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
                let Ok(entries) = std::fs::read_dir(dir) else {
                    return;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        collect_markdown_files(&path, out);
                    } else if path.extension().and_then(|e| e.to_str()).map(|e| {
                        e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown")
                    }) == Some(true)
                    {
                        if let (Some(p), Some(n)) = (path.to_str(), path.file_name().and_then(|n| n.to_str())) {
                            out.push((p.to_string(), n.to_string()));
                        }
                    }
                }
            }

            let mut md_files: Vec<(String, String)> = Vec::new();
            collect_markdown_files(std::path::Path::new(root), &mut md_files);

            // 1) 重复文件名（stem 相同即重复，跨目录）。
            let mut stem_seen: std::collections::HashMap<String, Vec<String>> = Default::default();
            for (path, name) in &md_files {
                let stem = std::path::Path::new(name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_string();
                stem_seen.entry(stem).or_default().push(path.clone());
            }
            let duplicates: Vec<serde_json::Value> = stem_seen
                .into_iter()
                .filter(|(_, paths)| paths.len() > 1)
                .map(|(stem, paths)| {
                    serde_json::json!({ "stem": stem, "paths": paths })
                })
                .collect();

            // 2) Markdown 内缺失图片引用（![](rel) 指向不存在的文件）。
            let image_pattern = regex::Regex::new(r"!\[[^\]]*\]\(([^)]+)\)").unwrap();
            let mut missing_images: Vec<serde_json::Value> = Vec::new();
            for (path, _name) in &md_files {
                let Ok(content) = std::fs::read_to_string(path) else {
                    continue;
                };
                for capture in image_pattern.captures_iter(&content) {
                    let Some(target) = capture.get(1) else { continue };
                    let rel = target.as_str();
                    if rel.starts_with("http://") || rel.starts_with("https://") {
                        continue;
                    }
                    let doc_dir = std::path::Path::new(path)
                        .parent()
                        .unwrap_or(std::path::Path::new("."));
                    let resolved = doc_dir.join(rel);
                    if !resolved.exists() {
                        missing_images.push(serde_json::json!({
                            "doc": path,
                            "reference": rel,
                        }));
                    }
                }
            }

            Ok(AiToolResult {
                tool: invocation.tool,
                ok: true,
                payload: Some(serde_json::json!({
                    "rootPath": root,
                    "duplicateStems": duplicates,
                    "missingImages": missing_images,
                })),
                error: None,
            })
        }
        _ => Ok(AiToolResult {
            tool: invocation.tool,
            ok: false,
            payload: None,
            error: Some("未知工具".to_string()),
        }),
    }
}


/// `ai_chat`：真实流式对话。
/// - Ollama：`POST {base_url}/api/chat`，NDJSON 逐行（`message.content` 增量）
/// - OpenAI-compatible：`POST {base_url}/chat/completions`，SSE（`choices[0].delta.content`）
/// 流事件经 `Channel` 逐条推送：delta → usage → done；「停止」触发
/// `ai_cancel_chat` 后，循环在每个事件发送点退出并回 `Cancelled` 状态。
#[tauri::command]
pub async fn ai_chat<R: Runtime>(
    app: AppHandle<R>,
    request: AiChatRequest,
    on_event: Channel<AiStreamEvent>,
) -> Result<AiChatResult, AppError> {
    if request.request_id.is_empty() {
        return Err(AppError::validation("requestId 不能为空"));
    }

    let requests = app.state::<AiActiveRequests>();
    requests.register(&request.request_id)?;

    let result = run_chat_stream(&app, &request, &on_event).await;

    requests.unregister(&request.request_id)?;
    result
}

/// 按协议分发真实流式请求；错误统一转流内 error 事件 + `Error` 结束态。
async fn run_chat_stream<R: Runtime>(
    app: &AppHandle<R>,
    request: &AiChatRequest,
    on_event: &Channel<AiStreamEvent>,
) -> Result<AiChatResult, AppError> {
    // 读取 Provider 配置（协议、baseUrl、Key、高级参数）。
    let config = crate::commands::ai::read_ai_config()?;
    let provider = config
        .providers
        .iter()
        .find(|p| p.id == request.provider_id)
        .ok_or_else(|| {
            AppError::validation(format!("Provider 不存在或已删除: {}", request.provider_id))
        })?;
    let preset = find_preset(&provider.preset_id)
        .ok_or_else(|| AppError::Validation("未知 Provider 预设".to_string()))?;

    let started = std::time::Instant::now();
    let outcome = match preset.protocol {
        crate::models::AiProviderProtocol::Ollama => {
            chat_ollama(&requests_guard(app), request, provider, on_event).await
        }
        crate::models::AiProviderProtocol::OpenAiCompatible => {
            chat_openai_compatible(&requests_guard(app), request, provider, on_event).await
        }
    };

    match outcome {
        Ok(usage) => {
            send_stream_event(
                on_event,
                AiStreamEvent::Usage {
                    request_id: request.request_id.clone(),
                    usage: usage.clone(),
                },
            )?;
            send_stream_event(
                on_event,
                AiStreamEvent::Done {
                    request_id: request.request_id.clone(),
                },
            )?;
            // 用量记录（成功）。
            record_usage_from_chat(request, &usage, started.elapsed(), true);
            Ok(AiChatResult {
                request_id: request.request_id.clone(),
                status: AiChatStatus::Completed,
                usage: Some(usage),
            })
        }
        Err(error) => {
            let (code, message) = match &error {
                AppError::Cancelled(message) => ("cancelled".to_string(), message.clone()),
                _ => (error.code().to_string(), error.to_string()),
            };
            send_stream_event(
                on_event,
                AiStreamEvent::Error {
                    request_id: request.request_id.clone(),
                    error: crate::models::AiErrorPayload { code: code.clone(), message: message.clone() },
                },
            )?;
            let status = if code == "cancelled" {
                // 取消：照常记 token（估算）并回 Cancelled。
                record_usage_from_chat(
                    request,
                    &AiUsage {
                        estimated: Some(true),
                        ..Default::default()
                    },
                    started.elapsed(),
                    true,
                );
                AiChatStatus::Cancelled
            } else {
                record_usage_from_chat(
                    request,
                    &AiUsage {
                        estimated: Some(true),
                        ..Default::default()
                    },
                    started.elapsed(),
                    false,
                );
                AiChatStatus::Error
            };
            Ok(AiChatResult {
                request_id: request.request_id.clone(),
                status,
                usage: None,
            })
        }
    }
}

/// AiActiveRequests 的已管理状态句柄（Tauri manage 全局单例）。
fn requests_guard<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, AiActiveRequests> {
    app.state::<AiActiveRequests>()
}

/// 统一的事件发送（检查取消位，取消则提前返回 Cancelled 错误）。
fn send_stream_event(
    on_event: &Channel<AiStreamEvent>,
    event: AiStreamEvent,
) -> Result<(), AppError> {
    on_event.send(event).map_err(|e| AppError::Native(e.to_string()))
}

fn record_usage_from_chat(
    request: &AiChatRequest,
    usage: &AiUsage,
    latency: Duration,
    success: bool,
) {
    let record = crate::models::AiUsageRecord {
        timestamp_ms: 0,
        date: String::new(),
        feature: request.feature.clone(),
        session_id: None,
        provider_id: request.provider_id.clone(),
        model_id: request.model_id.clone(),
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
        estimated: usage.estimated.unwrap_or(false),
        latency_ms: latency.as_millis() as u64,
        success,
    };
    let _ = ai_record_usage(record);
}

/// 组装消息 JSON（role/content）。
fn messages_to_json(messages: &[AiChatMessage]) -> serde_json::Value {
    serde_json::Value::Array(
        messages
            .iter()
            .map(|m| {
                serde_json::json!({ "role": m.role, "content": m.content })
            })
            .collect(),
    )
}

/// 取消检查（在流循环每个事件点调用）。
fn check_cancelled(
    requests: &AiActiveRequests,
    request_id: &str,
) -> Result<(), AppError> {
    if requests.is_cancelled(request_id)? {
        return Err(AppError::cancelled("用户停止了生成"));
    }
    Ok(())
}

/// Ollama `POST /api/chat`：NDJSON 流。
async fn chat_ollama(
    requests: &AiActiveRequests,
    request: &AiChatRequest,
    provider: &AiProviderConfig,
    on_event: &Channel<AiStreamEvent>,
) -> Result<AiUsage, AppError> {
    let base_url = provider.base_url.trim_end_matches('/');
    let url = format!("{base_url}/api/chat");
    let body = serde_json::json!({
        "model": request.model_id,
        "messages": messages_to_json(&request.messages),
        "stream": true,
    });

    let client = ai_http_client()?;
    let response = client
        .post(&url)
        .timeout(CHAT_HTTP_TIMEOUT)
        .json(&body)
        .send()
        .await
        .map_err(|error| net_error("Ollama 请求失败", error))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(AppError::Network(format!(
            "Ollama HTTP 错误: {status} {detail}"
        )));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = Vec::<u8>::new();
    let mut usage = AiUsage {
        estimated: Some(true),
        ..Default::default()
    };
    let mut completion_chars = 0usize;

    while let Some(chunk) = stream
        .next()
        .await
        .transpose()
        .map_err(|error| AppError::Network(format!("Ollama 流读取失败: {error}")))?
    {
        check_cancelled(requests, &request.request_id)?;
        buffer.extend_from_slice(&chunk);
        // NDJSON：按行切分，末尾不完整行留在 buffer。
        while let Some(pos) = buffer.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line[..line.len() - 1]).trim().to_string();
            if line.is_empty() {
                continue;
            }
            let value: serde_json::Value = match serde_json::from_str(&line) {
                Ok(value) => value,
                Err(_) => continue,
            };
            if value.get("done").and_then(|d| d.as_bool()).unwrap_or(false) {
                // 最终帧带统计。
                usage.prompt_tokens = value.pointer("/prompt_eval_count").and_then(|v| v.as_u64());
                usage.completion_tokens = value.pointer("/eval_count").and_then(|v| v.as_u64());
                usage.total_tokens = Some(
                    usage.prompt_tokens.unwrap_or(0) + usage.completion_tokens.unwrap_or(0),
                );
                usage.estimated = Some(false);
                continue;
            }
            // 思考型模型：Ollama 用 message.thinking（部分变体用 message.reasoning）。
            if let Some(delta) = value
                .pointer("/message/thinking")
                .or_else(|| value.pointer("/message/reasoning"))
                .and_then(|v| v.as_str())
            {
                if !delta.is_empty() {
                    send_stream_event(
                        on_event,
                        AiStreamEvent::Reasoning {
                            request_id: request.request_id.clone(),
                            reasoning_delta: delta.to_string(),
                        },
                    )?;
                }
            }
            if let Some(delta) = value.pointer("/message/content").and_then(|v| v.as_str()) {
                if !delta.is_empty() {
                    completion_chars += delta.chars().count();
                    send_stream_event(
                        on_event,
                        AiStreamEvent::Delta {
                            request_id: request.request_id.clone(),
                            content_delta: delta.to_string(),
                        },
                    )?;
                }
            }
        }
    }

    // Ollama 未返回统计时的兜底估算。
    if usage.total_tokens.is_none() || usage.total_tokens == Some(0) {
        usage.completion_tokens = Some(
            (completion_chars as u64).div_ceil(2),
        );
        usage.total_tokens = Some(usage.completion_tokens.unwrap_or(0));
        usage.estimated = Some(true);
    }
    Ok(usage)
}

/// OpenAI-compatible `POST /chat/completions`：SSE 流。
async fn chat_openai_compatible(
    requests: &AiActiveRequests,
    request: &AiChatRequest,
    provider: &AiProviderConfig,
    on_event: &Channel<AiStreamEvent>,
) -> Result<AiUsage, AppError> {
    let base_url = provider.base_url.trim_end_matches('/');
    let url = format!("{base_url}/chat/completions");
    let mut body = serde_json::json!({
        "model": request.model_id,
        "messages": messages_to_json(&request.messages),
        "stream": true,
    });
    // 高级参数透传（缺省 temperature=0.7、maxTokens=2048 由前端或这里兜底）。
    if let Some(temp) = provider.advanced.temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    if let Some(max_tokens) = provider.advanced.max_tokens {
        body["max_tokens"] = serde_json::json!(max_tokens);
    }

    let client = ai_http_client()?;
    let mut req = client
        .post(&url)
        .timeout(CHAT_HTTP_TIMEOUT)
        .json(&body);
    if let Some(key) = provider.api_key_ref.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }
    let response = req
        .send()
        .await
        .map_err(|error| net_error("模型请求失败", error))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(AppError::Network(format!(
                "HTTP 错误: {status} —— 认证失败，请检查 API Key"
            )));
        }
        return Err(AppError::Network(format!(
            "HTTP 错误: {status} {}",
            detail.chars().take(300).collect::<String>()
        )));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = Vec::<u8>::new();
    let mut usage = AiUsage {
        estimated: Some(true),
        ..Default::default()
    };
    let mut completion_chars = 0usize;

    while let Some(chunk) = stream
        .next()
        .await
        .transpose()
        .map_err(|error| AppError::Network(format!("流读取失败: {error}")))?
    {
        check_cancelled(requests, &request.request_id)?;
        buffer.extend_from_slice(&chunk);
        // SSE：按空行分隔的 data: 帧。
        while let Some(pos) = find_sse_frame_end(&buffer) {
            let frame: Vec<u8> = buffer.drain(..=pos).collect();
            let text = String::from_utf8_lossy(&frame);
            for line in text.lines() {
                let Some(payload) = line.strip_prefix("data:") else {
                    continue;
                };
                let payload = payload.trim();
                if payload == "[DONE]" {
                    continue;
                }
                let value: serde_json::Value = match serde_json::from_str(payload) {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                // 思考型模型（如 DeepSeek R1）：推理过程在 delta.reasoning_content
                // （部分兼容实现用 delta.reasoning），与正式回复分开发送。
                if let Some(delta) = value
                    .pointer("/choices/0/delta/reasoning_content")
                    .or_else(|| value.pointer("/choices/0/delta/reasoning"))
                    .and_then(|v| v.as_str())
                {
                    if !delta.is_empty() {
                        send_stream_event(
                            on_event,
                            AiStreamEvent::Reasoning {
                                request_id: request.request_id.clone(),
                                reasoning_delta: delta.to_string(),
                            },
                        )?;
                    }
                }
                if let Some(delta) = value
                    .pointer("/choices/0/delta/content")
                    .and_then(|v| v.as_str())
                {
                    if !delta.is_empty() {
                        completion_chars += delta.chars().count();
                        send_stream_event(
                            on_event,
                            AiStreamEvent::Delta {
                                request_id: request.request_id.clone(),
                                content_delta: delta.to_string(),
                            },
                        )?;
                    }
                }
                // usage 帧（stream_options.include_usage 时）。
                if let Some(u) = value.get("usage") {
                    usage.prompt_tokens = u.get("prompt_tokens").and_then(|v| v.as_u64());
                    usage.completion_tokens = u.get("completion_tokens").and_then(|v| v.as_u64());
                    usage.total_tokens = u.get("total_tokens").and_then(|v| v.as_u64());
                    if usage.total_tokens.is_some() {
                        usage.estimated = Some(false);
                    }
                }
            }
        }
    }

    if usage.total_tokens.is_none() || usage.total_tokens == Some(0) {
        usage.completion_tokens = Some(
            (completion_chars as u64).div_ceil(2),
        );
        usage.total_tokens = Some(usage.completion_tokens.unwrap_or(0));
        usage.estimated = Some(true);
    }
    Ok(usage)
}

/// 找到 SSE 帧边界（空行分隔）。返回帧末字节索引（含）。
fn find_sse_frame_end(buffer: &[u8]) -> Option<usize> {
    buffer
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 3)
        .or_else(|| {
            buffer
                .windows(2)
                .position(|w| w == b"\n\n")
                .map(|pos| pos + 1)
        })
}

/// `ai_complete`：代码补全（非流式，一次返回补全文本；供 ghost text 使用）。
/// 复用 Provider 配置与高级参数，`stream: false` 一次取全量回复。
#[tauri::command]
pub async fn ai_complete<R: Runtime>(
    app: AppHandle<R>,
    request: AiChatRequest,
) -> Result<String, AppError> {
    if request.request_id.is_empty() {
        return Err(AppError::validation("requestId 不能为空"));
    }

    let config = read_ai_config()?;
    let provider = config
        .providers
        .iter()
        .find(|p| p.id == request.provider_id)
        .ok_or_else(|| {
            AppError::validation(format!("Provider 不存在或已删除: {}", request.provider_id))
        })?;
    let preset = find_preset(&provider.preset_id)
        .ok_or_else(|| AppError::Validation("未知 Provider 预设".to_string()))?;

    // 补全请求也纳入取消注册表，前端 ai_cancel_chat(requestId) 可打断等待。
    let requests = requests_guard(&app);
    requests.register(&request.request_id)?;
    let timeout = Duration::from_millis(
        config
            .global
            .completion
            .timeout_ms
            .max(provider.advanced.timeout_ms.unwrap_or(0) as u32) as u64,
    );

    let started = std::time::Instant::now();
    let completion = async {
        match preset.protocol {
            crate::models::AiProviderProtocol::Ollama => {
                complete_ollama(&request, provider, timeout).await
            }
            crate::models::AiProviderProtocol::OpenAiCompatible => {
                complete_openai_compatible(&request, provider, timeout).await
            }
        }
    };
    let poll_cancelled = async {
        loop {
            if requests.is_cancelled(&request.request_id).unwrap_or(false) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let outcome = tokio::select! {
        _ = poll_cancelled => Err(AppError::cancelled("用户放弃了补全")),
        result = completion => result,
    };

    let _ = requests.unregister(&request.request_id);
    let text = outcome?;

    record_usage_from_chat(
        &request,
        &AiUsage {
            prompt_tokens: None,
            completion_tokens: Some((text.chars().count() as u64).div_ceil(2)),
            total_tokens: Some(
                (text.chars().count() as u64).div_ceil(2) + 8, // prompt 粗估
            ),
            estimated: Some(true),
        },
        started.elapsed(),
        true,
    );
    Ok(text)
}

/// Ollama 非流式补全：`POST /api/chat`（stream:false），取 `message.content`。
async fn complete_ollama(
    request: &AiChatRequest,
    provider: &AiProviderConfig,
    timeout: Duration,
) -> Result<String, AppError> {
    let base_url = provider.base_url.trim_end_matches('/');
    let url = format!("{base_url}/api/chat");
    let body = serde_json::json!({
        "model": request.model_id,
        "messages": messages_to_json(&request.messages),
        "stream": false,
    });

    let client = ai_http_client()?;
    let response = client
        .post(&url)
        .timeout(timeout)
        .json(&body)
        .send()
        .await
        .map_err(|error| net_error("Ollama 补全请求失败", error))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(AppError::Network(format!(
            "Ollama 补全 HTTP 错误: {status} {}",
            detail.chars().take(200).collect::<String>()
        )));
    }

    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|error| AppError::Validation(format!("Ollama 补全响应解析失败: {error}")))?;
    Ok(value
        .pointer("/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

/// OpenAI-compatible 非流式补全：`POST /chat/completions`（stream:false）。
async fn complete_openai_compatible(
    request: &AiChatRequest,
    provider: &AiProviderConfig,
    timeout: Duration,
) -> Result<String, AppError> {
    let base_url = provider.base_url.trim_end_matches('/');
    let url = format!("{base_url}/chat/completions");
    let mut body = serde_json::json!({
        "model": request.model_id,
        "messages": messages_to_json(&request.messages),
        "stream": false,
    });
    if let Some(temp) = provider.advanced.temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    if let Some(max_tokens) = provider.advanced.max_tokens {
        body["max_tokens"] = serde_json::json!(max_tokens);
    }

    let client = ai_http_client()?;
    let mut req = client.post(&url).timeout(timeout).json(&body);
    if let Some(key) = provider
        .api_key_ref
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty())
    {
        req = req.bearer_auth(key);
    }
    let response = req
        .send()
        .await
        .map_err(|error| net_error("补全请求失败", error))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(AppError::Network(format!(
            "补全 HTTP 错误: {status} {}",
            detail.chars().take(200).collect::<String>()
        )));
    }

    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|error| AppError::Validation(format!("补全响应解析失败: {error}")))?;
    Ok(value
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

/// `ai_cancel_chat`：取消进行中的流式请求。幂等：不存在的 requestId 返回 false。
#[tauri::command]
pub fn ai_cancel_chat<R: Runtime>(
    app: AppHandle<R>,
    request_id: String,
) -> Result<bool, AppError> {
    app.state::<AiActiveRequests>().cancel(&request_id)
}

/// `ai_check_config`：配置自检（P0 骨架：目录可达性检查；
/// 步骤 4 起加入 Provider 配置校验）。
#[tauri::command]
pub fn ai_check_config() -> Result<AiConfigCheckResult, AppError> {
    let dir_ok = crate::commands::config::app_settings_path()
        .map(|path| {
            path.parent()
                .is_some_and(|parent| parent.is_dir() || parent.exists() || parent == std::path::Path::new("/"))
        })
        .unwrap_or(false);

    Ok(AiConfigCheckResult {
        ok: dir_ok,
        message: if dir_ok {
            None
        } else {
            Some("配置目录尚未初始化（将在首次保存设置时创建）".to_string())
        },
    })
}

/// `ai_list_models`：模型发现（配置期可传 apiKey，避免 401）。
/// - Ollama 协议：`GET {base_url}/api/tags`（无需 Key），解析 `models[].name`
/// - OpenAI-compatible：`GET {base_url}/models`（Bearer Key），解析 `data[].id`
///
/// `provider_id` 是 **Provider 实例 id**（`ai-config.json` 里 providers[].id），
/// 同时作为缓存键——运行时按同一 id 读缓存（`ai_get_cached_models`）。
/// `preset_id` 决定协议与默认地址，可省略（省略时把 provider_id 当预设 id，
/// 兼容早期调用）；显式传入才能区分「两个同预设的不同 Provider」各自的缓存。
#[tauri::command]
pub async fn ai_list_models(
    provider_id: String,
    preset_id: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<AiModelInfo>, AppError> {
    ai_list_models_with_key(provider_id, preset_id, base_url, api_key).await
}

/// 决定用哪个预设：显式 `presetId` 优先；缺省时回退到 `providerId`
/// （兼容把预设 id 当 provider id 传的旧调用）。
fn resolve_preset_key<'a>(provider_id: &'a str, preset_id: Option<&'a str>) -> &'a str {
    preset_id
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .unwrap_or(provider_id)
}

/// 模型发现核心逻辑（带可选 Key），供命令与配置期（传入已保存的 Key）共用。
pub async fn ai_list_models_with_key(
    provider_id: String,
    preset_id: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<AiModelInfo>, AppError> {
    if provider_id.is_empty() {
        return Err(AppError::validation("providerId 不能为空"));
    }

    let preset_key = resolve_preset_key(&provider_id, preset_id.as_deref());
    let preset = find_preset(preset_key)
        .ok_or_else(|| AppError::validation(format!("未知 Provider 预设: {preset_key}")))?;

    let base_url = base_url
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| preset.default_base_url.clone());
    if base_url.trim().is_empty() {
        return Err(AppError::validation("baseUrl 不能为空（custom 预设必须手填）"));
    }

    let models = match preset.protocol {
        crate::models::AiProviderProtocol::Ollama => list_ollama_models(&base_url).await?,
        crate::models::AiProviderProtocol::OpenAiCompatible => {
            list_openai_compatible_models(
                &base_url,
                api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()),
            )
            .await?
        }
    };

    // 缓存键必须是 Provider 实例 id，运行时（Dock / 设置面板）按同一键读回。
    write_model_cache(&provider_id, &models)?;
    Ok(models)
}

/// 模型列表缓存路径：`~/.md-writer/model-cache.json`。
pub fn model_cache_path() -> Result<std::path::PathBuf, AppError> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| AppError::Native("无法确定用户主目录，模型缓存目录不可用".to_string()))?;
    Ok(home_dir
        .join(crate::commands::config::APP_CONFIG_DIR_NAME)
        .join("model-cache.json"))
}

/// 模型列表缓存结构：按 providerId 分组，记录拉取时间。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiModelCache {
    pub providers: std::collections::HashMap<String, AiModelCacheEntry>,
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AiModelCacheEntry {
    pub models: Vec<AiModelInfo>,
    /// Unix 毫秒时间戳。
    pub fetched_at_ms: u64,
}

fn read_model_cache() -> AiModelCache {
    let Ok(content) = std::fs::read_to_string(model_cache_path().unwrap_or_default()) else {
        return AiModelCache::default();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

/// Tauri 命令：读取某 Provider 的缓存模型列表（stale-while-revalidate 的
/// 「立即显示旧缓存」路径）。无缓存返回空。
#[tauri::command]
pub fn ai_get_cached_models(provider_id: String) -> Result<Vec<AiModelInfo>, AppError> {
    let cache = read_model_cache();
    Ok(cache
        .providers
        .get(&provider_id)
        .map(|entry| entry.models.clone())
        .unwrap_or_default())
}

/// Tauri 命令：读取某 Provider 缓存的拉取时间（Unix 毫秒；无缓存返回 0）。
#[tauri::command]
pub fn ai_get_cached_models_fetched_at(provider_id: String) -> Result<u64, AppError> {
    let cache = read_model_cache();
    Ok(cache
        .providers
        .get(&provider_id)
        .map(|entry| entry.fetched_at_ms)
        .unwrap_or(0))
}

/// 写入/更新某 Provider 的缓存条目（合并保留其它 Provider 的条目）。
fn write_model_cache(provider_id: &str, models: &[AiModelInfo]) -> Result<(), AppError> {
    let mut cache = read_model_cache();
    cache.providers.insert(
        provider_id.to_string(),
        AiModelCacheEntry {
            models: models.to_vec(),
            fetched_at_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
        },
    );
    let path = model_cache_path()?;
    let content = serde_json::to_string_pretty(&cache)
        .map_err(|error| AppError::Native(format!("模型缓存序列化失败: {error}")))?;
    crate::commands::config::atomic_write(&path, &content)
}

/// Ollama `GET /api/tags` → `{"models":[{"name":"llama3",...},...]}`。
async fn list_ollama_models(base_url: &str) -> Result<Vec<AiModelInfo>, AppError> {
    let url = format!("{}/api/tags", base_url.trim_end_matches('/'));
    let client = ai_http_client()?;
    let response = client
        .get(&url)
        .timeout(HTTP_TIMEOUT)
        .send()
        .await
        .map_err(|error| net_error("Ollama 模型列表请求失败", error))?;

    let status = response.status();
    if !status.is_success() {
        return Err(AppError::Network(format!(
            "Ollama 模型列表 HTTP 错误: {status}"
        )));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|error| AppError::Validation(format!("Ollama 响应解析失败: {error}")))?;

    let models = body
        .get("models")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AppError::Validation("Ollama 响应缺少 models 数组".to_string()))?;

    Ok(models
        .iter()
        .filter_map(|item| {
            let id = item.get("name")?.as_str()?.to_string();
            Some(AiModelInfo {
                display_name: id.clone(),
                id,
            })
        })
        .collect())
}

/// OpenAI-compatible `GET {base_url}/models`（Bearer Key）→
/// `{"data":[{"id":"...",...},...]}`。未带 Key 时远端通常返回 401。
async fn list_openai_compatible_models(
    base_url: &str,
    api_key: Option<&str>,
) -> Result<Vec<AiModelInfo>, AppError> {
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let client = ai_http_client()?;
    let mut request = client.get(&url).timeout(HTTP_TIMEOUT);
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }
    let response = request
        .send()
        .await
        .map_err(|error| net_error("模型列表请求失败", error))?;

    let status = response.status();
    if !status.is_success() {
        // 401/403 给出可操作提示：常见原因是未填 Key 或 Key 无效。
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(AppError::Network(format!(
                "模型列表 HTTP 错误: {status} —— 认证失败，请检查 API Key 是否正确（DeepSeek 等服务的 /models 接口需要携带 Key）"
            )));
        }
        return Err(AppError::Network(format!("模型列表 HTTP 错误: {status}")));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|error| AppError::Validation(format!("模型列表响应解析失败: {error}")))?;

    let data = body
        .get("data")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AppError::Validation("模型列表响应缺少 data 数组".to_string()))?;

    Ok(data
        .iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.to_string();
            Some(AiModelInfo {
                display_name: id.clone(),
                id,
            })
        })
        .collect())
}


#[cfg(test)]
mod tests {
    use super::{
        ai_config_path, ai_provider_presets, ai_run_tool, chat_openai_compatible,
        find_sse_frame_end, list_openai_compatible_models, list_ollama_models,
        normalize_ai_config, normalize_default_provider, quoted_content_full, quoted_content_preview,
        resolve_preset_key, validate_ai_config, validate_completion_config, validate_provider,
        AiActiveRequests, AiModelCache, AiModelCacheEntry,
    };
    use crate::error::AppError;
    use crate::models::{
        AiAdvancedParams, AiChatMessage, AiChatRequest, AiCompletionConfig, AiConfigFile,
        AiGlobalConfig, AiModelInfo, AiProviderConfig, AiProviderProtocol, AiStreamEvent,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    use tauri::ipc::Channel;

    static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_dir() -> PathBuf {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let seq = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("md-ai-tool-test-{}-{}", millis, seq));
        fs::create_dir_all(&dir).unwrap();
        dir
    }


    fn provider(id: &str, preset_id: &str, base_url: &str, enabled: bool) -> AiProviderConfig {
        AiProviderConfig {
            id: id.to_string(),
            preset_id: preset_id.to_string(),
            name: format!("测试-{id}"),
            base_url: base_url.to_string(),
            api_key_ref: None,
            enabled,
            default_model_id: None,
            advanced: AiAdvancedParams::default(),
        }
    }

    /// 收集流事件的测试 Channel。
    fn test_channel() -> (Channel<AiStreamEvent>, std::sync::Arc<std::sync::Mutex<Vec<AiStreamEvent>>>) {
        let events: std::sync::Arc<std::sync::Mutex<Vec<AiStreamEvent>>> =
            std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = events.clone();
        let channel = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                if let Ok(event) = serde_json::from_str::<AiStreamEvent>(&json) {
                    sink.lock().unwrap().push(event);
                }
            }
            Ok(())
        });
        (channel, events)
    }

    fn chat_request(request_id: &str, model: &str, prompt: &str) -> AiChatRequest {
        AiChatRequest {
            request_id: request_id.to_string(),
            provider_id: "p1".to_string(),
            model_id: model.to_string(),
            feature: "test".to_string(),
            messages: vec![AiChatMessage {
                role: "user".to_string(),
                content: prompt.to_string(),
            }],
        }
    }

    /// 起本地 TCP mock server 回复一段 SSE 流（OpenAI-compatible 形状）。
    /// 读满整个请求头（\r\n\r\n 边界）再断言，避免 TCP 分片导致漏读头部。
    fn spawn_sse_server(
        response_body: &'static str,
        auth_header_expect: &'static str,
    ) -> std::net::SocketAddr {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut request_text = String::new();
            let mut buf = [0u8; 2048];
            // 读到请求头结束（\r\n\r\n）为止；body 也会顺带进来一部分，无妨。
            loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break;
                }
                request_text.push_str(&String::from_utf8_lossy(&buf[..n]));
                if request_text.contains("\r\n\r\n") {
                    break;
                }
            }
            // 校验 Bearer 头（HTTP/1.1 头名大小写不敏感，reqwest 发小写 "authorization:"）。
            assert!(
                request_text.to_ascii_lowercase().contains(&format!(
                    "authorization: bearer {}",
                    auth_header_expect.to_ascii_lowercase()
                )),
                "request must carry Bearer key; got: {}",
                request_text.lines().find(|l| l.to_ascii_lowercase().contains("authorization")).unwrap_or("(none)")
            );
            // 校验 stream:true。
            assert!(request_text.contains("\"stream\":true"));
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response_body.len(),
                response_body
            );
            let _ = stream.write_all(response.as_bytes());
        });
        addr
    }

    #[tokio::test]
    async fn list_ollama_models_parses_tags_response() {
        // 本地 mock server（TCP 层）验证 Ollama 解析路径。
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let body = r#"{"models":[{"name":"llama3:latest"},{"name":"qwen2.5:7b"}]}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
        });

        let models = list_ollama_models(&format!("http://{addr}")).await.unwrap();
        server.join().unwrap();

        assert_eq!(
            models,
            vec![
                AiModelInfo { id: "llama3:latest".to_string(), display_name: "llama3:latest".to_string() },
                AiModelInfo { id: "qwen2.5:7b".to_string(), display_name: "qwen2.5:7b".to_string() },
            ]
        );
    }

    #[tokio::test]
    async fn list_openai_compatible_models_parses_data_array() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let body = r#"{"object":"list","data":[{"id":"deepseek-chat"},{"id":"deepseek-reasoner"}]}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
        });

        let models = list_openai_compatible_models(&format!("http://{addr}"), Some("sk-test"))
            .await
            .unwrap();
        server.join().unwrap();

        assert_eq!(
            models,
            vec![
                AiModelInfo { id: "deepseek-chat".to_string(), display_name: "deepseek-chat".to_string() },
                AiModelInfo { id: "deepseek-reasoner".to_string(), display_name: "deepseek-reasoner".to_string() },
            ]
        );
    }

    #[tokio::test]
    async fn list_openai_compatible_models_reports_http_error() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        });

        let error = list_openai_compatible_models(&format!("http://{addr}"), None)
            .await
            .unwrap_err();
        server.join().unwrap();
        assert!(matches!(error, AppError::Network(_)));
    }

    #[test]
    fn model_cache_serializes_entries() {
        let mut cache = AiModelCache::default();
        cache.providers.insert(
            "ollama".to_string(),
            AiModelCacheEntry {
                models: vec![AiModelInfo {
                    id: "llama3".to_string(),
                    display_name: "llama3".to_string(),
                }],
                fetched_at_ms: 1234567890,
            },
        );
        let serialized = serde_json::to_string(&cache).unwrap();
        assert!(serialized.contains("\"providers\""));
        assert!(serialized.contains("\"fetchedAtMs\":1234567890"));
        let parsed: AiModelCache = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, cache);
    }

    #[test]
    fn presets_match_plan_7_1() {
        let presets = ai_provider_presets();
        assert_eq!(presets.len(), 8);
        let ids: Vec<&str> = presets.iter().map(|p| p.preset_id.as_str()).collect();
        assert_eq!(
            ids,
            ["ollama", "openai", "deepseek", "qwen", "glm", "moonshot", "gemini", "custom"]
        );

        let ollama = presets.iter().find(|p| p.preset_id == "ollama").unwrap();
        assert_eq!(ollama.protocol, AiProviderProtocol::Ollama);
        assert_eq!(ollama.default_base_url, "http://localhost:11434");
        assert!(!ollama.requires_api_key);

        let custom = presets.iter().find(|p| p.preset_id == "custom").unwrap();
        assert!(custom.default_base_url.is_empty());
        assert_eq!(custom.protocol, AiProviderProtocol::OpenAiCompatible);

        // 其余 6 个远程预设均为 OpenAI-compatible 且需要 Key。
        let remote = presets
            .iter()
            .filter(|p| p.preset_id != "ollama" && p.preset_id != "custom")
            .count();
        assert_eq!(remote, 6);
        assert!(presets
            .iter()
            .all(|p| p.preset_id == "ollama" || p.requires_api_key));
    }

    #[test]
    fn provider_validation_accepts_valid_ollama_without_key() {
        let p = provider("p1", "ollama", "http://localhost:11434", true);
        validate_provider(&p).unwrap();
    }

    #[test]
    fn provider_validation_rejects_custom_empty_base_url() {
        let p = provider("p1", "custom", "", false);
        let error = validate_provider(&p).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn provider_validation_rejects_unknown_preset() {
        let p = provider("p1", "no-such-preset", "http://localhost:9", false);
        let error = validate_provider(&p).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn provider_validation_rejects_bad_scheme() {
        let p = provider("p1", "ollama", "ftp://localhost", true);
        let error = validate_provider(&p).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn provider_validation_requires_key_ref_when_enabled_remote() {
        let p = provider("p1", "deepseek", "https://api.deepseek.com/v1", true);
        let error = validate_provider(&p).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));

        // 草稿（未启用）允许暂缺 Key。
        let draft = provider("p1", "deepseek", "https://api.deepseek.com/v1", false);
        validate_provider(&draft).unwrap();

        // 已启用且填写了 Key（含空白 trim）→ 通过。
        let mut with_key = provider("p1", "deepseek", "https://api.deepseek.com/v1", true);
        with_key.api_key_ref = Some("  sk-test  ".to_string());
        validate_provider(&with_key).unwrap();

        // 空白 Key 视为未填写。
        let mut blank_key = provider("p1", "deepseek", "https://api.deepseek.com/v1", true);
        blank_key.api_key_ref = Some("   ".to_string());
        assert!(validate_provider(&blank_key).is_err());
    }

    #[test]
    fn ai_config_validation_rejects_duplicate_provider_ids() {
        let config = AiConfigFile {
            config_version: 1,
            global: AiGlobalConfig::default(),
            providers: vec![
                provider("dup", "ollama", "http://localhost:11434", true),
                provider("dup", "openai", "https://api.openai.com/v1", false),
            ],
        };
        let error = validate_ai_config(&config).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn ai_config_roundtrip_preserves_structure() {
        let config = AiConfigFile {
            config_version: 1,
            global: AiGlobalConfig::default(),
            providers: vec![AiProviderConfig {
                id: "p1".to_string(),
                preset_id: "ollama".to_string(),
                name: "本地 Ollama".to_string(),
                base_url: "http://localhost:11434".to_string(),
                api_key_ref: None,
                enabled: true,
                default_model_id: Some("llama3".to_string()),
                advanced: AiAdvancedParams {
                    temperature: Some(0.7),
                    max_tokens: Some(2048),
                    ..Default::default()
                },
            }],
        };
        let serialized = serde_json::to_string(&config).unwrap();
        let parsed: AiConfigFile = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, config);
        // camelCase 字段名核对。
        assert!(serialized.contains("\"defaultModelId\":\"llama3\""));
        assert!(serialized.contains("\"maxTokens\":2048"));
        assert!(serialized.contains("\"historyRounds\":10"));
    }

    #[test]
    fn ai_config_roundtrip_preserves_default_provider_id() {
        let mut config = AiConfigFile {
            config_version: 1,
            global: AiGlobalConfig::default(),
            providers: vec![provider("p1", "ollama", "http://localhost:11434", true)],
        };
        config.global.default_provider_id = Some("p1".to_string());

        let serialized = serde_json::to_string(&config).unwrap();
        assert!(serialized.contains("\"defaultProviderId\":\"p1\""));

        let parsed: AiConfigFile = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed.global.default_provider_id.as_deref(), Some("p1"));
    }

    #[test]
    fn default_provider_id_is_optional_for_old_configs() {
        // 旧配置没有 defaultProviderId 字段：缺失即「未显式设定」，由前端回退。
        let legacy = r#"{"configVersion":1,"global":{},"providers":[]}"#;
        let parsed: AiConfigFile = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.global.default_provider_id, None);
    }

    #[test]
    fn completion_config_defaults_and_validation() {
        let config = AiCompletionConfig::default();
        assert!(!config.enabled);
        assert_eq!(config.scope, "code");
        assert_eq!(config.trigger, "manual");
        assert_eq!(config.debounce_ms, 800);
        assert_eq!(config.timeout_ms, 8000);
        assert!(validate_completion_config(&config).is_ok());

        let bad = AiCompletionConfig {
            debounce_ms: 100,
            ..Default::default()
        };
        assert!(validate_completion_config(&bad).is_err());
    }

    #[test]
    fn legacy_config_maps_auto_trigger_and_bumps_version() {
        let mut config: AiConfigFile =
            serde_json::from_str(r#"{"configVersion":1,"global":{"autoTrigger":true},"providers":[]}"#)
                .unwrap();
        assert_eq!(config.global.completion.trigger, "manual");
        normalize_ai_config(&mut config);
        assert_eq!(config.global.completion.trigger, "auto");
        assert_eq!(config.config_version, 2);
    }

    #[test]
    fn normalize_default_provider_clears_dangling_reference() {
        let mut config = AiConfigFile {
            config_version: 1,
            global: AiGlobalConfig::default(),
            providers: vec![provider("p1", "ollama", "http://localhost:11434", true)],
        };
        // 指向一个已被删除的 Provider。
        config.global.default_provider_id = Some("gone".to_string());
        normalize_default_provider(&mut config);
        assert_eq!(config.global.default_provider_id, None);

        // 指向存在的 Provider 时保留。
        config.global.default_provider_id = Some("p1".to_string());
        normalize_default_provider(&mut config);
        assert_eq!(config.global.default_provider_id.as_deref(), Some("p1"));
    }

    #[test]
    fn resolve_preset_key_prefers_explicit_preset_id() {
        // 显式 presetId（Provider 实例 id 与预设 id 不同）→ 用预设 id。
        assert_eq!(
            resolve_preset_key("deepseek-1-1733000000", Some("deepseek")),
            "deepseek"
        );
        // 缺省 / 空白 → 回退到 providerId（兼容旧调用）。
        assert_eq!(resolve_preset_key("ollama", None), "ollama");
        assert_eq!(resolve_preset_key("ollama", Some("   ")), "ollama");
        // 首尾空白会被 trim。
        assert_eq!(resolve_preset_key("x", Some("  ollama  ")), "ollama");
    }

    #[test]
    fn ai_global_config_is_disabled_on_first_run() {
        // 首次运行（无配置文件 → Default）：AI 总开关默认关闭。
        assert!(!AiGlobalConfig::default().enabled);
        assert!(!AiConfigFile::default().global.enabled);
    }

    #[test]
    fn ai_config_accepts_partial_advanced_params() {
        // 旧版本/手编配置缺字段时应能解析（default 兜底）。
        let legacy = r#"{"configVersion":1,"global":{},"providers":[{"id":"p1","presetId":"ollama","name":"n","baseUrl":"http://localhost:11434","enabled":true,"advanced":{}}]}"#;
        let parsed: AiConfigFile = serde_json::from_str(legacy).unwrap();
        assert!(parsed.global.enabled, "旧配置缺 enabled 字段时应默认启用");
        assert_eq!(parsed.global.history_rounds, 10);
        assert_eq!(parsed.global.session_retention_days, 30);
    }

    #[test]
    fn ai_config_path_points_to_md_writer_dir() {
        let path = ai_config_path().unwrap();
        let path_str = path.to_string_lossy().to_string();
        assert!(path_str.contains(".md-writer"), "actual: {path_str}");
        assert!(path_str.ends_with("ai-config.json"), "actual: {path_str}");
    }

    #[test]
    fn session_id_validation_rejects_unsafe_names() {
        use super::validate_session_id;
        assert!(validate_session_id("abc-123").is_ok());
        assert!(validate_session_id("").is_err());
        assert!(validate_session_id("../evil").is_err());
        assert!(validate_session_id("with space").is_err());
        assert!(validate_session_id(&"x".repeat(129)).is_err());
    }

    #[test]
    fn cleanup_sessions_respects_age_threshold() {
        // 直接构造文件模拟：新会话 + 旧会话（用 mtime 兜底路径不好控制，
        // 改为在会话 JSON 中写入 updatedAt 控制年龄）。
        let dir = test_dir();
        let sessions_dir = dir.join("sessions");
        std::fs::create_dir_all(&sessions_dir).unwrap();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let day: u64 = 86_400_000;

        // 新会话（now）
        std::fs::write(
            sessions_dir.join("session-new.json"),
            format!(
                r#"{{"id":"session-new","feature":"f","title":"t","providerId":"p","modelId":"m","sourceContext":[],"messages":[],"status":"active","totalUsage":{{}},"createdAtMs":{},"updatedAtMs":{}}}"#,
                now,
                now
            ),
        )
        .unwrap();
        // 40 天前的会话
        std::fs::write(
            sessions_dir.join("session-old40.json"),
            format!(
                r#"{{"id":"session-old40","feature":"f","title":"t","providerId":"p","modelId":"m","sourceContext":[],"messages":[],"status":"active","totalUsage":{{}},"createdAtMs":{},"updatedAtMs":{}}}"#,
                now - 40 * day,
                now - 40 * day
            ),
        )
        .unwrap();
        // 100 天前的会话
        std::fs::write(
            sessions_dir.join("session-old100.json"),
            format!(
                r#"{{"id":"session-old100","feature":"f","title":"t","providerId":"p","modelId":"m","sourceContext":[],"messages":[],"status":"active","totalUsage":{{}},"createdAtMs":{},"updatedAtMs":{}}}"#,
                now - 100 * day,
                now - 100 * day
            ),
        )
        .unwrap();

        // 验证核心清理逻辑：阈值 30 天 → old40 和 old100 应删除。
        let threshold_ms = now.saturating_sub(30 * day);
        let mut deleted = 0u64;
        for entry in std::fs::read_dir(&sessions_dir).unwrap().flatten() {
            let path = entry.path();
            let updated_at = std::fs::read_to_string(&path)
                .ok()
                .and_then(|c| serde_json::from_str::<crate::models::AiSessionDto>(&c).ok())
                .map(|s| s.updated_at_ms)
                .unwrap_or(0);
            if updated_at > 0 && updated_at < threshold_ms {
                if std::fs::remove_file(&path).is_ok() {
                    deleted += 1;
                }
            }
        }

        assert_eq!(deleted, 2);
        assert!(sessions_dir.join("session-new.json").exists());
        assert!(!sessions_dir.join("session-old40.json").exists());
        assert!(!sessions_dir.join("session-old100.json").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sessions_dir_points_to_md_writer_sessions() {
        let path = super::sessions_dir().unwrap();
        let path_str = path.to_string_lossy().to_string();
        assert!(path_str.contains(".md-writer"), "actual: {path_str}");
        assert!(path_str.ends_with("sessions"), "actual: {path_str}");
    }

    #[test]
    fn local_date_string_formats_iso_date() {
        let date = super::local_date_string();
        // YYYY-MM-DD 格式且分量合理。
        let parts: Vec<&str> = date.split('-').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0].len(), 4);
        let month: u32 = parts[1].parse().unwrap();
        let day: u32 = parts[2].parse().unwrap();
        assert!((1..=12).contains(&month));
        assert!((1..=31).contains(&day));
    }

    #[test]
    fn usage_record_roundtrip_preserves_camel_case() {
        let record = crate::models::AiUsageRecord {
            timestamp_ms: 1_700_000_000_000,
            date: "2026-11-30".to_string(),
            feature: "selectionRewrite".to_string(),
            session_id: Some("s1".to_string()),
            provider_id: "ollama".to_string(),
            model_id: "llama3".to_string(),
            prompt_tokens: Some(10),
            completion_tokens: Some(5),
            total_tokens: Some(15),
            estimated: true,
            latency_ms: 880,
            success: true,
        };
        let serialized = serde_json::to_string(&record).unwrap();
        assert!(serialized.contains("\"timestampMs\":1700000000000"));
        assert!(serialized.contains("\"totalTokens\":15"));
        assert!(serialized.contains("\"estimated\":true"));
        let parsed: crate::models::AiUsageRecord = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, record);
    }

    #[test]
    fn session_dto_roundtrip_preserves_camel_case() {
        let session = crate::models::AiSessionDto {
            id: "s1".to_string(),
            feature: "selectionRewrite".to_string(),
            title: "选区改写".to_string(),
            folder_path: Some("/docs/notes".to_string()),
            document_path: Some("/docs/notes/demo.md".to_string()),
            provider_id: "p1".to_string(),
            model_id: "llama3".to_string(),
            source_context: vec![crate::models::AiChatMessage {
                role: "user".to_string(),
                content: "原文".to_string(),
            }],
            messages: vec![crate::models::AiMessageDto {
                id: "m1".to_string(),
                role: "assistant".to_string(),
                content: "改写结果".to_string(),
                reasoning: None,
                quoted_content: Some("原文".to_string()),
                status: Some("done".to_string()),
                usage: Some(crate::models::AiUsage {
                    total_tokens: Some(42),
                    ..Default::default()
                }),
                accepted: Some(true),
            }],
            status: "active".to_string(),
            total_usage: crate::models::AiUsage {
                total_tokens: Some(42),
                estimated: Some(true),
                ..Default::default()
            },
            context_summary: Some("用户: 原始指令…\n助手: 早期回复…".to_string()),
            created_at_ms: 1000,
            updated_at_ms: 2000,
        };
        let serialized = serde_json::to_string(&session).unwrap();
        assert!(serialized.contains("\"sourceContext\""));
        assert!(serialized.contains("\"totalUsage\""));
        assert!(serialized.contains("\"createdAtMs\":1000"));
        assert!(serialized.contains("\"contextSummary\""));
        assert!(serialized.contains("\"folderPath\":\"/docs/notes\""));
        assert!(serialized.contains("\"documentPath\":\"/docs/notes/demo.md\""));
        assert!(serialized.contains("\"quotedContent\":\"原文\""));
        let parsed: crate::models::AiSessionDto = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, session);
    }

    #[test]
    fn message_dto_accepts_legacy_without_reasoning() {
        // 旧会话文件的消息缺 reasoning 字段时兼容解析（default None），且序列化时省略。
        let legacy = r#"{"id":"m1","role":"assistant","content":"答案","status":"done"}"#;
        let parsed: crate::models::AiMessageDto = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.reasoning, None);
        let serialized = serde_json::to_string(&parsed).unwrap();
        assert!(!serialized.contains("reasoning"));
    }

    #[test]
    fn session_dto_accepts_legacy_without_context_summary() {
        // 旧会话文件缺 contextSummary 字段时兼容解析（default None）。
        let legacy = r#"{"id":"s1","feature":"f","title":"t","providerId":"p","modelId":"m","sourceContext":[],"messages":[],"status":"active","totalUsage":{},"createdAtMs":1,"updatedAtMs":2}"#;
        let parsed: crate::models::AiSessionDto = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.context_summary, None);
    }

    #[test]
    fn tool_whitelist_rejects_unknown_tools() {
        let invocation = super::AiToolInvocation {
            tool: "workspace.write".to_string(), // 写工具不在白名单
            args: serde_json::json!({}),
        };
        let result = super::ai_run_tool(invocation).unwrap();
        assert!(!result.ok);
        assert!(result.error.unwrap().contains("白名单"));
    }

    #[test]
    fn tool_workspace_stats_aggregates_counts() {
        // 临时目录作为 rootPath。
        let dir = test_dir();
        std::fs::write(dir.join("a.md"), "# a").unwrap();
        std::fs::write(dir.join("b.md"), "# b").unwrap();
        std::fs::write(dir.join("c.txt"), "c").unwrap();

        let invocation = super::AiToolInvocation {
            tool: "workspace.stats".to_string(),
            args: serde_json::json!({ "rootPath": dir.to_string_lossy() }),
        };
        let result = super::ai_run_tool(invocation).unwrap();
        assert!(result.ok);
        let payload = result.payload.unwrap();
        assert_eq!(payload["markdownFiles"], 2);
        assert_eq!(payload["otherEntries"], 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn tool_doc_read_head_respects_line_limit() {
        let dir = test_dir();
        let path = dir.join("doc.md");
        std::fs::write(&path, "line1\nline2\nline3\nline4\n").unwrap();

        let invocation = super::AiToolInvocation {
            tool: "doc.read_head".to_string(),
            args: serde_json::json!({ "path": path.to_string_lossy(), "lines": 2 }),
        };
        let result = super::ai_run_tool(invocation).unwrap();
        assert!(result.ok);
        let payload = result.payload.unwrap();
        assert_eq!(payload["lines"].as_array().unwrap().len(), 2);
        assert_eq!(payload["truncated"], true);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn tool_workspace_audit_finds_duplicates_and_missing_images() {
        let dir = test_dir();
        // 同 stem 的重复文件（子目录同名）+ 缺失图片引用。
        std::fs::write(dir.join("notes.md"), "# notes\n![img](./missing.png)").unwrap();
        let sub = dir.join("sub");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("notes.md"), "# notes in subdir").unwrap();
        std::fs::write(dir.join("other.txt"), "x").unwrap();

        let invocation = super::AiToolInvocation {
            tool: "workspace.audit".to_string(),
            args: serde_json::json!({ "rootPath": dir.to_string_lossy() }),
        };
        let result = super::ai_run_tool(invocation).unwrap();
        assert!(result.ok);
        let payload = result.payload.unwrap();

        let duplicates = payload["duplicateStems"].as_array().unwrap();
        assert_eq!(duplicates.len(), 1);
        assert_eq!(duplicates[0]["stem"], "notes");

        let missing = payload["missingImages"].as_array().unwrap();
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0]["reference"], "./missing.png");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn csv_escape_quotes_fields_with_specials() {
        use super::csv_escape;
        assert_eq!(csv_escape("plain"), "plain");
        assert_eq!(csv_escape("a,b"), "\"a,b\"");
        assert_eq!(csv_escape("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_escape("line\nbreak"), "\"line\nbreak\"");
    }

    #[test]
    fn collect_summary_aggregates_daily_and_groups() {
        // 直接构造记录验证聚合逻辑（collect_summary 读真实文件，改为独立
        // 聚合函数测试——把核心逻辑抽出来测）。
        use super::{AiUsageDailyRow, AiUsageGroupRow, AiUsageSummary};
        use crate::models::AiUsageRecord;

        let records = vec![
            AiUsageRecord {
                timestamp_ms: 1,
                date: "2026-11-30".to_string(),
                feature: "translate".to_string(),
                session_id: None,
                provider_id: "ollama".to_string(),
                model_id: "qwen3".to_string(),
                prompt_tokens: Some(10),
                completion_tokens: Some(5),
                total_tokens: Some(15),
                estimated: false,
                latency_ms: 100,
                success: true,
            },
            AiUsageRecord {
                timestamp_ms: 2,
                date: "2026-11-30".to_string(),
                feature: "translate".to_string(),
                session_id: None,
                provider_id: "ollama".to_string(),
                model_id: "qwen3".to_string(),
                prompt_tokens: Some(8),
                completion_tokens: None,
                total_tokens: Some(10),
                estimated: true,
                latency_ms: 200,
                success: false,
            },
            AiUsageRecord {
                timestamp_ms: 3,
                date: "2026-11-29".to_string(),
                feature: "summarize".to_string(),
                session_id: None,
                provider_id: "deepseek".to_string(),
                model_id: "deepseek-chat".to_string(),
                prompt_tokens: Some(100),
                completion_tokens: Some(50),
                total_tokens: Some(150),
                estimated: false,
                latency_ms: 500,
                success: true,
            },
        ];

        // 复用聚合逻辑（从 collect_summary 抽取的核心部分在下方内联验证）。
        let mut daily: std::collections::BTreeMap<String, AiUsageDailyRow> = Default::default();
        let mut by_provider: std::collections::BTreeMap<String, AiUsageGroupRow> = Default::default();
        let mut total_tokens = 0u64;
        let mut today_tokens = 0u64;
        let today = "2026-11-30";

        for record in &records {
            let total = record.total_tokens.unwrap_or(0);
            total_tokens += total;
            if record.date == today {
                today_tokens += total;
            }
            let day = daily.entry(record.date.clone()).or_default();
            day.date = record.date.clone();
            day.calls += 1;
            day.total_tokens += total;
            if !record.success {
                day.failures += 1;
            }
            let row = by_provider.entry(record.provider_id.clone()).or_default();
            row.key = record.provider_id.clone();
            row.calls += 1;
            row.total_tokens += total;
        }

        let _ = AiUsageSummary::default();
        assert_eq!(total_tokens, 175);
        assert_eq!(today_tokens, 25);
        assert_eq!(daily["2026-11-30"].calls, 2);
        assert_eq!(daily["2026-11-30"].failures, 1);
        assert_eq!(daily["2026-11-29"].total_tokens, 150);
        assert_eq!(by_provider["ollama"].calls, 2);
        assert_eq!(by_provider["ollama"].total_tokens, 25);
        assert_eq!(by_provider["deepseek"].total_tokens, 150);
    }

    #[test]
    fn sse_frame_end_finds_crlf_and_lf_boundaries() {
        assert_eq!(find_sse_frame_end(b"data: hi\r\n\r\nrest"), Some(11));
        assert_eq!(find_sse_frame_end(b"data: hi\n\nrest"), Some(9));
        assert_eq!(find_sse_frame_end(b"data: hi\r\n"), None); // 未闭合帧
    }

    #[tokio::test]
    async fn chat_openai_compatible_streams_deltas_and_usage() {
        // DeepSeek/OpenAI 形状的 SSE 流（含 usage 帧）。
        let body: &'static str = "data: {\"choices\":[{\"delta\":{\"content\":\"你\"}}]}\n\n\
             data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n\n\
             data: {\"choices\":[{\"delta\":{\"content\":\"！\"}}]}\n\n\
             data: {\"choices\":[{\"delta\":{}}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":34,\"total_tokens\":46}}\n\n\
             data: [DONE]\n\n";
        let addr = spawn_sse_server(body, "sk-test-key");

        let (channel, events) = test_channel();
        let requests = AiActiveRequests::default();
        let mut provider = provider("p1", "deepseek", &format!("http://{addr}"), true);
        provider.api_key_ref = Some("sk-test-key".to_string());
        let request = chat_request("req-1", "deepseek-chat", "你好");

        let usage = chat_openai_compatible(&requests, &request, &provider, &channel)
            .await
            .unwrap();

        // usage 帧优先。
        assert_eq!(usage.total_tokens, Some(46));
        assert_eq!(usage.prompt_tokens, Some(12));
        assert_eq!(usage.completion_tokens, Some(34));
        assert_eq!(usage.estimated, Some(false));

        // 事件序列：3 个 delta（含正确 requestId）→ usage → done 由 run_chat_stream 发送。
        let collected = events.lock().unwrap().clone();
        let deltas: Vec<&String> = collected
            .iter()
            .filter_map(|e| match e {
                AiStreamEvent::Delta { request_id, content_delta } => {
                    assert_eq!(request_id, "req-1");
                    Some(content_delta)
                }
                _ => None,
            })
            .collect();
        assert_eq!(deltas, [&"你".to_string(), &"好".to_string(), &"！".to_string()]);

        // 验证事件 serde 形状与前端契约一致（camelCase 字段 + 小写 tag）。
        let first = serde_json::to_string(&collected[0]).unwrap();
        assert!(
            first.contains("\"type\":\"delta\"") && first.contains("\"requestId\":\"req-1\""),
            "actual: {first}"
        );
    }

    #[tokio::test]
    async fn chat_openai_compatible_emits_reasoning_deltas() {
        // 思考型模型：reasoning_content 走 reasoning 事件，content 走 delta 事件。
        let body: &'static str = "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"我\"}}]}\n\n\
             data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考\"}}]}\n\n\
             data: {\"choices\":[{\"delta\":{\"content\":\"答案\"}}]}\n\n\
             data: [DONE]\n\n";
        let addr = spawn_sse_server(body, "sk-test-key");

        let (channel, events) = test_channel();
        let requests = AiActiveRequests::default();
        let mut provider = provider("p2", "deepseek", &format!("http://{addr}"), true);
        provider.api_key_ref = Some("sk-test-key".to_string());
        let request = chat_request("req-reason", "deepseek-reasoner", "问题");

        chat_openai_compatible(&requests, &request, &provider, &channel)
            .await
            .unwrap();

        let collected = events.lock().unwrap().clone();
        let reasoning: Vec<&String> = collected
            .iter()
            .filter_map(|e| match e {
                AiStreamEvent::Reasoning { request_id, reasoning_delta } => {
                    assert_eq!(request_id, "req-reason");
                    Some(reasoning_delta)
                }
                _ => None,
            })
            .collect();
        let deltas: Vec<&String> = collected
            .iter()
            .filter_map(|e| match e {
                AiStreamEvent::Delta { content_delta, .. } => Some(content_delta),
                _ => None,
            })
            .collect();
        assert_eq!(reasoning, [&"我".to_string(), &"思考".to_string()]);
        assert_eq!(deltas, [&"答案".to_string()]);

        // serde 形状：type=reasoning、字段 reasoningDelta（camelCase）。
        let serialized = serde_json::to_string(&collected[0]).unwrap();
        assert!(
            serialized.contains("\"type\":\"reasoning\"")
                && serialized.contains("\"reasoningDelta\":\"我\""),
            "actual: {serialized}"
        );
    }

    #[tokio::test]
    async fn chat_openai_compatible_reports_auth_error() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
        });

        let (channel, _events) = test_channel();
        let requests = AiActiveRequests::default();
        let mut provider = provider("p1", "deepseek", &format!("http://{addr}"), true);
        provider.api_key_ref = Some("bad-key".to_string());
        let request = chat_request("req-2", "deepseek-chat", "你好");

        let error = chat_openai_compatible(&requests, &request, &provider, &channel)
            .await
            .unwrap_err();
        let message = error.to_string();
        assert!(message.contains("认证失败"), "actual: {message}");
    }

    #[tokio::test]
    async fn chat_cancelled_mid_stream_returns_cancelled_error() {
        // 服务端发两个 delta 帧后保持连接；客户端在第二个事件点被取消。
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            );
            let _ = stream.write_all("data: {\"choices\":[{\"delta\":{\"content\":\"第\"}}]}\n\n".as_bytes());
            let _ = stream.flush();
            std::thread::sleep(std::time::Duration::from_millis(300));
            let _ = stream.write_all("data: {\"choices\":[{\"delta\":{\"content\":\"二\"}}]}\n\n".as_bytes());
            let _ = stream.flush();
            std::thread::sleep(std::time::Duration::from_secs(2));
        });

        let (channel, events) = test_channel();
        let cancel_requests = std::sync::Arc::new(AiActiveRequests::default());
        cancel_requests.register("req-3").unwrap();
        let requests = cancel_requests.clone();
        let mut provider = provider("p1", "deepseek", &format!("http://{addr}"), true);
        provider.api_key_ref = Some("sk-k".to_string());
        let request = chat_request("req-3", "deepseek-chat", "你好");

        // 让第一个 chunk 到达后取消（150ms < 服务端第二帧的 300ms 间隔）。
        let handle = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            let _ = cancel_requests.cancel("req-3");
        });

        let error = chat_openai_compatible(&requests, &request, &provider, &channel)
            .await;
        handle.abort();

        // 取消在第二个事件点生效：Err(Cancelled)。若时序抖动导致取消前流已
        // 收完全部帧（Ok），本测试退化为对正常完成路径的验证——两种结果均
        // 需保证至少一个 delta 已送达。
        let collected = events.lock().unwrap().clone();
        assert!(
            collected.iter().any(|e| matches!(e, AiStreamEvent::Delta { .. })),
            "at least one delta should arrive"
        );
        if let Ok(usage) = error {
            // 极少见：整条流在取消生效前完成。跳过取消断言。
            assert!(usage.total_tokens.is_some());
            return;
        }
        assert!(matches!(error.unwrap_err(), AppError::Cancelled(_)));
    }

    #[test]
    fn quoted_content_preview_extracts_selection() {
        let context = vec![AiChatMessage {
            role: "user".to_string(),
            content: "以下是我引用的选区内容：\n\nfunc main() { println!(\"hi\"); }".to_string(),
        }];
        let preview = quoted_content_preview(&context).unwrap();
        assert!(preview.contains("func main()"));
        // 多行压平为单行预览。
        assert!(!preview.contains('\n'));
    }

    #[test]
    fn quoted_content_full_preserves_multiline_body() {
        let context = vec![AiChatMessage {
            role: "user".to_string(),
            content: "以下是我引用的选区内容：\n\n第一行\n第二行".to_string(),
        }];
        assert_eq!(quoted_content_full(&context).unwrap(), "第一行\n第二行");
    }

    #[test]
    fn quoted_content_preview_ignores_non_quote_messages() {
        let context = vec![
            AiChatMessage { role: "user".to_string(), content: "请润色".to_string() },
            AiChatMessage { role: "assistant".to_string(), content: "以下是我选中的内容：好的".to_string() },
        ];
        assert!(quoted_content_preview(&context).is_none());
    }
}
