/**
 * 健康数据层：只负责"拿到数据、通知订阅者"，不碰任何 DOM。
 *
 * 数据来自本机 health-cache.json（由接收端或本机快照写入）。
 * 宠物浮窗与指标面板是两个独立窗口，各自调用 `startPolling()`，
 * 各自维护一份只读快照与配置——互不依赖，任一窗口被关掉不影响另一个。
 */
import { FIELD_KEYS, normalize, type AppConfig, type FieldKey } from "./config/schema";

export interface SnapshotView {
  steps?: number;
  sleepMinutes?: number;
  restingHeartRate?: number | null;
  heartRateAvg?: number | null;
  standHours?: number;
  /** 活动能量，千卡 */
  activeEnergy?: number | null;
  /** 锻炼分钟 */
  exerciseMinutes?: number;
  hrv?: number | null;
  oxygenSaturation?: number | null;
  stress?: number | null;
  updatedAtEpoch?: number;
  stale?: boolean;
  staleMinutes?: number | null;
  source?: string;
}

export const CHIPS = FIELD_KEYS;
export type Chip = FieldKey;

/** 最近一次快照：宠物行为要用它决定"今天累不累" */
let latest: SnapshotView | null = null;
let config: AppConfig = normalize(null);

const watchers = new Set<(snap: SnapshotView, visible: Chip[]) => void>();
const configWatchers = new Set<(cfg: AppConfig) => void>();

export function getSnapshot(): SnapshotView | null {
  return latest;
}

export function getConfig(): AppConfig {
  return config;
}

/** 当前该显示哪些维度，顺序跟 FIELD_KEYS 一致 */
export function getVisibleChips(): Chip[] {
  return CHIPS.filter((k) => config.modules.healthFields[k]);
}

export function onSnapshot(fn: (snap: SnapshotView, visible: Chip[]) => void): () => void {
  watchers.add(fn);
  if (latest) fn(latest, getVisibleChips());
  return () => watchers.delete(fn);
}

export function onConfig(fn: (cfg: AppConfig) => void): () => void {
  configWatchers.add(fn);
  fn(config);
  return () => configWatchers.delete(fn);
}

function publish(snap: SnapshotView) {
  latest = snap;
  const visible = getVisibleChips();
  for (const fn of watchers) fn(snap, visible);
}

async function load() {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const [snap, raw] = await Promise.all([
      invoke<SnapshotView>("health_snapshot"),
      invoke<unknown>("load_config"),
    ]);
    config = normalize(raw);
    for (const fn of configWatchers) fn(config);
    publish(snap);
  } catch {
    // 浏览器里预览：给一份假数据，方便调外观
    if (!latest) {
      publish({ steps: 7180, sleepMinutes: 421, heartRateAvg: 68, standHours: 7, activeEnergy: 286, exerciseMinutes: 32 });
    }
  }
}

/** 拉一次并开始定时刷新；设置保存后立刻刷新 */
export function startPolling() {
  void load();
  setInterval(load, 30_000);

  import("@tauri-apps/api/event")
    .then(({ listen }) => {
      void listen("smartpets://config-changed", () => load());
      // 手机端刚上报就刷新，不必等下一轮轮询
      void listen("smartpets://health-updated", () => load());
    })
    .catch(() => {});
}
