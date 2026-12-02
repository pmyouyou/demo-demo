/**
 * 配置 schema：三层覆盖（默认 → 预设 → 用户），字段级可见性。
 *
 * 这里只定义"数据形状"与合并规则，界面在设置窗里。所有新增字段都必须有默认值，
 * 旧配置文件读进来后靠 `normalize()` 补齐，不需要写迁移脚本。
 */

export const SCHEMA_VERSION = 2;

export type ModuleId = "ledger" | "health" | "todo" | "reminder";
export type DockMode = "corner" | "follow-cursor" | "roam";
export type RemindStrength = "strip-only" | "bubble" | "bubble-sound";
export type RemindKind = "rest" | "water" | "focus";
export type PetTheme = "sakura" | "cream" | "mist" | "night";

/** 面板上能放的全部维度：数据和 glyph 由 healthStrip 对应 */
export const FIELD_KEYS = [
  "steps",
  "sleep",
  "heartRate",
  "stand",
  "energy",
  "exercise",
  "hrv",
  "oxygen",
  "stress",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export type HealthFields = Record<FieldKey, boolean>;

export interface AppConfig {
  schemaVersion: number;
  modules: {
    order: ModuleId[];
    enabled: Record<ModuleId, boolean>;
    /** 字段级可见性：只对健康面板生效 */
    healthFields: HealthFields;
  };
  remind: {
    enabled: Record<RemindKind, boolean>;
    strength: RemindStrength;
    quietStart: string; // "22:30"
    quietEnd: string; // "07:00"
    dailyCap: number; // 6
  };
  appearance: {
    scale: number; // 1.0
    dock: DockMode;
    alwaysOnTop: boolean;
    showBubbleTail: boolean;
    /** 宠物毛色主题 */
    theme: PetTheme;
    panel: {
      /** 面板底色浓度：0.55 很透，1 实心 */
      opacity: number;
      /** 紧凑模式：只留图标 + 数值 */
      compact: boolean;
      /** 显示顶部标题行 */
      showHeader: boolean;
    };
  };
  auth: {
    healthPaired: boolean;
    keyboardCount: boolean;
    autostart: boolean;
    /** 本地接收端令牌；为空表示不校验，保持旧配套 App 可用 */
    healthToken: string;
  };
  general: {
    language: "zh-CN" | "en-US";
  };
  /** 用户改过的字段路径，换模板时保留 */
  customized: string[];
}

export const DEFAULT_FIELDS: HealthFields = {
  steps: true,
  sleep: true,
  heartRate: true,
  stand: true,
  energy: false,
  exercise: false,
  hrv: false,
  oxygen: false,
  stress: false,
};

export const DEFAULTS: AppConfig = {
  schemaVersion: SCHEMA_VERSION,
  modules: {
    order: ["ledger", "health", "todo", "reminder"],
    enabled: { ledger: false, health: true, todo: false, reminder: false },
    healthFields: { ...DEFAULT_FIELDS },
  },
  remind: {
    enabled: { rest: true, water: true, focus: true },
    strength: "bubble",
    quietStart: "22:30",
    quietEnd: "07:00",
    dailyCap: 6,
  },
  appearance: {
    scale: 1,
    dock: "corner",
    alwaysOnTop: true,
    showBubbleTail: true,
    theme: "sakura",
    panel: { opacity: 0.86, compact: false, showHeader: true },
  },
  auth: { healthPaired: false, keyboardCount: false, autostart: false, healthToken: "" },
  general: { language: "zh-CN" },
  customized: [],
};

export type PresetId = "worker" | "minimal" | "health-first" | "focus";

export const PRESETS: Record<PresetId, Partial<AppConfig>> = {
  worker: {},
  minimal: {
    modules: {
      order: ["ledger", "health", "todo", "reminder"],
      enabled: { ledger: false, health: false, todo: false, reminder: false },
      healthFields: Object.fromEntries(FIELD_KEYS.map((k) => [k, false])) as HealthFields,
    },
    remind: {
      enabled: { rest: false, water: false, focus: false },
      strength: "strip-only",
      quietStart: "00:00",
      quietEnd: "00:00",
      dailyCap: 0,
    },
  },
  "health-first": {
    modules: {
      order: ["health", "ledger", "todo", "reminder"],
      enabled: { ledger: false, health: true, todo: false, reminder: true },
      healthFields: Object.fromEntries(FIELD_KEYS.map((k) => [k, true])) as HealthFields,
    },
    remind: {
      enabled: { rest: true, water: true, focus: true },
      strength: "bubble",
      quietStart: "23:00",
      quietEnd: "07:00",
      dailyCap: 8,
    },
  },
  focus: {
    modules: {
      order: ["todo", "reminder", "health", "ledger"],
      enabled: { ledger: false, health: true, todo: true, reminder: true },
      healthFields: {
        ...DEFAULT_FIELDS,
        sleep: false,
        heartRate: false,
        energy: false,
      },
    },
  },
};

/** 早期版本用 HTML 元素 id 记 customized，升级后统一成点分路径 */
const LEGACY_CUSTOMIZED_PATHS: Record<string, string> = {
  "r-rest": "remind.enabled.rest",
  "r-water": "remind.enabled.water",
  "r-focus": "remind.enabled.focus",
  "r-strength": "remind.strength",
  "r-cap": "remind.dailyCap",
  "r-quiet-start": "remind.quietStart",
  "r-quiet-end": "remind.quietEnd",
  "k-autostart": "auth.autostart",
  "k-keys": "auth.keyboardCount",
};

/** 旧配置文件补齐新字段：只补缺，不覆盖用户已写的值 */
export function normalize(raw: unknown): AppConfig {
  const base: AppConfig = JSON.parse(JSON.stringify(DEFAULTS));
  if (!raw || typeof raw !== "object") return base;
  const src = raw as Record<string, unknown>;

  for (const key of Object.keys(base) as (keyof AppConfig)[]) {
    const incoming = src[key];
    if (incoming === undefined) continue;
    if (key === "customized") {
      base.customized = Array.isArray(incoming)
        ? Array.from(new Set((incoming as string[]).map((p) => LEGACY_CUSTOMIZED_PATHS[p] ?? p)))
        : [];
      continue;
    }
    if (key === "schemaVersion") {
      base.schemaVersion = SCHEMA_VERSION;
      continue;
    }
    if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
      const deep = incoming as Record<string, unknown>;
      const target = base[key] as unknown as Record<string, unknown>;
      for (const sub of Object.keys(deep)) {
        const v = deep[sub];
        if (v && typeof v === "object" && !Array.isArray(v) && target[sub] && typeof target[sub] === "object") {
          target[sub] = { ...(target[sub] as object), ...(v as object) };
        } else {
          target[sub] = v as never;
        }
      }
    }
  }

  // 字段补齐：老版本只有 steps/sleep/heartRate/water（water 实为"站立"）
  const legacy = (src.modules as { healthFields?: Record<string, boolean> } | undefined)?.healthFields;
  if (legacy && typeof legacy.water === "boolean" && legacy.stand === undefined) {
    base.modules.healthFields.stand = legacy.water;
  }

  // 数值护栏
  base.appearance.scale = Math.min(1.6, Math.max(0.8, Number(base.appearance.scale) || 1));
  base.appearance.panel.opacity = Math.min(1, Math.max(0.5, Number(base.appearance.panel.opacity) || 0.86));
  return base;
}

/** 浅合并一层，够用且可预测；嵌套只到两层，不做递归合并 */
export function applyPreset(base: AppConfig, preset: Partial<AppConfig>): AppConfig {
  const next: AppConfig = JSON.parse(JSON.stringify(base));
  for (const key of Object.keys(preset) as (keyof AppConfig)[]) {
    const patch = preset[key];
    if (patch && typeof patch === "object" && !Array.isArray(patch)) {
      next[key] = { ...(next[key] as object), ...(patch as object) } as never;
    } else if (patch !== undefined) {
      next[key] = patch as never;
    }
  }
  return next;
}

/**
 * 换模板时保留用户改过的字段。
 *
 * 约定：预设里出现的分组先回到「默认值 + 预设」，再按 `customized` 里的点分路径
 * 从当前配置逐字段回填。预设没提到的分组保持原样。分组整体回填会误伤用户改过的
 * 其它字段，所以这里一律按叶子路径处理。
 */
export function mergeKeepingCustomized(base: AppConfig, preset: Partial<AppConfig>): AppConfig {
  const next: AppConfig = JSON.parse(JSON.stringify(base));
  for (const key of Object.keys(preset) as (keyof AppConfig)[]) {
    const patch = preset[key];
    const fallback = (DEFAULTS as unknown as Record<string, unknown>)[key];
    if (patch && typeof patch === "object" && !Array.isArray(patch) && fallback && typeof fallback === "object") {
      // 深拷贝：避免用户后续修改共享到 PRESETS / DEFAULTS 里的嵌套对象
      const group = JSON.parse(JSON.stringify({ ...fallback, ...patch })) as Record<string, unknown>;
      const prefix = `${key}.`;
      for (const path of base.customized) {
        if (!path.startsWith(prefix)) continue;
        const value = getPath(base, path);
        if (value !== undefined) setPath(group, path.slice(prefix.length), value);
      }
      (next as unknown as Record<string, unknown>)[key] = group;
    } else if (patch !== undefined) {
      // 数组/标量同样拷贝，避免 customized 之后改动共享到 PRESETS
      (next as unknown as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(patch));
    }
  }
  return next;
}

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, k) => (acc as Record<string, unknown>)?.[k], obj);
}

function setPath(obj: unknown, path: string, value: unknown) {
  const parts = path.split(".");
  let cur = obj as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur[parts[i]] as Record<string, unknown>;
    if (!cur) return;
  }
  cur[parts[parts.length - 1]] = value;
}

/** 呈现规则：条件 → 可见模块集合 */
export interface SceneRule {
  id: string;
  when: { weekday?: number[]; from?: string; to?: string; fullscreen?: boolean; staleHealth?: boolean };
  visible: ModuleId[];
}

export const DEFAULT_RULES: SceneRule[] = [
  {
    id: "work-hours",
    when: { weekday: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" },
    visible: ["ledger", "health"],
  },
  { id: "night", when: { from: "22:30", to: "07:00" }, visible: [] },
];
