//! 本机配置：读写 `%APPDATA%\SmartPets\config.json`。
//!
//! 只碰自己的配置目录，不读用户文档、不联网。

use serde_json::Value;
use std::path::PathBuf;

/// 统一数据目录：配置与健康缓存共用，避免 macOS 上落到相对路径
pub fn data_dir() -> PathBuf {
    if let Ok(base) = std::env::var("APPDATA") {
        return PathBuf::from(base).join("SmartPets");
    }
    std::env::var("HOME")
        .map(|h| PathBuf::from(h).join(".config").join("SmartPets"))
        .unwrap_or_else(|_| PathBuf::from(".").join("SmartPets"))
}

fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

pub fn load() -> Option<Value> {
    let text = std::fs::read_to_string(config_path()).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn save(value: &Value) -> Result<(), String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("config.json.tmp");
    let body = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, config_path()).map_err(|e| e.to_string())
}
