use crate::error::AppError;
use crate::models::{
    AiChatRequest, AiChatResult, AiChatStatus, AiConfigCheckResult, AiConfigFile, AiModelInfo,
    AiProviderConfig, AiProviderPreset, AiStreamEvent, AiUsage,
};
use crate::state::AiActiveRequests;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};
use tokio::time::sleep;

/// 模型列表拉取超时。
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

static AI_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// AI 域 HTTP 客户端（与 image.rs 的客户端独立，避免超时/UA 互相影响）。
fn ai_http_client() -> Result<reqwest::Client, AppError> {
    if let Some(client) = AI_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .user_agent("MDWriter/1.2")
        .build()
        .map_err(|error| AppError::Network(format!("创建 AI 客户端失败: {error}")))?;
    let _ = AI_HTTP_CLIENT.set(client);
    AI_HTTP_CLIENT
        .get()
        .cloned()
        .ok_or_else(|| AppError::Network("AI 客户端初始化失败".to_string()))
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

/// 校验完整 AI 配置文件。
fn validate_ai_config(config: &AiConfigFile) -> Result<(), AppError> {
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
    let config: AiConfigFile = serde_json::from_str(&content)
        .map_err(|error| AppError::Validation(format!("AI 配置文件结构无效: {error}")))?;
    Ok(config)
}

/// Tauri 命令：写入 AI 配置（先整体校验再原子写）。
#[tauri::command]
pub fn write_ai_config(config: AiConfigFile) -> Result<AiConfigFile, AppError> {
    validate_ai_config(&config)?;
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


/// `ai_chat`：流式对话（P0 骨架为 mock 流，验证 Channel 通道与取消链路；
/// 步骤 5 起接入真实 Provider/HTTP 流式）。
/// 流事件经 `Channel` 逐条推送：delta → usage → done；前端「停止」触发
/// `ai_cancel_chat` 后，循环在下一次发送前退出并回 `Cancelled` 状态。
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

    // mock 流：分 4 段发送增量，每段之间检查取消位。
    let mock_chunks = ["你好", "，这是 ", "AI 骨架", " 的 mock 流式回复。"];
    let mut usage = AiUsage {
        prompt_tokens: None,
        completion_tokens: None,
        total_tokens: None,
        estimated: Some(true),
    };

    for chunk in mock_chunks {
        if requests.is_cancelled(&request.request_id)? {
            requests.unregister(&request.request_id)?;
            return Ok(AiChatResult {
                request_id: request.request_id,
                status: AiChatStatus::Cancelled,
                usage: Some(usage),
            });
        }
        on_event
            .send(AiStreamEvent::Delta {
                request_id: request.request_id.clone(),
                content_delta: chunk.to_string(),
            })
            .map_err(|error| AppError::Native(error.to_string()))?;
        sleep(Duration::from_millis(120)).await;
    }

    usage.prompt_tokens = Some(24);
    usage.completion_tokens = Some(18);
    usage.total_tokens = Some(42);
    on_event
        .send(AiStreamEvent::Usage {
            request_id: request.request_id.clone(),
            usage: usage.clone(),
        })
        .map_err(|error| AppError::Native(error.to_string()))?;
    on_event
        .send(AiStreamEvent::Done {
            request_id: request.request_id.clone(),
        })
        .map_err(|error| AppError::Native(error.to_string()))?;

    requests.unregister(&request.request_id)?;
    Ok(AiChatResult {
        request_id: request.request_id,
        status: AiChatStatus::Completed,
        usage: Some(usage),
    })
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
/// 成功后写 `model-cache.json`（缓存初值，供运行时 stale-while-revalidate 复用）。
#[tauri::command]
pub async fn ai_list_models(
    provider_id: String,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<AiModelInfo>, AppError> {
    ai_list_models_with_key(provider_id, base_url, api_key).await
}

/// 模型发现核心逻辑（带可选 Key），供命令与配置期（传入已保存的 Key）共用。
pub async fn ai_list_models_with_key(
    provider_id: String,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<AiModelInfo>, AppError> {
    if provider_id.is_empty() {
        return Err(AppError::validation("providerId 不能为空"));
    }

    let preset = find_preset(&provider_id)
        .ok_or_else(|| AppError::validation(format!("未知 Provider 预设: {provider_id}")))?;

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
        .map_err(|error| AppError::Network(format!("Ollama 模型列表请求失败: {error}")))?;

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
        .map_err(|error| AppError::Network(format!("模型列表请求失败: {error}")))?;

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
        ai_config_path, ai_provider_presets, list_openai_compatible_models, list_ollama_models,
        validate_ai_config, validate_provider, AiModelCache, AiModelCacheEntry,
    };
    use crate::error::AppError;
    use crate::models::{
        AiAdvancedParams, AiConfigFile, AiGlobalConfig, AiModelInfo, AiProviderConfig,
        AiProviderProtocol,
    };
    use std::fs;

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
    fn ai_config_accepts_partial_advanced_params() {
        // 旧版本/手编配置缺字段时应能解析（default 兜底）。
        let legacy = r#"{"configVersion":1,"global":{},"providers":[{"id":"p1","presetId":"ollama","name":"n","baseUrl":"http://localhost:11434","enabled":true,"advanced":{}}]}"#;
        let parsed: AiConfigFile = serde_json::from_str(legacy).unwrap();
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
        let session = crate::models::AiSessionDto {            id: "s1".to_string(),
            feature: "selectionRewrite".to_string(),
            title: "选区改写".to_string(),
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
            created_at_ms: 1000,
            updated_at_ms: 2000,
        };
        let serialized = serde_json::to_string(&session).unwrap();
        assert!(serialized.contains("\"sourceContext\""));
        assert!(serialized.contains("\"totalUsage\""));
        assert!(serialized.contains("\"createdAtMs\":1000"));
        let parsed: crate::models::AiSessionDto = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, session);
    }
}
