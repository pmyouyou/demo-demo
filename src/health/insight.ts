/**
 * 提醒打分引擎（纯函数，无副作用，便于单测）。
 *
 * 设计原则：单一阈值一定会被无视；几条弱信号叠起来才构成"该动了"。
 * 所有输入都来自本机或健康快照，不发网络请求。
 */

export type RemindKind = "rest" | "water" | "focus";

export interface Signals {
  /** 近 10 分钟平均每分钟按键数 */
  keysPerMin: number;
  /** 连续输出时长（分钟，中间没有 ≥5 分钟离开） */
  continuousWorkMin: number;
  /** 距上次站立/走动（分钟） */
  sittingMin: number;
  /** 距上次离开屏幕 5 分钟以上（分钟） */
  screenMin: number;
  /** 近 30 分钟平均心率 − 静息心率，允许负值 */
  hrRiseBpm: number;
  /** 距上次确认喝水（分钟） */
  sinceWaterMin: number;
  /** 昨夜睡眠不足 7.5 小时的分钟数，0 表示够 */
  sleepDebtMin: number;
  /** 近 30 分钟切换窗口次数，用于判断是否被打断得太碎 */
  contextSwitches: number;
}

export interface RemindDecision {
  kind: RemindKind;
  score: number;
  /** 是否达到触发线 */
  fire: boolean;
  /** 给 UI 的一句话，不含任何病理判断 */
  line: string;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const ramp = (v: number, full: number) => clamp01(v / full);

/** 三类提醒各自的得分 */
export function scoreAll(s: Signals): Record<RemindKind, number> {
  const typing = ramp(s.keysPerMin, 220);
  const work = ramp(s.continuousWorkMin, 90);
  const sitting = ramp(s.sittingMin, 100);
  const screen = ramp(s.screenMin, 120);
  const hr = ramp(s.hrRiseBpm, 10);
  const water = ramp(s.sinceWaterMin, 120);
  const debt = ramp(s.sleepDebtMin, 90);
  const fragment = clamp01(s.contextSwitches / 12);

  return {
    rest: 0.3 * typing + 0.25 * work + 0.2 * sitting + 0.15 * screen + 0.1 * hr,
    water: 0.45 * water + 0.25 * screen + 0.2 * hr + 0.1 * debt,
    // 键盘计数尚未接入全局钩子时 typing 恒为 0；用久坐 + 连续工作补位，避免 focus 永远达不到阈值
    focus: 0.5 * work + 0.3 * (1 - fragment) + 0.2 * sitting,
  };
}

export const FIRE_THRESHOLD = 0.72;

const LINES: Record<RemindKind, string> = {
  rest: "连着敲了一阵了，起来走两步",
  water: "该喝口水了",
  focus: "窗口切得太碎，先专注二十分钟",
};

export function decide(s: Signals): RemindDecision {
  const scores = scoreAll(s);
  const kind = (Object.keys(scores) as RemindKind[]).reduce((a, b) =>
    scores[a] >= scores[b] ? a : b,
  );
  const score = scores[kind];
  return { kind, score, fire: score >= FIRE_THRESHOLD, line: LINES[kind] };
}

/** 频控：同类冷却 + 全天上限 + 免打扰 */
export interface GateState {
  lastFiredAt: Partial<Record<RemindKind, number>>;
  firedToday: number;
  ignoredStreak: number;
}

export interface GateResult {
  allow: boolean;
  reason?: "cooldown" | "daily-cap" | "quiet-hours" | "ignored-too-often";
}

export const COOLDOWN_MS = 45 * 60 * 1000;
export const DAILY_CAP = 6;
export const QUIET_START_HOUR = 22.5;
export const QUIET_END_HOUR = 7;

export interface GateOptions {
  /** 小数小时，例如 22:30 → 22.5 */
  quietStart?: number;
  quietEnd?: number;
  dailyCap?: number;
  cooldownMs?: number;
}

export function gate(
  kind: RemindKind,
  now: number,
  localHour: number,
  state: GateState,
  options: GateOptions = {},
): GateResult {
  const quietStart = options.quietStart ?? QUIET_START_HOUR;
  const quietEnd = options.quietEnd ?? QUIET_END_HOUR;
  const inQuiet = quietStart > quietEnd
    ? localHour >= quietStart || localHour < quietEnd
    : localHour >= quietStart && localHour < quietEnd;
  if (inQuiet) return { allow: false, reason: "quiet-hours" };
  if (state.ignoredStreak >= 3) return { allow: false, reason: "ignored-too-often" };
  if (state.firedToday >= (options.dailyCap ?? DAILY_CAP)) return { allow: false, reason: "daily-cap" };
  const last = state.lastFiredAt[kind];
  if (last && now - last < (options.cooldownMs ?? COOLDOWN_MS)) return { allow: false, reason: "cooldown" };
  return { allow: true };
}

/** 提醒展示时长：够读完一句话，不打断太久 */
export const BUBBLE_MS = 4200;
