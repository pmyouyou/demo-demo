/**
 * 提醒接线层：把 insight.ts 的纯函数接到本机快照与气泡展示上。
 *
 * 信号边界（v0.0.21）：键盘全局钩子尚未接入，keysPerMin 恒为 0；
 * 连续工作/离屏用步数是否变化做粗粒度推断，站立来自健康快照。
 * 这些限制会在设置页明示，不假装拿到了没有的信号。
 */
import { getConfig, getSnapshot, type SnapshotView } from "./healthData";
import {
  BUBBLE_MS,
  decide,
  gate,
  type GateState,
  type RemindKind,
  type Signals,
} from "./health/insight";

const STORAGE_KEY = "smartpets.remind.gate";
const CHECK_MS = 60_000;
const WATER_FULL_MIN = 120;

type Sink = (line: string, kind: RemindKind) => void;

interface PersistedState extends GateState {
  date: string;
  waterAt: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function freshState(): PersistedState {
  return { date: today(), lastFiredAt: {}, firedToday: 0, ignoredStreak: 0, waterAt: Date.now() };
}

function loadState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshState();
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (parsed.date !== today()) return freshState();
    return {
      date: today(),
      lastFiredAt: parsed.lastFiredAt ?? {},
      firedToday: parsed.firedToday ?? 0,
      ignoredStreak: parsed.ignoredStreak ?? 0,
      waterAt: parsed.waterAt ?? Date.now(),
    };
  } catch {
    return freshState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 隐私模式下 localStorage 不可用，提醒仍可工作，只是不跨天累计 */
  }
}

function hourOf(value: string, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  return m ? Number(m[1]) + Number(m[2]) / 60 : fallback;
}

let state = freshState();
let lastSteps: number | null = null;
let lastStepAt = Date.now();
let workStart = Date.now();
let started = false;

function collectSignals(snap: SnapshotView | null, now: number): Signals {
  if (snap?.steps !== undefined) {
    if (lastSteps === null) {
      lastSteps = snap.steps;
      lastStepAt = now;
      workStart = now;
    } else if (snap.steps > lastSteps + 20) {
      // 步数明显增加：视为起身活动过，重置连续工作与离屏计时
      lastSteps = snap.steps;
      lastStepAt = now;
      workStart = now;
    }
  }

  const d = new Date(now);
  const hour = d.getHours() + d.getMinutes() / 60;
  const expectedStand = clamp(hour - 8, 0, 10);
  const standHours = snap?.standHours ?? expectedStand;
  const restHr = snap?.restingHeartRate ?? null;
  const avgHr = snap?.heartRateAvg ?? null;
  const sleepMin = snap?.sleepMinutes;

  return {
    keysPerMin: 0,
    continuousWorkMin: clamp((now - workStart) / 60_000, 0, 240),
    sittingMin: clamp((expectedStand - standHours) * 60, 0, 240),
    screenMin: clamp((now - lastStepAt) / 60_000, 0, 240),
    hrRiseBpm: restHr !== null && avgHr !== null ? avgHr - restHr : 0,
    sinceWaterMin: clamp((now - state.waterAt) / 60_000, 0, 240),
    sleepDebtMin: sleepMin === undefined ? 0 : Math.max(0, 450 - sleepMin),
    contextSwitches: 0,
  };
}

async function flashStrip(kind: RemindKind) {
  try {
    const { emit } = await import("@tauri-apps/api/event");
    await emit("smartpets://reminder-flash", { kind });
  } catch {
    /* 浏览器预览无事件通道 */
  }
}

function playChime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.04, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    osc.onended = () => void ctx.close();
  } catch {
    /* 声音失败不影响气泡 */
  }
}

function tick(sink: Sink) {
  const cfg = getConfig();
  const now = Date.now();
  const signals = collectSignals(getSnapshot(), now);
  const decision = decide(signals);
  if (!decision.fire || !cfg.remind.enabled[decision.kind]) return;

  const d = new Date(now);
  const allowed = gate(decision.kind, now, d.getHours() + d.getMinutes() / 60, state, {
    quietStart: hourOf(cfg.remind.quietStart, 22.5),
    quietEnd: hourOf(cfg.remind.quietEnd, 7),
    dailyCap: clamp(cfg.remind.dailyCap, 1, 20),
  });
  if (!allowed.allow) return;

  state.lastFiredAt[decision.kind] = now;
  state.firedToday += 1;
  saveState();

  if (cfg.remind.strength === "strip-only") {
    void flashStrip(decision.kind);
    return;
  }
  sink(decision.line, decision.kind);
  if (cfg.remind.strength === "bubble-sound") playChime();
}

/** 启动提醒循环；重复调用只会生效一次 */
export function startReminders(sink: Sink) {
  if (started) return;
  started = true;
  state = loadState();
  lastSteps = getSnapshot()?.steps ?? null;
  window.setInterval(() => tick(sink), CHECK_MS);
  window.setTimeout(() => tick(sink), 8_000);
}

/** 用户点了气泡上的确认：清掉忽略计数；喝水同时重置计时 */
export function ackReminder(kind: RemindKind) {
  state.ignoredStreak = 0;
  if (kind === "water") state.waterAt = Date.now();
  saveState();
}

/** 气泡自然消失视为忽略，连续三次后当天不再提醒 */
export function ignoreReminder() {
  state.ignoredStreak += 1;
  saveState();
}

/** 给模块卡片读的当日提醒统计，直接读 localStorage，跨窗口一致 */
export function readReminderSummary(): { firedToday: number; waterAt: number } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { firedToday: 0, waterAt: Date.now() };
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      firedToday: parsed.date === today() ? parsed.firedToday ?? 0 : 0,
      waterAt: parsed.waterAt ?? Date.now(),
    };
  } catch {
    return { firedToday: 0, waterAt: Date.now() };
  }
}

export { BUBBLE_MS, WATER_FULL_MIN };
