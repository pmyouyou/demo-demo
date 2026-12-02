/**
 * 分层骨骼：把一张站姿图拆成 头 / 躯干 / 前腿 / 后腿 / 耳 / 尾，
 * 关节绕锚点旋转驱动。同一套图层在状态之间只改驱动参数，
 * 参数本身按时间连续过渡，因此没有换图、没有断帧。
 */

import { RIG_DATA, type RigKey } from "./rig-data";

export type RigLayer = {
  id: string;
  pivot: readonly [number, number];
  file: string;
  box?: readonly [number, number, number, number];
};

export type RigData = {
  id: string;
  size: number;
  layers: readonly RigLayer[];
};

/** 绘制顺序：从后往前，后排部件先画 */
const ORDER = [
  "tail",
  "legHindFar",
  "legFrontFar",
  "legFar",
  "earL",
  "earR",
  "body",
  "legHindNear",
  "legNear",
  "legFrontNear",
  "head",
];

/** 四腿图层，单独做落地补偿 */
const LEGS = new Set(["legNear", "legFar", "legFrontNear", "legFrontFar", "legHindNear", "legHindFar"]);

/** 每条腿的步态相位差，四条腿依次落地才不会像划船 */
const LEG_PHASE: Record<string, number> = {
  legFrontNear: 0.12,
  legFrontFar: Math.PI + 0.3,
  legHindNear: Math.PI - 0.28,
  legHindFar: -0.1,
  legNear: 0.12,
  legFar: Math.PI + 0.3,
};

/** 每种状态对应的驱动参数；数值越大动作越明显 */
type Drive = {
  rate: number; // 步频（周/秒）
  legF: number; // 前腿摆幅（度）
  legH: number; // 后腿摆幅（度）
  bob: number; // 上下起伏（图高百分比）
  head: number; // 头部反向补偿（度）
  ear: number; // 耳朵惯性摆幅（度）
  tail: number; // 尾巴摆幅（度）
  tilt: number; // 身体前倾（度）
  breath: number; // 呼吸幅度（图高百分比）
  shin: number; // 抬腿时小腿往回折的度数
  float: number; // 低频漂浮幅度（图高百分比），走路像在太空里
  squash: number; // 纵向压缩（1 = 不变）
  headDown: number; // 埋头（度）
};

const DRIVES: Record<string, Partial<Drive>> = {
  idle: { rate: 0.5, legF: 2.5, legH: 2, bob: 0, head: 0.9, ear: 5, tail: 4, tilt: 0, breath: 1.1, shin: 10, float: 1.1, squash: 1, headDown: 0 },
  walk: { rate: 0.5, legF: 30, legH: 26, bob: 0, head: 1.4, ear: 5, tail: 7, tilt: 0.5, breath: 1.2, shin: 8, float: 2.4, squash: 1, headDown: 0 },
  run: { rate: 1.5, legF: 30, legH: 25, bob: 3.2, head: 2.6, ear: 9, tail: 12, tilt: 2.6, breath: 0.3, shin: 40, float: 0.9, squash: 1, headDown: 0 },
  play: { rate: 1.9, legF: 27, legH: 22, bob: 4, head: 2.6, ear: 12, tail: 14, tilt: -1.6, breath: 0.3, shin: 34, float: 1.4, squash: 1, headDown: 0 },
  jump: { rate: 2.2, legF: 12, legH: 10, bob: 13, head: 1.6, ear: 12, tail: 10, tilt: -3.2, breath: 0.2, shin: 46, float: 0.6, squash: 1, headDown: 0 },
  sleep: { rate: 0.34, legF: 0, legH: 0, bob: 0, head: 0.4, ear: 2, tail: 1.5, tilt: 0, breath: 1.7, shin: 6, float: 0.4, squash: 0.95, headDown: 7 },
};

const DEFAULTS: Drive = DRIVES.idle as Drive;

export class Skeleton {
  private data: RigData | null = null;
  private imgs = new Map<string, HTMLImageElement>();
  private ready = false;
  private drive: Drive = { ...DEFAULTS };
  private phase = 0;
  private blinkAt = 0;

  get ok() {
    return this.ready;
  }

  async load(id: string): Promise<boolean> {
    this.ready = false;
    this.data = null;
    this.imgs.clear();
    const data = (RIG_DATA as Record<string, RigData | undefined>)[id as RigKey];
    if (!data) return false;
    const loads = data.layers.map(
      (l) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = () => {
            this.imgs.set(l.id, img);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = `pet/rig/${id}/${l.file}`;
        }),
    );
    await Promise.all(loads);
    if (this.imgs.size === 0) return false;
    this.data = data;
    this.ready = true;
    return true;
  }

  /** 参数向目标值平滑逼近，这一步保证状态切换不跳帧 */
  private ease(target: Drive, dt: number) {
    const k = 1 - Math.exp(-dt / 190);
    const d = this.drive;
    d.rate += (target.rate - d.rate) * k;
    d.legF += (target.legF - d.legF) * k;
    d.legH += (target.legH - d.legH) * k;
    d.bob += (target.bob - d.bob) * k;
    d.head += (target.head - d.head) * k;
    d.ear += (target.ear - d.ear) * k;
    d.tail += (target.tail - d.tail) * k;
    d.tilt += (target.tilt - d.tilt) * k;
    d.breath += (target.breath - d.breath) * k;
    d.shin += (target.shin - d.shin) * k;
    d.float += (target.float - d.float) * k;
    d.squash += (target.squash - d.squash) * k;
    d.headDown += (target.headDown - d.headDown) * k;
  }

  /**
   * 两段腿的蒙皮绘制：把腿图层沿高度切成细条，逐条按所在段的角度摆放。
   * 大腿段绕髋转，小腿段绕膝转，条带连续过渡，膝部不会裂开。
   */
  /**
   * 画一帧。
   * @param groundY 脚底所在的屏幕 y
   * @param pxPerUnit 整图边长对应的屏幕像素
   */
  draw(
    ctx: CanvasRenderingContext2D,
    now: number,
    dt: number,
    state: string,
    groundY: number,
    centerX: number,
    pxPerUnit: number,
    faceDir: number,
  ) {
    const data = this.data;
    if (!data || !this.ready) return;

    const target = { ...DEFAULTS, ...(DRIVES[state] ?? {}) };
    this.ease(target, dt);
    this.phase += (dt / 1000) * this.drive.rate * Math.PI * 2;

    const t = now / 1000;
    const ph = this.phase;
    const d = this.drive;
    const S = data.size;

    // 呼吸：低频轻微高低与横向舒展，任何状态都在
    const breath = Math.sin(t * 1.9) * (d.breath / 100);
    const bob = Math.sin(ph * 2) * 0;
    const hop = Math.abs(Math.sin(ph)) * (d.bob / 100);
    // 低频漂浮：慢起慢落，没有落地的顿感，走起来像在低重力里平移
    const drift = Math.sin(t * 0.8) * (d.float / 100);
    const sway = Math.sin(ph) * 0.6;

    // 眨眼：随机间隔，用快速衰减包络，不做贴图切换
    let blink = 0;
    if (now > this.blinkAt) {
      this.blinkAt = now + 2600 + Math.random() * 4200;
    } else if (this.blinkAt - now < 1500) {
      const p = 1 - (this.blinkAt - now) / 1500;
      blink = 0;
      void p;
    }

    ctx.save();
    ctx.translate(centerX, groundY);
    if (faceDir < 0) ctx.scale(-1, 1);
    // 整体：前倾 + 起伏 + 呼吸
    ctx.rotate(((d.tilt + sway * 0.25) * Math.PI) / 180);
    ctx.translate(0, -(hop + Math.abs(bob)) * S * 0.01 - (breath + drift) * (S / 100));
    ctx.scale(pxPerUnit / S, (pxPerUnit / S) * (d.squash + breath * 0.6));
    ctx.translate(-S / 2, -S);

    const ang: Record<string, number> = {
      head: -Math.sin(ph) * d.head + d.headDown,
      earL: -Math.sin(ph - 0.9) * d.ear,
      earR: -Math.sin(ph - 1.5) * d.ear * 0.8,
      tail: Math.sin(ph * 0.9) * d.tail,
      legNear: Math.sin(ph + 0.12) * d.legF,
      legFar: Math.sin(ph + Math.PI + 0.3) * d.legF * 0.9,
      legFrontNear: Math.sin(ph + 0.12) * d.legF,
      legFrontFar: Math.sin(ph + Math.PI + 0.3) * d.legF * 0.9,
      legHindNear: Math.sin(ph + Math.PI - 0.28) * d.legH,
      legHindFar: Math.sin(ph - 0.1) * d.legH * 0.9,
    };

    const byId = new Map(data.layers.map((l) => [l.id, l]));
    const seq = [...ORDER.filter((id) => byId.has(id)), ...data.layers.map((l) => l.id).filter((id) => !ORDER.includes(id))];

    for (const id of seq) {
      const layer = byId.get(id);
      const img = this.imgs.get(id);
      if (!layer || !img) continue;
      const [bx0, by0, bx1, by1] = layer.box ?? [0, 0, 1, 1];
      const px = layer.pivot[0] * S;
      const py = layer.pivot[1] * S;
      const a = ang[id] ?? 0;
      ctx.save();
      if (LEGS.has(id)) {
        // 整条腿单层绕髋旋转：一张图整体转，腿内部不存在拼缝，
        // 摆出去脚会离地，按摆角补偿一点下沉，让脚掌始终贴着地面滑。
        const rad = (a * Math.PI) / 180;
        const legLen = Math.max(0.02, by1 - layer.pivot[1]) * S;
        const bandH = Math.max(0, by1 - by0) * S;
        ctx.translate(0, legLen * (1 - Math.cos(rad)) * 0.62 - bandH * 0.05);
        ctx.translate(px, py);
        ctx.rotate(rad);
        ctx.translate(-px, -py);
      } else {
        ctx.translate(px, py);
        ctx.rotate((a * Math.PI) / 180);
        ctx.translate(-px, -py);
      }
      ctx.drawImage(img, bx0 * S, by0 * S, (bx1 - bx0) * S, (by1 - by0) * S);
      ctx.restore();
    }
    ctx.restore();
    void blink;
  }
}
