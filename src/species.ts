/**
 * 角色（生肖）花名册。
 *
 * 十二生肖各是一套独立素材：`public/pet/zodiac/<id>_<pose>.webp`。
 * 目前「鼠 / 兔 / 狗」有完整五态（站 / 走 / 跑 / 睡 / 玩），其余九个只有站姿，
 * 缺的姿态由 `resolvePose()` 回退到同生肖的站姿——不会串到别的动物身上。
 */
import type { PetState } from "./state";

export type SpeciesId =
  | "rat" | "ox" | "tiger" | "rabbit" | "dragon" | "snake"
  | "horse" | "goat" | "monkey" | "rooster" | "dog" | "pig";

export interface SpeciesDef {
  id: SpeciesId;
  /** 展示名 */
  name: string;
  /** 地支 */
  branch: string;
  /** 已有姿态 */
  poses: Partial<Record<PetState, string>>;
  /** 是否已配齐五态 */
  ready: boolean;
}

const asset = (id: SpeciesId, pose: string) => `pet/zodiac/${id}_${pose}.webp`;

function pack(id: SpeciesId, name: string, branch: string, full: boolean): SpeciesDef {
  const base: Partial<Record<PetState, string>> = { idle: asset(id, "idle") };
  if (full) {
    base.walk = asset(id, "walk");
    base.run = asset(id, "run");
    base.sleep = asset(id, "sleep");
    base.play = asset(id, "play");
  }
  return { id, name, branch, poses: base, ready: full };
}

export const SPECIES: SpeciesDef[] = [
  pack("rat", "鼠", "子", true),
  pack("ox", "牛", "丑", false),
  pack("tiger", "虎", "寅", false),
  pack("rabbit", "兔", "卯", true),
  pack("dragon", "龙", "辰", false),
  pack("snake", "蛇", "巳", false),
  pack("horse", "马", "午", false),
  pack("goat", "羊", "未", false),
  pack("monkey", "猴", "申", false),
  pack("rooster", "鸡", "酉", false),
  pack("dog", "狗", "戌", true),
  pack("pig", "猪", "亥", false),
];

export const DEFAULT_SPECIES: SpeciesId = "rabbit";

const STORAGE_KEY = "smartpets.species";

export function speciesById(id: string | null | undefined): SpeciesDef {
  return SPECIES.find((s) => s.id === id) ?? SPECIES.find((s) => s.id === DEFAULT_SPECIES)!;
}

export function loadSpecies(): SpeciesId {
  try {
    return speciesById(localStorage.getItem(STORAGE_KEY)).id;
  } catch {
    return DEFAULT_SPECIES;
  }
}

export function saveSpecies(id: SpeciesId) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* 隐私模式下写不进去，忽略即可 */
  }
}

/**
 * 某个姿态该用哪张图：优先自身，其次近亲姿态，最后站姿。
 * 走/跑互相兜底，睡/玩/其余一律回落到站姿。
 */
export function resolvePose(species: SpeciesDef, state: PetState): string {
  const p = species.poses;
  const order: PetState[] =
    state === "run"
      ? ["run", "walk", "idle"]
      : state === "walk"
        ? ["walk", "run", "idle"]
        : state === "jump"
          // 腾空时用冲刺姿势，四肢舒展，比坐着凭空升起自然
          ? ["run", "walk", "idle"]
          : state === "sleep"
            ? ["sleep", "idle"]
            : state === "play"
              ? ["play", "idle"]
              : ["idle"];
  for (const s of order) {
    const hit = p[s];
    if (hit) return hit;
  }
  return p.idle!;
}
