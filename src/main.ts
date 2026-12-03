/**
 * 宠物浮窗入口：行为机 + 主循环 + 视线跟随 + 点击开总面板。
 *
 * 这个窗口只有宠物本身，背景全透明，像一只真的住在桌面上的小动物：
 * 1. 行为机 `pickNext()`：按"现在几点 / 今天走了多少步 / 睡了多久"从候选动作里加权抽一个，
 *    每次给一个持续时长 `until`，到点再抽，不逐帧掷骰子（省电、也不会抖）。
 * 2. 主循环：固定 30fps（`FRAME_MS`），空闲时不空转重绘。
 * 3. 性能护栏：`dprNow()` 把 devicePixelRatio 封顶 1.5，避免高分屏按 2x/3x 过度绘制。
 * 4. 视线：主进程把"面板在宠物哪一侧"（归一化 dx/dy）广播过来，眼睛与头随之转。
 *
 * 单位约定：速度 px/ms，时长 ms，坐标为舞台内 CSS 像素。
 */
import { PetRig } from "./pet";
import { getSnapshot, onSnapshot, onConfig, startPolling } from "./healthData";
import { ackReminder, BUBBLE_MS, ignoreReminder, startReminders } from "./reminder";
import type { RemindKind } from "./health/insight";
import type { PetState } from "./state";
import type { AppConfig } from "./config/schema";

// 透明窗：把根节点底色也清掉，避免透出一层浅灰
document.documentElement.style.background = "transparent";
document.body.style.background = "transparent";

const canvas = document.getElementById("pet") as HTMLCanvasElement;
const stage = document.getElementById("stage") as HTMLDivElement;
const dot = document.getElementById("bubble") as HTMLDivElement;
const dotIcon = document.getElementById("bubble-icon") as HTMLSpanElement;
const reminderBox = document.getElementById("reminder") as HTMLDivElement;
const reminderText = document.getElementById("reminder-text") as HTMLSpanElement;
const reminderAck = document.getElementById("reminder-ack") as HTMLButtonElement;
const reminderWater = document.getElementById("reminder-water") as HTMLButtonElement;
const ctx = canvas.getContext("2d")!;
const rig = new PetRig();

/** 各动作的位移速度：px/毫秒。跑得快、爬得慢，跳和翻滚不挪窝 */
const SPEED: Partial<Record<PetState, number>> = {
  walk: 0.09,
  run: 0.16,
  crawl: 0.022,
};

let state: PetState = "idle";
let lastState: PetState = "idle";
/** 本地预览固定动作时，健康快照不再打断它 */
let debugState: PetState | null = null;
let until = 0;
let x = 0;
let targetX = 0;
let faceDir = 1;
let scale = 1;

function clearBubble() {
  dot.classList.add("hidden");
}

/* ── 提醒气泡 ─────────────────────────────────────────── */
let currentRemind: RemindKind | null = null;
let remindTimer = 0;
let remindAcked = false;

function hideReminder() {
  window.clearTimeout(remindTimer);
  reminderBox.classList.add("hidden");
  if (currentRemind && !remindAcked) ignoreReminder();
  currentRemind = null;
}

function showReminder(line: string, kind: RemindKind) {
  window.clearTimeout(remindTimer);
  currentRemind = kind;
  remindAcked = false;
  reminderText.textContent = line;
  reminderWater.hidden = kind !== "water";
  reminderBox.classList.remove("hidden");
  remindTimer = window.setTimeout(hideReminder, BUBBLE_MS);
}

reminderAck.addEventListener("click", () => {
  if (currentRemind) ackReminder(currentRemind);
  remindAcked = true;
  hideReminder();
});

reminderWater.addEventListener("click", () => {
  ackReminder("water");
  remindAcked = true;
  hideReminder();
});

function bounds(): [number, number] {
  const w = stage.clientWidth || 340;
  return [116, Math.max(150, w - 116)];
}

function randomBetween(a: number, b: number) {
  return a + Math.random() * (b - a);
}

/** 候选动作：状态、权重、时长区间（ms） */
type Candidate = [PetState, number, [number, number]];

/**
 * 依据健康快照与本地时间挑下一个动作。
 * 权重写法比一长串 if 好读：想加动作只往 `pool` 里塞一行。
 */
function pickNext(): { state: PetState; ms: number } {
  const snap = getSnapshot() ?? {};
  const hour = new Date().getHours();
  const night = hour >= 23 || hour < 7;
  const steps = snap.steps ?? -1;
  const sleepMin = snap.sleepMinutes ?? -1;
  const tired = sleepMin >= 0 && sleepMin < 330;
  const barelyMoved = steps >= 0 && steps < 2500;
  const didMove = steps >= 8000;
  // 兜底：万一哪个生肖缺了走/跑图，就别放位移动作，否则会「站着一张图平移」
  const canTravel = rig.canTravel();

  // 深夜：大部分时间睡，偶尔翻身露个肚皮
  if (night) {
    return Math.random() < 0.86
      ? { state: "sleep", ms: randomBetween(60000, 120000) }
      : { state: "belly", ms: randomBetween(7000, 12000) };
  }

  const pool: Candidate[] = [
    ["idle", 2.6, [2600, 6000]],
    ["walk", canTravel ? (barelyMoved ? 1.4 : 3.0) : 0, [4000, 9000]],
    ["run", canTravel ? (didMove ? 2.4 : 1.0) : 0, [2200, 4200]],
    ["jump", 1.1, [1300, 1300]],
    ["crawl", canTravel ? (barelyMoved ? 2.0 : 0.7) : 0, [3000, 5200]],
    ["play", tired ? 0.5 : 1.8, [3200, 6000]],
    ["belly", tired ? 2.2 : 1.0, [4000, 8000]],
    ["sleep", tired ? 2.6 : 0.5, [8000, 16000]],
  ];

  // 同一个动作很少连着来两遍，免得看着像卡住
  const filtered = pool.filter(([s, w]) => s !== lastState && w > 0);
  const total = filtered.reduce((n, [, w]) => n + w, 0);
  let r = Math.random() * total;
  for (const [s, w, [lo, hi]] of filtered) {
    r -= w;
    if (r <= 0) return { state: s, ms: randomBetween(lo, hi) };
  }
  return { state: "idle", ms: 4000 };
}

function enter(next: PetState, ms: number) {
  // 兜底：缺走/跑图的生肖不允许进入位移状态，避免滑步
  if (SPEED[next] && !rig.canTravel()) next = "idle";
  lastState = state;
  state = next;
  until = ms > 0 ? performance.now() + ms : 0;
  const speed = SPEED[next];
  if (speed) {
    const [lo, hi] = bounds();
    targetX = randomBetween(lo, hi);
    faceDir = targetX >= x ? 1 : -1;
  }
  rig.setState(next, performance.now(), faceDir);
}

/** 30fps 足够让呼吸/走动顺滑，GPU 与 CPU 占用直接砍半 */
const FRAME_MS = 1000 / 30;

function fitCanvas() {
  const dpr = dprNow();
  const w = stage.clientWidth || 300;
  const h = stage.clientHeight || 300;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const [lo, hi] = bounds();
  if (!x) x = w / 2;
  x = Math.min(hi, Math.max(lo, x));
}

let last = performance.now();
function loop(now: number) {
  requestAnimationFrame(loop);
  const elapsed = now - last;
  if (elapsed < FRAME_MS - 2) return;
  last = now;
  const dt = Math.min(64, elapsed);

  const speed = SPEED[state];
  if (speed) {
    x += faceDir * speed * dt;
    const [lo, hi] = bounds();
    if ((faceDir > 0 && x >= targetX) || (faceDir < 0 && x <= targetX) || x <= lo || x >= hi) {
      x = Math.min(hi, Math.max(lo, x));
      if (debugState) {
        // 预览固定走路/奔跑时来回走，不自动切回 idle
        faceDir *= -1;
        targetX = faceDir > 0 ? hi : lo;
      } else {
        enter("idle", randomBetween(900, 1800));
      }
    }
  } else if (!until || now > until) {
    const next = pickNext();
    enter(next.state, next.ms);
  }

  rig.draw(ctx, now, dt, canvas.width / dprNow(), canvas.height / dprNow(), x, faceDir);
}

function dprNow() {
  return Math.min(window.devicePixelRatio || 1, 1.5);
}

/** 拖动与点击的分界：手指按下到松开位移小于 4px 才算"点了一下" */
let downAt = { x: 0, y: 0, t: 0 };
let dragging = false;
/** 上次单击的时间：340ms 内再点一次算双击 */
let lastClickAt = 0;
let dotTimer = 0;
/** 外观配置在这里留一份，点击气泡等即时反馈要用 */
let appCfg: AppConfig | null = null;

document.body.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
  dragging = false;
});

document.body.addEventListener("mousemove", async (e) => {
  if (dragging || e.buttons !== 1) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  if (moved < 4) return;
  dragging = true;
  document.body.classList.add("dragging");
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().startDragging();
  } catch {
    /* 浏览器里预览时忽略 */
  }
});

document.body.addEventListener("mouseup", async () => {
  document.body.classList.remove("dragging");
  if (dragging) return;
  if (performance.now() - downAt.t > 700) return;
  const now = performance.now();
  // 单击 = 摸一下：冒爱心 + 小气泡（气泡由「点它冒小气泡」开关控制）
  rig.poke(now);
  if (now - lastClickAt < 340) {
    lastClickAt = 0;
    // 双击 = 打开总面板
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_settings");
    } catch {
      /* 浏览器预览无此命令 */
    }
    return;
  }
  lastClickAt = now;
  if (appCfg?.appearance.showBubbleTail !== false) showDot("♥");
});

/** 宠物头顶的小气泡：给一次点击/右键一点即时反馈 */
function showDot(icon: string, ms = 1100) {
  dotIcon.textContent = icon;
  dot.classList.remove("hidden");
  window.clearTimeout(dotTimer);
  dotTimer = window.setTimeout(clearBubble, ms);
}

// 右键：摸一下，眯眼开心
document.body.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  rig.poke(performance.now());
  showDot("♥");
});

// 健康数据变了：立刻重算"该不该摊着"，不用等下个整周期
onSnapshot(() => {
  if (debugState) return;
  if (state === "walk" || state === "run" || state === "crawl") return;
  until = performance.now() - 1;
});

/** 面板在哪儿，眼睛看哪儿 */
import("@tauri-apps/api/event")
  .then(({ listen }) =>
    listen<{ dx: number; dy: number }>("smartpets://gaze", (e) => {
      rig.setGaze(e.payload.dx, e.payload.dy);
    }),
  )
  .catch(() => {});

/** 设置里换了生肖，立刻换一套图，不用重启 */
import("@tauri-apps/api/event")
  .then(({ listen }) =>
    listen<{ id: string }>("smartpets://species-changed", (e) => {
      rig.setSpecies(e.payload.id as Parameters<typeof rig.setSpecies>[0]);
      // 换到的生肖若缺走/跑图，正在走的动作要立刻停下，否则会切着图滑步
      if (SPEED[state] && !rig.canTravel()) enter("idle", 1400);
    }),
  )
  .catch(() => {});

/** 接收端起不来（端口被占等）用气泡告知，不再静默失败 */
import("@tauri-apps/api/event")
  .then(({ listen }) =>
    listen<string>("smartpets://receiver-error", (e) => {
      showReminder(e.payload, "rest");
    }),
  )
  .catch(() => {});

/** 外观：主题、大小、置顶，改了立刻生效 */
onConfig((cfg: AppConfig) => {
  appCfg = cfg;
  rig.setTheme(cfg.appearance.theme);
  scale = cfg.appearance.scale;
  stage.style.transform = `scale(${scale})`;
  stage.style.transformOrigin = "50% 100%";
  void applyTopmost(cfg.appearance.alwaysOnTop);
});

async function applyTopmost(on: boolean) {
  // 浏览器预览里没有 Tauri 运行时，静默跳过；真实环境失败要留痕，不能空 catch 吞掉
  if (!("__TAURI_INTERNALS__" in window)) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setAlwaysOnTop(on);
  } catch (err) {
    console.warn("[SmartPets] 设置窗口置顶失败，请检查 Tauri 权限配置", err);
  }
}

window.addEventListener("resize", () => {
  fitCanvas();
});

/** 拖到另一块屏幕上时 DPR 会变，resize 不一定触发，单独盯一次 */
function watchDpr() {
  const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  mq.addEventListener(
    "change",
    () => {
      fitCanvas();
      watchDpr();
    },
    { once: true },
  );
}
watchDpr();

fitCanvas();
startReminders(showReminder);
// 便于本地预览固定某个动作；正式运行不带参数时仍从 idle 开始
const forced = new URLSearchParams(location.search).get("state") as PetState | null;
const states: PetState[] = ["idle", "walk", "run", "jump", "crawl", "roll", "sleep", "belly", "play", "remind"];
if (forced && states.includes(forced)) {
  debugState = forced;
  enter(forced, 600000);
} else {
  enter("idle", 800);
}
const forcedMicro = new URLSearchParams(location.search).get("micro");
if (forcedMicro) rig.forceMicro(forcedMicro);
startPolling();
requestAnimationFrame(loop);
