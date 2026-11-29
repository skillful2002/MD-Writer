use crate::error::AppError;
use crate::models::{
    AiChatRequest, AiChatResult, AiChatStatus, AiConfigCheckResult, AiModelInfo, AiStreamEvent,
    AiUsage,
};
use crate::state::AiActiveRequests;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};
use tokio::time::sleep;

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
    use super::ai_list_models;
    use crate::error::AppError;

    #[test]
    fn list_models_rejects_empty_provider_id() {
        let error = ai_list_models(String::new(), None).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[test]
    fn list_models_returns_empty_placeholder_for_valid_provider() {
        let models = ai_list_models("ollama".to_string(), Some("http://localhost:11434".to_string())).unwrap();
        assert!(models.is_empty());
    }
}
