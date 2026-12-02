//! 健康数据模型（自写，不依赖任何上游代码）。
//!
//! 只做三件事：把外部送来的指标收敛成一个快照、判断数据新鲜度、读写本地缓存。

pub mod receiver;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

/// 最新快照常驻内存：面板收到事件后立刻能读到，不必等磁盘节流窗口
#[derive(Default)]
pub struct HealthState {
    pub latest: Mutex<Option<Snapshot>>,
}

/// 超过这个分钟数就认为数据不新鲜，界面要显性标黄。
pub const FRESH_WINDOW_MINUTES: i64 = 120;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Snapshot {
    pub source: String,
    pub updated_at_epoch: i64,
    pub steps: u32,
    pub sleep_minutes: u32,
    pub sleep_deep_minutes: u32,
    pub sleep_core_minutes: u32,
    pub sleep_rem_minutes: u32,
    pub resting_heart_rate: Option<u32>,
    pub heart_rate_avg: Option<u32>,
    pub hrv: Option<u32>,
    pub oxygen_saturation: Option<f32>,
    pub respiratory_rate: Option<f32>,
    pub active_energy: Option<f32>,
    pub exercise_minutes: u32,
    pub stand_hours: u32,
    pub stress: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotView {
    #[serde(flatten)]
    pub data: Snapshot,
    pub stale: bool,
    /// None 表示从没收到过数据，界面上不该显示"很久以前"这类假时间。
    pub stale_minutes: Option<i64>,
}

impl Snapshot {
    /// 按当前时间算新鲜度；`now` 传秒级时间戳，方便测试。
    pub fn with_freshness(self, now_epoch: i64) -> SnapshotView {
        let minutes = if self.updated_at_epoch <= 0 {
            None
        } else {
            Some(((now_epoch - self.updated_at_epoch) / 60).max(0))
        };
        SnapshotView {
            stale: minutes.map_or(true, |m| m > FRESH_WINDOW_MINUTES),
            stale_minutes: minutes,
            data: self,
        }
    }
}

pub fn data_dir() -> PathBuf {
    // 与配置共用同一目录；macOS 上不再回退到相对路径 ./SmartPets
    crate::config::data_dir()
}

pub fn cache_path() -> PathBuf {
    data_dir().join("health-cache.json")
}

pub fn read_cache() -> Snapshot {
    if let Ok(text) = std::fs::read_to_string(cache_path()) {
        if let Ok(snap) = serde_json::from_str(&text) {
            return snap;
        }
    }
    // 兼容旧版 Windows：缓存曾写到 %LOCALAPPDATA%\SmartPets
    if let Ok(base) = std::env::var("LOCALAPPDATA") {
        let legacy = PathBuf::from(base).join("SmartPets").join("health-cache.json");
        if let Ok(text) = std::fs::read_to_string(legacy) {
            if let Ok(snap) = serde_json::from_str(&text) {
                return snap;
            }
        }
    }
    // 兼容旧版 macOS：缓存曾写到启动目录下的 ./SmartPets
    let legacy = PathBuf::from(".").join("SmartPets").join("health-cache.json");
    if let Ok(text) = std::fs::read_to_string(legacy) {
        if let Ok(snap) = serde_json::from_str(&text) {
            return snap;
        }
    }
    Snapshot::default()
}

pub fn write_cache(snap: &Snapshot) -> std::io::Result<()> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join("health-cache.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(snap)?)?;
    std::fs::rename(tmp, cache_path())
}

pub fn now_epoch() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_when_recent() {
        let s = Snapshot { updated_at_epoch: 1_000, ..Default::default() };
        assert!(!s.with_freshness(1_000 + 60 * 30).stale);
    }

    #[test]
    fn stale_after_window() {
        let s = Snapshot { updated_at_epoch: 1_000, ..Default::default() };
        let v = s.with_freshness(1_000 + 60 * (FRESH_WINDOW_MINUTES + 5));
        assert!(v.stale);
        assert_eq!(v.stale_minutes, Some(FRESH_WINDOW_MINUTES + 5));
    }

    #[test]
    fn missing_timestamp_is_stale() {
        let s = Snapshot::default();
        let v = s.with_freshness(now_epoch());
        assert!(v.stale);
        assert_eq!(v.stale_minutes, None);
    }
}
