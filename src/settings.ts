/**
 * 设置窗（总面板）：读写本机配置（%APPDATA%\SmartPets\config.json）。
 *
 * 交互原则跟系统设置一致：改一下就存一下，没有"保存"按钮；
 * 关掉窗子再打开，看到的就是当前生效的状态。
 */
import { SPECIES, loadSpecies, saveSpecies, type SpeciesId } from "./species";
import { registerBuiltins } from "./modules/builtin";
import { list as listModules } from "./modules/registry";
import { getModuleSettings, setModuleSetting } from "./modules/settings";
import {
  FIELD_KEYS,
  PRESETS,
  mergeKeepingCustomized,
  normalize,
  type AppConfig,
  type FieldKey,
  type ModuleId,
  type PetTheme,
  type PresetId,
} from "./config/schema";

const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  const { invoke: ipc } = await import("@tauri-apps/api/core");
  return ipc<T>(cmd, args);
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const THEMES: { id: PetTheme; name: string; fur: string; back: string }[] = [
  { id: "sakura", name: "樱粉", fur: "#f3a3b8", back: "#d9758d" },
  { id: "cream", name: "奶油", fur: "#f0d9b5", back: "#cda878" },
  { id: "mist", name: "雾蓝", fur: "#b9c7d6", back: "#8c9bab" },
  { id: "night", name: "夜巡", fur: "#4a4a55", back: "#2c2c35" },
];

const FIELD_META: Record<FieldKey, { name: string; desc: string }> = {
  steps: { name: "步数", desc: "今天走了多少" },
  sleep: { name: "睡眠", desc: "昨夜总时长" },
  heartRate: { name: "心率", desc: "静息 / 平均" },
  stand: { name: "站立", desc: "每小时起身" },
  energy: { name: "千卡", desc: "活动能量" },
  exercise: { name: "锻炼", desc: "锻炼分钟" },
  hrv: { name: "HRV", desc: "心率变异性" },
  oxygen: { name: "血氧", desc: "血氧饱和度" },
  stress: { name: "压力", desc: "当日压力值" },
};

const PRESET_META: Record<PresetId, { name: string; desc: string }> = {
  worker: { name: "上班族", desc: "健康指标 + 久坐/喝水提醒" },
  minimal: { name: "极简", desc: "只留宠物，不打扰" },
  "health-first": { name: "健康优先", desc: "维度全开，提醒勤一点" },
  focus: { name: "专注", desc: "少说话，只留专注提醒" },
};

let cfg: AppConfig = normalize(null);
let saveTimer = 0;

/* ── 标签页 ───────────────────────────────────────────── */
function bindTabs() {
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      const id = tab.dataset.tab;
      document.querySelectorAll<HTMLElement>(".pane").forEach((p) => {
        p.classList.toggle("active", p.dataset.pane === id);
      });
    });
  });
}

/* ── 生肖 ─────────────────────────────────────────────── */
function renderSpecies() {
  const box = $("species");
  if (!box) return;
  const current = loadSpecies();
  box.innerHTML = "";
  for (const sp of SPECIES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `species-item${sp.id === current ? " active" : ""}${sp.ready ? "" : " pose-only"}`;
    b.dataset.id = sp.id;
    b.title = sp.ready
      ? `${sp.name}：站、走、跑、睡、玩齐全`
      : `${sp.name}：目前只有站姿，会留在原地卖萌`;
    b.innerHTML = `<img src="${sp.poses.idle}" alt="${sp.name}" /><b>${sp.branch}·${sp.name}</b>`;
    b.addEventListener("click", () => selectSpecies(sp.id));
    box.appendChild(b);
  }
  updateSpeciesHint(current);
}

const SPECIES_HINT_DEFAULT = "十二生肖各是一只独立的幼崽，选一个陪你。";

/** 站姿版生肖要讲清楚差别，不然用户会以为它坏了 */
function updateSpeciesHint(id: SpeciesId) {
  const hint = $("species-hint");
  if (!hint) return;
  const sp = SPECIES.find((s) => s.id === id);
  hint.textContent =
    sp && !sp.ready
      ? `${sp.branch}·${sp.name} 目前只有站姿：会留在原地做小动作，不会到处走。补齐动作后自动解锁。`
      : SPECIES_HINT_DEFAULT;
}

let speciesTimer = 0;
function selectSpecies(id: SpeciesId) {
  saveSpecies(id);
  renderSpecies();
  clearTimeout(speciesTimer);
  speciesTimer = window.setTimeout(async () => {
    try {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("smartpets://species-changed", { id });
    } catch {
      /* 事件通道不可用时，宠物窗口下次启动会读到新值 */
    }
  }, 60);
}

/* ── 毛色 ─────────────────────────────────────────────── */
function renderThemes() {
  const box = $("themes");
  box.innerHTML = "";
  for (const t of THEMES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `theme${cfg.appearance.theme === t.id ? " active" : ""}`;
    b.dataset.id = t.id;
    b.innerHTML = `<span class="sw" style="--fur:${t.fur};--back:${t.back}"></span><b>${t.name}</b>`;
    b.addEventListener("click", () => {
      cfg.appearance.theme = t.id;
      markCustomized("appearance.theme");
      renderThemes();
      scheduleSave();
    });
    box.appendChild(b);
  }
}

/* ── 维度开关 ─────────────────────────────────────────── */
function renderFields() {
  const box = $("fields");
  box.innerHTML = "";
  for (const key of FIELD_KEYS) {
    const meta = FIELD_META[key];
    const chip = document.createElement("button");
    chip.type = "button";
    const on = cfg.modules.healthFields[key];
    chip.className = `field${on ? " on" : ""}`;
    chip.innerHTML = `<b>${meta.name}</b><i>${meta.desc}</i>`;
    chip.addEventListener("click", () => {
      cfg.modules.healthFields[key] = !cfg.modules.healthFields[key];
      markCustomized(`modules.healthFields.${key}`);
      renderFields();
      scheduleSave();
    });
    box.appendChild(chip);
  }
}

/* ── 模块开关与排序 ────────────────────────────────────── */
function renderModules() {
  registerBuiltins();
  const box = $("module-list");
  if (!box) return;
  box.innerHTML = "";

  const byId = new Map(listModules().map((m) => [m.manifest.id, m]));
  const ordered = cfg.modules.order.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  const all = [...ordered, ...listModules().filter((m) => !ordered.includes(m))];

  all.forEach((mod, index) => {
    const id = mod.manifest.id as ModuleId;
    const row = document.createElement("div");
    row.className = "module-row";

    const line = document.createElement("div");
    line.className = "module-line";
    line.innerHTML = `
      <label><input type="checkbox" ${cfg.modules.enabled[id] ? "checked" : ""} /><b>${mod.manifest.name}</b></label>
      <span class="module-order">
        <button type="button" data-move="up" ${index === 0 ? "disabled" : ""} aria-label="上移">↑</button>
        <button type="button" data-move="down" ${index === all.length - 1 ? "disabled" : ""} aria-label="下移">↓</button>
      </span>
    `;
    const checkbox = line.querySelector("input")!;
    checkbox.addEventListener("change", () => {
      cfg.modules.enabled[id] = checkbox.checked;
      markCustomized(`modules.enabled.${id}`);
      scheduleSave();
    });
    line.querySelectorAll<HTMLButtonElement>("button[data-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const to = index + (btn.dataset.move === "up" ? -1 : 1);
        if (to < 0 || to >= all.length) return;
        [all[index], all[to]] = [all[to], all[index]];
        cfg.modules.order = all.map((m) => m.manifest.id as ModuleId);
        markCustomized("modules.order");
        renderModules();
        scheduleSave();
      });
    });
    row.appendChild(line);

    for (const field of mod.manifest.settings) {
      const label = document.createElement("label");
      label.className = "module-field";
      const span = document.createElement("span");
      span.textContent = field.label;
      const input = document.createElement("input");
      input.type = field.type;
      const saved = getModuleSettings(id)[field.key];
      input.value = String(saved ?? field.default ?? "");
      input.addEventListener("change", () => {
        setModuleSetting(id, field.key, field.type === "number" ? Number(input.value) : input.value);
        void emitConfigChanged();
      });
      label.append(span, input);
      row.appendChild(label);
    }

    box.appendChild(row);
  });
}

/* ── 预设 ─────────────────────────────────────────────── */
function renderPresets() {
  const box = $("presets");
  box.innerHTML = "";
  (Object.keys(PRESETS) as PresetId[]).forEach((id) => {
    const meta = PRESET_META[id];
    const b = document.createElement("button");
    b.type = "button";
    b.className = "preset";
    b.dataset.id = id;
    b.innerHTML = `<b>${meta.name}</b><span>${meta.desc}</span>`;
    b.addEventListener("click", () => {
      applyPreset(id);
      fillForm();
      scheduleSave();
      setStatus(`已套用「${meta.name}」`);
    });
    box.appendChild(b);
  });
}

function applyPreset(id: PresetId) {
  cfg = mergeKeepingCustomized(cfg, PRESETS[id] as Partial<AppConfig>);
}

function markCustomized(path: string) {
  if (!cfg.customized.includes(path)) cfg.customized.push(path);
}

/* ── 表单 ↔ 配置 ──────────────────────────────────────── */
function fillForm() {
  $<HTMLInputElement>("a-scale").value = String(cfg.appearance.scale);
  $("a-scale-v").textContent = `${cfg.appearance.scale.toFixed(2)}×`;
  $<HTMLInputElement>("a-top").checked = cfg.appearance.alwaysOnTop;
  $<HTMLInputElement>("a-bubble").checked = cfg.appearance.showBubbleTail;

  $<HTMLInputElement>("p-opacity").value = String(cfg.appearance.panel.opacity);
  $("p-opacity-v").textContent = `${Math.round(cfg.appearance.panel.opacity * 100)}%`;
  $<HTMLInputElement>("p-compact").checked = cfg.appearance.panel.compact;
  $<HTMLInputElement>("p-header").checked = cfg.appearance.panel.showHeader;
  paintPreview();

  $<HTMLInputElement>("r-rest").checked = cfg.remind.enabled.rest;
  $<HTMLInputElement>("r-water").checked = cfg.remind.enabled.water;
  $<HTMLInputElement>("r-focus").checked = cfg.remind.enabled.focus;
  $<HTMLSelectElement>("r-strength").value = cfg.remind.strength;
  $<HTMLInputElement>("r-cap").value = String(cfg.remind.dailyCap);
  $<HTMLInputElement>("r-quiet-start").value = cfg.remind.quietStart;
  $<HTMLInputElement>("r-quiet-end").value = cfg.remind.quietEnd;

  $<HTMLInputElement>("k-autostart").checked = cfg.auth.autostart;
  $<HTMLInputElement>("k-keys").checked = cfg.auth.keyboardCount;
  $<HTMLInputElement>("k-token").value = cfg.auth.healthToken;

  renderSpecies();
  renderThemes();
  renderFields();
  renderModules();
  renderPresets();
}

function paintPreview() {
  const p = $("preview");
  const a = cfg.appearance.panel.opacity;
  p.style.background = `rgba(255,255,255,${a})`;
  p.classList.toggle("compact", cfg.appearance.panel.compact);
}

function bindInputs() {
  $<HTMLInputElement>("a-scale").addEventListener("input", (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    cfg.appearance.scale = v;
    $("a-scale-v").textContent = `${v.toFixed(2)}×`;
    markCustomized("appearance.scale");
    scheduleSave();
  });
  $<HTMLInputElement>("a-top").addEventListener("change", (e) => {
    cfg.appearance.alwaysOnTop = (e.target as HTMLInputElement).checked;
    markCustomized("appearance.alwaysOnTop");
    scheduleSave();
  });
  $<HTMLInputElement>("a-bubble").addEventListener("change", (e) => {
    cfg.appearance.showBubbleTail = (e.target as HTMLInputElement).checked;
    markCustomized("appearance.showBubbleTail");
    scheduleSave();
  });

  $<HTMLInputElement>("p-opacity").addEventListener("input", (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    cfg.appearance.panel.opacity = v;
    $("p-opacity-v").textContent = `${Math.round(v * 100)}%`;
    paintPreview();
    markCustomized("appearance.panel.opacity");
    scheduleSave();
  });
  $<HTMLInputElement>("p-compact").addEventListener("change", (e) => {
    cfg.appearance.panel.compact = (e.target as HTMLInputElement).checked;
    paintPreview();
    markCustomized("appearance.panel.compact");
    scheduleSave();
  });
  $<HTMLInputElement>("p-header").addEventListener("change", (e) => {
    cfg.appearance.panel.showHeader = (e.target as HTMLInputElement).checked;
    markCustomized("appearance.panel.showHeader");
    scheduleSave();
  });

  const remap: [string, string, () => void][] = [
    ["r-rest", "remind.enabled.rest", () => (cfg.remind.enabled.rest = $<HTMLInputElement>("r-rest").checked)],
    ["r-water", "remind.enabled.water", () => (cfg.remind.enabled.water = $<HTMLInputElement>("r-water").checked)],
    ["r-focus", "remind.enabled.focus", () => (cfg.remind.enabled.focus = $<HTMLInputElement>("r-focus").checked)],
    [
      "r-strength",
      "remind.strength",
      () => (cfg.remind.strength = $<HTMLSelectElement>("r-strength").value as AppConfig["remind"]["strength"]),
    ],
    ["r-cap", "remind.dailyCap", () => (cfg.remind.dailyCap = Number($<HTMLInputElement>("r-cap").value) || 6)],
    [
      "r-quiet-start",
      "remind.quietStart",
      () => (cfg.remind.quietStart = $<HTMLInputElement>("r-quiet-start").value || "22:30"),
    ],
    [
      "r-quiet-end",
      "remind.quietEnd",
      () => (cfg.remind.quietEnd = $<HTMLInputElement>("r-quiet-end").value || "07:00"),
    ],
    ["k-autostart", "auth.autostart", () => (cfg.auth.autostart = $<HTMLInputElement>("k-autostart").checked)],
    ["k-keys", "auth.keyboardCount", () => (cfg.auth.keyboardCount = $<HTMLInputElement>("k-keys").checked)],
    ["k-token", "auth.healthToken", () => (cfg.auth.healthToken = $<HTMLInputElement>("k-token").value)],
  ];
  for (const [id, path, apply] of remap) {
    $(id).addEventListener("change", () => {
      apply();
      markCustomized(path);
      scheduleSave();
    });
  }
}

/* ── 保存 ─────────────────────────────────────────────── */
let statusTimer = 0;
function setStatus(text: string, tone: "ok" | "warn" = "ok") {
  const el = $("status");
  el.textContent = text;
  el.style.color = tone === "warn" ? "#b4552d" : "var(--accent)";
  window.clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    el.textContent = "改动即时生效";
    el.style.color = "var(--label-3)";
  }, 2200);
}

function scheduleSave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 260);
}

/** 模块私有设置不进 config.json，但要让其它窗口立刻刷新 */
async function emitConfigChanged() {
  try {
    const { emit } = await import("@tauri-apps/api/event");
    await emit("smartpets://config-changed");
  } catch {
    /* 浏览器预览无事件通道 */
  }
}

async function save() {
  try {
    await invoke("save_config", { config: cfg });
    const { emit } = await import("@tauri-apps/api/event");
    await emit("smartpets://config-changed");
    setStatus("已保存到本机");
  } catch (e) {
    setStatus(`保存失败：${String(e)}`, "warn");
  }
}

async function load() {
  try {
    const saved = await invoke<unknown>("load_config");
    cfg = normalize(saved);
    fillForm();
  } catch {
    cfg = normalize(null);
    fillForm();
    setStatus("读不到配置，先用默认值", "warn");
  }
}

$("btn-reset").addEventListener("click", () => {
  cfg = normalize(null);
  fillForm();
  scheduleSave();
  setStatus("已恢复默认");
});

$("btn-close").addEventListener("click", async () => {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().hide();
  } catch {
    window.close();
  }
});

bindTabs();
bindInputs();
load();
