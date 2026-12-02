/** 模块契约：宿主只认这几个字段，模块内部随便怎么实现 */
export type Permission = "keyboard-count" | "health-snapshot" | "notify" | "storage";

export interface SettingField {
  key: string;
  label: string;
  type: "number" | "text" | "boolean" | "time";
  default: unknown;
}

export interface ModuleManifest {
  id: string;
  name: string;
  version: string;
  slot: "compact" | "tall";
  defaultOn: boolean;
  permissions: Permission[];
  settings: SettingField[];
}

/** 卡片上要显示的东西，由模块自己算好，宿主只负责排 */
export interface CardModel {
  title: string;
  /** 主数字，字号最大 */
  primary: string;
  /** 主数字下面的小字，可为空 */
  secondary?: string;
  /** 次级指标，一排最多 4 个 */
  chips?: { label: string; value: string; stale?: boolean }[];
  /** 卡片上的可点操作，由宿主渲染成按钮 */
  actions?: { id: string; label: string }[];
  /** 卡片整体状态色，用于数据过期等 */
  tone?: "normal" | "warn" | "muted";
}

export interface TriggerRequest {
  kind: "rest" | "water" | "focus" | "todo" | "alarm";
  /** 一句话，≤12 字 */
  line: string;
  icon?: string;
}

export interface PetModule {
  manifest: ModuleManifest;
  /** 宿主每 15 秒调一次；不得做网络请求 */
  tick(now: number): Promise<CardModel>;
  /** 模块自检触发条件；回调交给宿主过频控 */
  onTrigger?(emit: (r: TriggerRequest) => void): void;
  /** 宿主把卡片按钮点击回传给模块 */
  onAction?(id: string): void;
  /** 宿主转发的全局事件（目前只有提醒闪烁） */
  onEvent?(name: string, payload: unknown): void;
}
