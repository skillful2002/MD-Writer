use serde::ser::{SerializeStruct, Serializer};
use thiserror::Error;

#[derive(Debug, Error)]
#[allow(dead_code)] // P0 骨架阶段部分变体暂未被构造；步骤 5 起接入真实网络流后移除
pub enum AppError {
    #[error("{0}")]
    Validation(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    Io(String),
    #[error("{0}")]
    Watcher(String),
    #[error("{0}")]
    Network(String),
    #[error("{0}")]
    Timeout(String),
    #[error("{0}")]
    Cancelled(String),
    #[error("{0}")]
    Native(String),
}

impl AppError {
    pub fn validation(message: impl Into<String>) -> Self {
        Self::Validation(message.into())
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict(message.into())
    }

    #[allow(dead_code)] // P0 骨架阶段暂未被调用；步骤 5 起接入真实网络流后移除
    pub fn timeout(message: impl Into<String>) -> Self {
        Self::Timeout(message.into())
    }

    #[allow(dead_code)] // P0 骨架阶段暂未被调用；步骤 5 起接入真实网络流后移除
    pub fn cancelled(message: impl Into<String>) -> Self {
        Self::Cancelled(message.into())
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::Validation(_) => "validation_error",
            Self::Conflict(_) => "document_conflict",
            Self::Io(_) => "io_error",
            Self::Watcher(_) => "watcher_error",
            Self::Network(_) => "network_error",
            Self::Timeout(_) => "timeout_error",
            Self::Cancelled(_) => "cancelled",
            Self::Native(_) => "native_error",
        }
    }
}

impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("code", self.code())?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value.to_string())
    }
}

impl From<notify::Error> for AppError {
    fn from(value: notify::Error) -> Self {
        Self::Watcher(value.to_string())
    }
}

impl From<reqwest::Error> for AppError {
    fn from(value: reqwest::Error) -> Self {
        Self::Network(value.to_string())
    }
}

impl From<tauri::Error> for AppError {
    fn from(value: tauri::Error) -> Self {
        Self::Native(value.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::AppError;

    #[test]
    fn serializes_structured_error_payload() {
        let value = serde_json::to_value(AppError::conflict("conflict")).unwrap();

        assert_eq!(value["code"], "document_conflict");
        assert_eq!(value["message"], "conflict");
    }

    #[test]
    fn serializes_timeout_and_cancelled_codes() {
        let timeout = serde_json::to_value(AppError::timeout("request exceeded 30000ms")).unwrap();
        assert_eq!(timeout["code"], "timeout_error");

        let cancelled = serde_json::to_value(AppError::cancelled("user stopped")).unwrap();
        assert_eq!(cancelled["code"], "cancelled");
    }
}
