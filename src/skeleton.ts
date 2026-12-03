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
  "head",
  // 近侧前腿放在头之后：抬头时大腿不会被头挡住只剩一条小腿
  "legFrontNear",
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
  // 兔子主要靠后腿蹬地，前腿只做很小的落地缓冲；摆幅太大反而会从胸下露出边缘
  // 腿不能转，走路的节奏交给「一蹦一蹦」的起伏：bob 是百分比单位，260 约等于屏幕上抬 6px
  walk: { rate: 1.1, legF: 5, legH: 26, bob: 400, head: 1.6, ear: 6, tail: 8, tilt: 1.4, breath: 1.0, shin: 8, float: 40, squash: 1, headDown: 0 },
  run: { rate: 1.5, legF: 6, legH: 25, bob: 3.2, head: 2.6, ear: 9, tail: 12, tilt: 2.6, breath: 0.3, shin: 40, float: 0.9, squash: 1, headDown: 0 },
  play: { rate: 1.9, legF: 27, legH: 22, bob: 4, head: 2.6, ear: 12, tail: 14, tilt: -1.6, breath: 0.3, shin: 34, float: 1.4, squash: 1, headDown: 0 },
  jump: { rate: 2.2, legF: 3, legH: 10, bob: 13, head: 1.6, ear: 12, tail: 10, tilt: -3.2, breath: 0.2, shin: 46, float: 0.6, squash: 1, headDown: 0 },
  sleep: { rate: 0.34, legF: 0, legH: 0, bob: 0, head: 0.4, ear: 2, tail: 1.5, tilt: 0, breath: 1.7, shin: 6, float: 0.4, squash: 0.95, headDown: 7 },
};

const DEFAULTS: Drive = DRIVES.idle as Drive;

export class Skeleton {
  private data: RigData | null = null;
  private imgs = new Map<string, HTMLImageElement>();
  private ready = false;
  private drive: Drive = { ...DEFAULTS };
  private phase = 0;
  private blinkStart = -1;
  private nextBlinkAt = 0;
  private micro: { name: string; start: number; until: number } | null = null;
  private nextMicroAt = 0;

  get ok() {
    return this.ready;
  }

  /** 本地预览用：立刻播放一个待机小动作 */
  forceMicro(name: string, now = performance.now()) {
    this.micro = { name, start: now, until: now + 1200 };
    this.nextMicroAt = now + 5000;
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

    // 眨眼：随机间隔 + 150ms 闭合包络；睡觉时保持闭眼
    let blink = state === "sleep" ? 1 : 0;
    if (state !== "sleep") {
      if (!this.nextBlinkAt) this.nextBlinkAt = now + 1800 + Math.random() * 2600;
      if (now >= this.nextBlinkAt && this.blinkStart < 0) {
        this.blinkStart = now;
        this.nextBlinkAt = now + 2600 + Math.random() * 4200;
      }
      if (this.blinkStart >= 0) {
        const p = (now - this.blinkStart) / 150;
        if (p >= 1) this.blinkStart = -1;
        else blink = Math.sin(p * Math.PI);
      }
    }

    // 待机小动作：只在 idle 时叠加，避免和走跑跳的关节驱动打架
    if (state === "idle") {
      if (!this.micro && now > this.nextMicroAt) {
        const names = ["earFlick", "headTilt", "hop", "wave", "stretch", "look", "groom", "tailWag"];
        const name = names[Math.floor(Math.random() * names.length)];
        const until = now + 900 + Math.random() * 800;
        this.micro = { name, start: now, until };
        this.nextMicroAt = until + 4200 + Math.random() * 5200;
      }
      if (this.micro && now > this.micro.until) this.micro = null;
    } else {
      this.micro = null;
    }
    const micro = this.micro?.name ?? "";
    const mt = this.micro ? (now - this.micro.start) / 1000 : 0;
    let extraHop = 0;
    let extraSquash = 1;
    let extraTilt = 0;

    ctx.save();
    ctx.translate(centerX, groundY);
    if (faceDir < 0) ctx.scale(-1, 1);
    // 整体：前倾 + 起伏 + 呼吸
    ctx.rotate(((d.tilt + extraTilt + sway * 0.25) * Math.PI) / 180);
    ctx.translate(0, -(hop + Math.abs(bob)) * S * 0.01 - (breath + drift + extraHop) * (S / 100));
    ctx.scale(pxPerUnit / S, (pxPerUnit / S) * (d.squash + breath * 0.6) * extraSquash);
    ctx.translate(-S / 2, -S);

    // 四条腿一律不转。这套素材的腿和身体是同一层画出来的，
    // 切开后腿层与身体带着互补的硬边，只要绕关节转一点，
    // 硬边就会被甩到轮廓外面变成悬空细条；静止不转则严丝合缝。
    // 走路的律动改由整体起伏、前倾、耳朵与尾巴承担。
    const ang: Record<string, number> = {
      head: -Math.sin(ph) * d.head + d.headDown,
      earL: -Math.sin(ph - 0.9) * d.ear,
      earR: -Math.sin(ph - 1.5) * d.ear * 0.8,
      tail: Math.sin(ph * 0.9) * d.tail,
      legNear: 0,
      legFar: 0,
      legFrontNear: 0,
      legFrontFar: 0,
      legHindNear: 0,
      legHindFar: 0,
    };

    // 小动作只改头部/耳朵/尾巴的角度与轻微形变，不碰腿、不新增图层
    if (micro === "earFlick") {
      ang.earL += Math.sin(mt * 22) * 11;
      ang.earR += Math.sin(mt * 22 + 0.8) * 9;
    } else if (micro === "headTilt") {
      ang.head += Math.sin(mt * 3.2) * 4;
      ang.earL += Math.sin(mt * 3.2) * 2;
      ang.earR += Math.sin(mt * 3.2) * 2;
    } else if (micro === "hop") {
      extraHop = Math.abs(Math.sin(mt * 7)) * 3.2;
      ang.earL -= Math.abs(Math.sin(mt * 7)) * 4;
      ang.earR -= Math.abs(Math.sin(mt * 7)) * 4;
    } else if (micro === "wave") {
      // 抬爪做不了（会穿模），改成竖起身子晃耳朵，同样有"打招呼"的意思
      extraSquash = 1.02;
      extraHop = Math.abs(Math.sin(mt * 5)) * 1.6;
      ang.earL += Math.sin(mt * 9) * 8;
      ang.earR -= Math.sin(mt * 9) * 6;
      ang.tail += Math.sin(mt * 9) * 10;
    } else if (micro === "stretch") {
      extraSquash = 1.03;
      ang.head -= 3;
      ang.earL -= 4;
      ang.earR -= 4;
    } else if (micro === "look") {
      ang.head += Math.sin(mt * 3.4) * 6;
      ang.earL += Math.sin(mt * 3.4) * 3;
    } else if (micro === "groom") {
      ang.head += 7;
      ang.earL += Math.sin(mt * 10) * 5;
    } else if (micro === "tailWag") {
      ang.tail += Math.sin(mt * 15) * 16;
    }

    const hidden = new Set((new URLSearchParams(location.search).get("hide") ?? "").split(",").filter(Boolean));
    const byId = new Map(data.layers.map((l) => [l.id, l]));
    const seq = [...ORDER.filter((id) => byId.has(id)), ...data.layers.map((l) => l.id).filter((id) => !ORDER.includes(id))];

    for (const id of seq) {
      if (hidden.has(id)) continue;
      const layer = byId.get(id);
      const img = this.imgs.get(id);
      if (!layer || !img) continue;
      const [bx0, by0, bx1, by1] = layer.box ?? [0, 0, 1, 1];
      const px = layer.pivot[0] * S;
      const py = layer.pivot[1] * S;
      const a = ang[id] ?? 0;
      ctx.save();
      // 腿层没有摆角，必须原样贴回身体切口；旧版这里还有一段"落地补偿"的位移，
      // 会在 0 度时也把腿整体往上推，等于自己制造错位。
      if (a !== 0 || !LEGS.has(id)) {
        ctx.translate(px, py);
        ctx.rotate((a * Math.PI) / 180);
        ctx.translate(-px, -py);
      }
      ctx.drawImage(img, bx0 * S, by0 * S, (bx1 - bx0) * S, (by1 - by0) * S);
      ctx.restore();
    }

    // 眨眼/闭眼：只对兔子做眼睑覆盖。眼睛是头部图里的固定位置，
    // 这里在同一套头部变换下补一层毛色椭圆 + 下弯眼线，不切图、不产生接缝。
    const headLayer = byId.get("head");
    if (data.id === "rabbit" && headLayer && blink > 0.02) {
      const [hx0, hy0, hx1, hy1] = headLayer.box ?? [0, 0, 1, 1];
      const hw = (hx1 - hx0) * S;
      const hh = (hy1 - hy0) * S;
      const eyeY = hy0 * S + hh * 0.485;
      const eyeLX = hx0 * S + hw * 0.27;
      const eyeRX = hx0 * S + hw * 0.57;
      const eyeR = hw * 0.082;
      const [hpx, hpy] = headLayer.pivot;
      ctx.save();
      ctx.translate(hpx * S, hpy * S);
      ctx.rotate(((ang.head ?? 0) * Math.PI) / 180);
      ctx.translate(-hpx * S, -hpy * S);
      for (const ex of [eyeLX, eyeRX]) {
        ctx.fillStyle = "#f3ede7";
        ctx.beginPath();
        ctx.ellipse(ex, eyeY, eyeR * 1.7, eyeR * (0.2 + blink * 0.95), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#5a3a32";
        ctx.lineWidth = Math.max(1, S * 0.006);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(ex, eyeY, eyeR * 1.35, Math.PI * 0.16, Math.PI * 0.84);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }
}
