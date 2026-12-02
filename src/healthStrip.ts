/**
 * 指标面板：一块可以随便拖的玻璃卡片，只展示、不判断。
 *
 * 视觉规则：
 * - 一个维度 = 图标 + 数值 + 名称；缺数据时整格降为次级灰，不显示 0 或占位符；
 * - 面板高度跟着维度数量长，开得越多面板越高（窗口同步 resize）；
 * - 浓度 / 紧凑 / 标题行三项由设置窗控制，这里只应用。
 */
import { CHIPS, getVisibleChips, onSnapshot, onConfig, startPolling, type Chip, type SnapshotView } from "./healthData";
import type { AppConfig } from "./config/schema";

const el = {
  widget: document.getElementById("widget") as HTMLDivElement,
  items: document.getElementById("strip-items") as HTMLDivElement,
  sync: document.getElementById("strip-sync") as HTMLSpanElement,
  gear: document.getElementById("btn-settings") as HTMLButtonElement,
  bar: document.getElementById("bar") as HTMLElement,
};

const GLYPH: Record<Chip, string> = {
  steps: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.7" cy="2.9" r="1.1"/><path d="M8.4 4.4 7.7 8.2M8.2 5.7l2.3 1M8.2 5.7 6.1 6.3M7.7 8.2l1.8 3v2.2M7.7 8.2 6 11.6l-1 1.8"/></svg>`,
  sleep: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M11.9 9.9A4.85 4.85 0 1 1 6.1 4.1a3.85 3.85 0 0 0 5.8 5.8z"/></svg>`,
  heartRate: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13.1S2.7 10.1 2.7 6.5A2.85 2.85 0 0 1 8 4.9a2.85 2.85 0 0 1 5.3 1.6c0 3.6-5.3 6.6-5.3 6.6z"/></svg>`,
  stand: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="2.9" r="1.1"/><path d="M8 4.4v5.2M8 5.7h2.3M8 5.7H5.7M8 9.6l-1.1 3.8M8 9.6l1.1 3.8"/></svg>`,
  energy: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8.8 1.8 3.9 8.6h3.3l-.9 5.6 4.9-6.8H7.9z"/></svg>`,
  exercise: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.4 6.6v2.8M4.4 5.4v5.2M11.6 5.4v5.2M13.6 6.6v2.8M4.4 8h7.2"/></svg>`,
  hrv: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M1.6 8h2.6l1.4-3.4L7.8 12l1.7-5.2L11 8h3.4"/></svg>`,
  oxygen: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6"/><circle cx="8" cy="8" r="2.1"/><path d="M8 2.4v1.5M8 12.1v1.5M2.4 8h1.5M12.1 8h1.5"/></svg>`,
  stress: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2c2.6 0 4.6 2 4.6 4.5 0 3-3.1 6.2-4.6 7.1-1.5-.9-4.6-4.1-4.6-7.1C3.4 4.2 5.4 2.2 8 2.2z"/><path d="M6.2 6.6 7.4 8l-1.2 1.4M9.8 6.6 8.6 8l1.2 1.4"/></svg>`,
};

const LABEL: Record<Chip, string> = {
  steps: "步数",
  sleep: "睡眠",
  heartRate: "心率",
  stand: "站立",
  energy: "千卡",
  exercise: "锻炼",
  hrv: "HRV",
  oxygen: "血氧",
  stress: "压力",
};

const ACCENT: Record<Chip, string> = {
  steps: "var(--orange)",
  sleep: "var(--indigo)",
  heartRate: "var(--pink)",
  stand: "var(--teal)",
  energy: "var(--amber)",
  exercise: "var(--mint)",
  hrv: "var(--violet)",
  oxygen: "var(--sky)",
  stress: "var(--rose)",
};

/** 每格高度（CSS px），跟 style.css 的 --cell 保持一致 */
const ROW_H = 46;
const MAX_COLS = 4;

const fmtSleep = (min?: number) => {
  if (!min || min <= 0) return null;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}h${String(m).padStart(2, "0")}`;
};

const fmtAgo = (min?: number | null) => {
  if (min == null || !Number.isFinite(min) || min < 0) return "未接入";
  if (min < 1) return "刚刚同步";
  if (min < 60) return `${min} 分钟前`;
  if (min < 60 * 24) return `${Math.floor(min / 60)} 小时前`;
  return "超过一天";
};

function valueOf(key: Chip, snap: SnapshotView): string | null {
  const hr = snap.heartRateAvg ?? snap.restingHeartRate ?? null;
  switch (key) {
    case "steps":
      return snap.steps ? snap.steps.toLocaleString("zh-CN") : null;
    case "sleep":
      return fmtSleep(snap.sleepMinutes);
    case "heartRate":
      return hr ? String(hr) : null;
    case "stand":
      return snap.standHours ? `${snap.standHours}h` : null;
    case "energy":
      return snap.activeEnergy ? String(Math.round(snap.activeEnergy)) : null;
    case "exercise":
      return snap.exerciseMinutes ? `${snap.exerciseMinutes}m` : null;
    case "hrv":
      return snap.hrv ? String(Math.round(snap.hrv)) : null;
    case "oxygen":
      return snap.oxygenSaturation ? `${Math.round(snap.oxygenSaturation)}%` : null;
    case "stress":
      return snap.stress ? String(Math.round(snap.stress)) : null;
    default:
      return null;
  }
}

function render(snap: SnapshotView, visible: Chip[]) {
  el.items.innerHTML = "";
  const shown = visible.length ? visible : CHIPS.slice(0, 4);
  const hasAny = shown.some((k) => valueOf(k, snap));
  el.items.classList.toggle("is-empty", !hasAny);

  if (!hasAny) {
    el.items.innerHTML =
      '<div class="empty"><b>等待健康数据</b><small>手机端同步后显示步数、睡眠、心率、站立</small></div>';
    el.sync.textContent = "未接入";
    el.widget.classList.remove("stale");
    fitWindow(1);
    return;
  }

  // 列数跟着项数走：9 项排 3 列刚好三行满格，不会甩出孤零零的最后一格
  const cols = MAX_COLS > 1 && shown.length % MAX_COLS === 0
    ? MAX_COLS
    : shown.length % 3 === 0 && shown.length > 3
      ? 3
      : MAX_COLS;
  el.items.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

  for (const key of shown) {
    const value = valueOf(key, snap);
    const cell = document.createElement("div");
    cell.className = `metric${value ? "" : " dim"}`;
    cell.style.setProperty("--accent", ACCENT[key]);
    cell.innerHTML = `<span class="glyph">${GLYPH[key]}</span><b>${value ?? "—"}</b><small>${LABEL[key]}</small>`;
    el.items.appendChild(cell);
  }

  el.sync.textContent = fmtAgo(snap.staleMinutes);
  el.widget.classList.toggle("stale", Boolean(snap.stale));

  const rows = Math.ceil(shown.length / cols);
  fitWindow(rows);
}

/** 卡片纯内容宽度；四周 12px 是留给投影的透明白边 */
const CARD_W = 336;
const CARD_PAD = 12;

/**
 * 面板高度跟着内容走：先让样式落定，再量卡片真实高度，最后改窗口。
 * 以前按「表头 + 行数 × 行高」估算，估少一点第二行就会被窗口下沿切掉。
 */
let lastH = 0;
async function fitWindow(_rows: number) {
  await new Promise((r) => requestAnimationFrame(r));
  const h = Math.ceil(el.widget.getBoundingClientRect().height);
  if (h < 40) return;
  const target = h + CARD_PAD * 2;
  if (Math.abs(target - lastH) < 1) return;
  lastH = target;
  document.documentElement.style.setProperty("--rows", String(_rows));
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    // 交给主进程改：它知道窗口此刻在哪，会以底边为锚往上长，不会顶出屏幕
    await invoke("resize_metrics", { width: CARD_W + CARD_PAD * 2, height: target });
  } catch {
    /* 浏览器预览无窗口 API */
  }
}

// 尺寸变了（换维度、换紧凑、改标题行）就要重新量一次
const remeasure = () => {
  lastH = 0;
};

/** 模块卡片增删后由宿主调用：重新量整块 widget，再让窗口跟着长高 */
export function remeasureWindow() {
  remeasure();
  void fitWindow(getVisibleChips().length);
}

/** 应用外观：浓度 / 紧凑 / 标题行 */
function applyLook(cfg: AppConfig) {
  const panel = cfg.appearance.panel;
  el.widget.classList.toggle("compact", panel.compact);
  el.widget.classList.toggle("no-header", !panel.showHeader);
  el.bar.style.display = panel.showHeader ? "" : "none";
  // 不透明窗里做不出真透明，就用"底色浓度"控制玻璃的薄厚：越淡越像雾面
  const a = panel.opacity;
  // 窗口现在是透明的，这里的浓度就是真实的半透明度：越高越白实，越低越透
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const rgb = dark ? "28,28,31" : "255,255,255";
  el.widget.style.setProperty("--glass-a", String(a));
  el.widget.style.setProperty("--glass-tint", `rgba(${rgb},${a.toFixed(3)})`);
  el.widget.style.setProperty(
    "--glass-edge",
    `rgba(${rgb},${Math.min(1, a + 0.1).toFixed(3)})`,
  );
  remeasure();
  render(
    (window as unknown as { __snap?: SnapshotView }).__snap ?? {},
    getVisibleChips(),
  );
}

/** 拖动整块卡片（齿轮除外），位置由系统窗口移动负责 */
function bindDrag() {
  el.widget.addEventListener("mousedown", async (e) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("#btn-settings")) return;
    document.body.classList.add("dragging");
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().startDragging();
    } catch {
      /* 浏览器里预览时忽略 */
    }
    setTimeout(() => document.body.classList.remove("dragging"), 200);
  });
}

export function initMetricsCard() {
  el.gear.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_settings");
    } catch {
      /* 浏览器预览无此命令 */
    }
  });

  bindDrag();
  startPolling();
  onSnapshot((snap, visible) => {
    (window as unknown as { __snap?: SnapshotView }).__snap = snap;
    render(snap, visible);
  });
  onConfig(applyLook);
}
