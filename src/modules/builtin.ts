/** 四个内置模块：只产出 CardModel 与本地数据，不碰 DOM、不管排布 */
import { getSnapshot } from "../healthData";
import { readReminderSummary } from "../reminder";
import { getModuleSetting } from "./settings";
import { register } from "./registry";
import type { CardModel, PetModule } from "./types";

/* ── health：现有指标卡就是它的卡片，宿主不重复渲染 ───────── */
export const healthModule: PetModule = {
  manifest: {
    id: "health",
    name: "健康指标",
    version: "0.1.0",
    slot: "compact",
    defaultOn: true,
    permissions: ["health-snapshot"],
    settings: [],
  },
  async tick(): Promise<CardModel> {
    const snap = getSnapshot();
    return {
      title: "健康指标",
      primary: snap?.steps ? snap.steps.toLocaleString("zh-CN") : "—",
      secondary: "步数",
      tone: snap?.stale ? "muted" : "normal",
    };
  },
};

/* ── todo：本机三条待办 ─────────────────────────────────── */
interface TodoItem {
  id: number;
  text: string;
  done: boolean;
}

const TODO_KEY = "smartpets.module.todo.items";

function loadTodos(): TodoItem[] {
  try {
    const raw = localStorage.getItem(TODO_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TodoItem[]).slice(0, 3) : [];
  } catch {
    return [];
  }
}

function saveTodos(items: TodoItem[]) {
  try {
    localStorage.setItem(TODO_KEY, JSON.stringify(items.slice(0, 3)));
  } catch {
    /* 隐私模式忽略 */
  }
}

export const todoModule: PetModule = {
  manifest: {
    id: "todo",
    name: "今日待办",
    version: "0.1.0",
    slot: "compact",
    defaultOn: false,
    permissions: ["storage"],
    settings: [],
  },
  async tick(): Promise<CardModel> {
    const items = loadTodos();
    const done = items.filter((i) => i.done).length;
    return {
      title: "今日待办",
      primary: items.length ? `${done}/${items.length}` : "—",
      secondary: items.length ? "已完成" : "点 + 添加一条",
      chips: items.slice(0, 3).map((i) => ({ label: i.text, value: i.done ? "✓" : "·" })),
      actions: [
        ...(items.length < 3 ? [{ id: "add", label: "+" }] : []),
        ...(items.some((i) => !i.done) ? [{ id: "next", label: "完成" }] : []),
        ...(done ? [{ id: "clear", label: "清理" }] : []),
      ],
      tone: items.length && done === items.length ? "normal" : "muted",
    };
  },
  onAction(id: string) {
    const items = loadTodos();
    if (id === "add" && items.length < 3) {
      items.push({ id: Date.now(), text: "新待办", done: false });
    } else if (id === "next") {
      const next = items.find((i) => !i.done);
      if (next) next.done = true;
    } else if (id === "clear") {
      saveTodos(items.filter((i) => !i.done));
      return;
    }
    saveTodos(items);
  },
};

/* ── ledger：按月薪粗算今天的额度 ───────────────────────── */
export const ledgerModule: PetModule = {
  manifest: {
    id: "ledger",
    name: "今日额度",
    version: "0.1.0",
    slot: "compact",
    defaultOn: false,
    permissions: ["storage"],
    settings: [
      { key: "salary", label: "月薪（元）", type: "number", default: 0 },
      { key: "workdays", label: "每月工作日", type: "number", default: 21.75 },
      { key: "target", label: "今日目标（元）", type: "number", default: 0 },
    ],
  },
  async tick(): Promise<CardModel> {
    const salary = Number(getModuleSetting("ledger", "salary", 0)) || 0;
    const workdays = Math.max(1, Number(getModuleSetting("ledger", "workdays", 21.75)) || 21.75);
    const target = Number(getModuleSetting("ledger", "target", 0)) || 0;
    const daily = salary / workdays;
    const chips: CardModel["chips"] = [];
    if (target > 0) chips.push({ label: "目标", value: `¥${target.toFixed(0)}` });
    return {
      title: "今日额度",
      primary: salary > 0 ? `¥${daily.toFixed(0)}` : "未设置",
      secondary: salary > 0 ? `月薪 ¥${salary.toFixed(0)}` : "在设置里填月薪",
      chips,
      tone: salary > 0 ? "normal" : "muted",
    };
  },
};

/* ── reminder：今日提醒次数 + 闪烁反馈 ───────────────────── */
let flashedAt = 0;
let flashKind = "";

export const reminderModule: PetModule = {
  manifest: {
    id: "reminder",
    name: "提醒记录",
    version: "0.1.0",
    slot: "compact",
    defaultOn: false,
    permissions: ["notify"],
    settings: [],
  },
  async tick(): Promise<CardModel> {
    const summary = readReminderSummary();
    const fresh = Date.now() - flashedAt < 8_000;
    return {
      title: "提醒记录",
      primary: `${summary.firedToday} 次`,
      secondary: fresh ? `刚刚：${flashKind || "提醒"}` : "今日已提醒",
      chips: [{ label: "下次喝水", value: `${Math.max(0, Math.round((Date.now() - summary.waterAt) / 60_000))} 分前` }],
      tone: fresh ? "warn" : "normal",
    };
  },
  onEvent(name: string, payload: unknown) {
    if (name !== "smartpets://reminder-flash") return;
    flashedAt = Date.now();
    const kind = (payload as { kind?: string } | undefined)?.kind;
    flashKind = kind === "rest" ? "久坐" : kind === "water" ? "喝水" : kind === "focus" ? "专注" : "提醒";
  },
};

export const BUILTIN_MODULES: PetModule[] = [
  healthModule,
  todoModule,
  ledgerModule,
  reminderModule,
];

/** 幂等注册：指标窗与设置窗都可能需要模块清单 */
export function registerBuiltins() {
  for (const mod of BUILTIN_MODULES) {
    try {
      register(mod);
    } catch {
      /* 已注册 */
    }
  }
}
