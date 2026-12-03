/**
 * 角色（生肖）花名册。
 *
 * 十二生肖各是一套独立素材：`public/pet/zodiac/<id>_<pose>.webp`。
 * 每个生肖都配齐五态（站 / 走 / 跑 / 睡 / 玩）：鼠、兔、狗是原始套图，
 * 其余九个的走跑睡玩由 `scripts/import_poses.py` 从站姿图派生后抠图入库。
 * 仍然缺的个别姿态由 `resolvePose()` 回退到同生肖的其他姿态——不会串到别的动物身上。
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
}

const asset = (id: SpeciesId, pose: string) => `pet/zodiac/${id}_${pose}.webp`;

function pack(id: SpeciesId, name: string, branch: string): SpeciesDef {
  return {
    id,
    name,
    branch,
    poses: {
      idle: asset(id, "idle"),
      walk: asset(id, "walk"),
      run: asset(id, "run"),
      sleep: asset(id, "sleep"),
      play: asset(id, "play"),
    },
  };
}

export const SPECIES: SpeciesDef[] = [
  pack("rat", "鼠", "子"),
  pack("ox", "牛", "丑"),
  pack("tiger", "虎", "寅"),
  pack("rabbit", "兔", "卯"),
  pack("dragon", "龙", "辰"),
  pack("snake", "蛇", "巳"),
  pack("horse", "马", "午"),
  pack("goat", "羊", "未"),
  pack("monkey", "猴", "申"),
  pack("rooster", "鸡", "酉"),
  pack("dog", "狗", "戌"),
  pack("pig", "猪", "亥"),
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
 * 走/跑互相兜底，睡/玩回落到站姿，其余一律站姿。
 */
export function resolvePose(species: SpeciesDef, state: PetState): string {
  const p = species.poses;
  const order: PetState[] =
    state === "run"
      ? ["run", "walk", "idle"]
      : state === "walk" || state === "crawl"
        // 爬行没有单独素材，借走路姿势慢慢挪，腿在动就不会像贴图平移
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
