/**
 * 宠物状态与动作契约。
 *
 * 10 个状态：待机 idle / 走 walk / 跑 run / 跳 jump / 爬 crawl / 翻滚 roll /
 * 睡着 sleep / 露肚皮 belly / 独自玩耍 play / 提醒 remind。
 * 行为机只产出 `PetAction`，渲染层只消费它；新增状态时两边都要补，编译期即可发现遗漏。
 */

/** 角色可选的状态；渲染层据此选择姿势形变 */
export type PetState =
  | "idle"
  | "walk"
  | "run"
  | "jump"
  | "crawl"
  | "roll"
  | "sleep"
  | "belly"
  | "play"
  | "remind";

export interface PetAction {
  state: PetState;
  /** 毫秒；0 表示一直保持，直到被下一次设置覆盖 */
  durationMs: number;
  /** 提醒时气泡里显示的图标，emoji 即可 */
  icon?: string;
  /** 走动时的目标横坐标；不传则原地小幅晃动 */
  targetX?: number;
}

export const DEFAULT_ACTION: PetAction = { state: "idle", durationMs: 0 };
