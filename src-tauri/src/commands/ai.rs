use crate::error::AppError;
use crate::models::{
    AiChatRequest, AiChatResult, AiChatStatus, AiConfigCheckResult, AiConfigFile, AiModelInfo,
    AiProviderConfig, AiProviderPreset, AiStreamEvent, AiUsage,
};
use crate::state::AiActiveRequests;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};
use tokio::time::sleep;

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

    if preset.requires_api_key && provider.api_key_ref.is_none() {
        // 远程 Provider 在配置 API Key 前允许保存草稿，但启用前必须有 Key 引用。
        if provider.enabled {
            return Err(AppError::validation(format!(
                "Provider「{}」已启用但缺少 API Key 引用（apiKeyRef）",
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

/// `ai_list_models`：模型发现（P0 骨架返回空列表占位；
/// 步骤 5 实现 Ollama `/api/tags` 与 OpenAI-compatible `/v1/models` 两种解析）。
#[tauri::command]
pub fn ai_list_models(provider_id: String, base_url: Option<String>) -> Result<Vec<AiModelInfo>, AppError> {
    if provider_id.is_empty() {
        return Err(AppError::validation("providerId 不能为空"));
    }
    // P0 骨架占位：真实实现需要 baseUrl 与网络层（步骤 5）。
    let _ = base_url;
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::{
        ai_config_path, ai_list_models, ai_provider_presets, validate_ai_config,
        validate_provider,
    };
    use crate::error::AppError;
    use crate::models::{
        AiAdvancedParams, AiConfigFile, AiGlobalConfig, AiProviderConfig, AiProviderProtocol,
    };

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

    #[test]
    fn list_models_rejects_empty_provider_id() {
        let error = ai_list_models(String::new(), None).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn list_models_returns_empty_placeholder_for_valid_provider() {
        let models =
            ai_list_models("ollama".to_string(), Some("http://localhost:11434".to_string()))
                .unwrap();
        assert!(models.is_empty());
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
}
