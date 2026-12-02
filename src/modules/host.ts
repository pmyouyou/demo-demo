/**
 * 模块宿主：按配置顺序 tick 已开启模块，把 CardModel 排成卡片。
 * 模块只交数据，不碰 DOM；健康指标仍由 healthStrip 渲染，这里只管显隐。
 */
import { getConfig, onConfig, onSnapshot } from "../healthData";
import { remeasureWindow } from "../healthStrip";
import type { AppConfig, ModuleId } from "../config/schema";
import { registerBuiltins } from "./builtin";
import { list } from "./registry";
import type { CardModel, PetModule } from "./types";

const TICK_MS = 15_000;
let container: HTMLElement | null = null;
let generation = 0;
let started = false;

function orderedModules(cfg: AppConfig): PetModule[] {
  const byId = new Map(list().map((m) => [m.manifest.id, m]));
  const isOn = (id: string) => cfg.modules.enabled[id as ModuleId] === true;
  const order = cfg.modules.order.filter((id) => byId.has(id) && isOn(id) && id !== "health");
  const rest = [...byId.keys()].filter((id) => !order.includes(id as ModuleId) && isOn(id) && id !== "health");
  return [...order, ...rest].map((id) => byId.get(id)!);
}

const escapeHtml = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function cardElement(mod: PetModule, model: CardModel): HTMLElement {
  const card = document.createElement("div");
  card.className = `module-card tone-${model.tone ?? "normal"}`;
  card.dataset.module = mod.manifest.id;

  const chips = (model.chips ?? [])
    .slice(0, 4)
    .map(
      (c) =>
        `<span class="mc-chip${c.stale ? " stale" : ""}"><i>${escapeHtml(c.label)}</i><b>${escapeHtml(c.value)}</b></span>`,
    )
    .join("");
  const actions = (model.actions ?? [])
    .map((a) => `<button type="button" data-action="${escapeHtml(a.id)}">${escapeHtml(a.label)}</button>`)
    .join("");

  card.innerHTML = `
    <div class="mc-head"><b>${escapeHtml(model.title)}</b><span>${escapeHtml(model.secondary ?? "")}</span></div>
    <div class="mc-primary">${escapeHtml(model.primary)}</div>
    ${chips ? `<div class="mc-chips">${chips}</div>` : ""}
    ${actions ? `<div class="mc-actions">${actions}</div>` : ""}
  `;

  card.querySelectorAll<HTMLButtonElement>("button[data-action]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      mod.onAction?.(btn.dataset.action ?? "");
      void refresh();
    });
  });
  return card;
}

async function refresh() {
  if (!container) return;
  const gen = ++generation;
  const cfg = getConfig();

  const strip = document.getElementById("strip-items");
  strip?.classList.toggle("is-off", !cfg.modules.enabled.health);

  const mods = orderedModules(cfg);
  const models = await Promise.all(
    mods.map((m) => m.tick(Date.now()).catch(() => null)),
  );
  if (gen !== generation || !container) return;

  container.innerHTML = "";
  mods.forEach((mod, i) => {
    const model = models[i];
    if (model) container!.appendChild(cardElement(mod, model));
  });
  container.classList.toggle("is-off", container.childElementCount === 0);
  remeasureWindow();
}

async function listenEvents() {
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<{ kind?: string }>("smartpets://reminder-flash", (e) => {
      for (const mod of list()) mod.onEvent?.("smartpets://reminder-flash", e.payload);
      void refresh();
    });
  } catch {
    /* 浏览器预览无事件通道 */
  }
}

/** 启动模块宿主，重复调用只会生效一次 */
export function initModuleHost(containerId: string) {
  if (started) return;
  started = true;
  registerBuiltins();
  container = document.getElementById(containerId);
  onConfig(() => void refresh());
  onSnapshot(() => void refresh());
  window.setInterval(() => void refresh(), TICK_MS);
  void listenEvents();
  void refresh();
}
