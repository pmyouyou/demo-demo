/**
 * 宠物渲染层 · 精灵图版。
 *
 * 一只猫的十张实拍级 3D 渲染图（同一只猫、同一套光照），每张是一个全身姿势：
 * 站立 / 走 / 跑 / 跳 / 爬 / 翻滚 / 睡 / 露肚皮 / 玩毛线 / 抬爪。
 * 渲染层只负责「把当前状态的图摆到正确的位置、做出正确的律动」，
 * 不再画矢量——真猫的毛、眼睛高光、体感体积交给素材本身。
 *
 * 行为机（main.ts）只调用 setState / draw / setGaze / setTheme / poke。
 */

import type { PetState } from "./state";
import { loadSpecies, speciesById, resolvePose, type SpeciesDef, type SpeciesId } from "./species";
import { Skeleton } from "./skeleton";

/**
 * 这几个状态姿势跨度太大，整图比骨骼更像“那个动作”：
 * 玩毛线、睡觉、露肚皮、提醒都保留原图；跑有专门的冲刺姿势图，
 * 整图的腾空感比骨骼版走路姿势强得多，也一并没有穿模风险。
 * 只有走用骨骼——那套图本来就是走姿，耳朵和尾巴能动起来。
 */
const STATIC_STATES = new Set(["idle", "sleep", "roll", "play", "belly", "remind", "run", "jump"]);

/** 一只猫的姿势图。fit 决定以高还是以宽为基准对齐，避免低伏姿势被放大 */
interface Pose {
  src: string;
  fit: "h" | "w";
  /** 基准尺寸（px，按 340 宽窗口标定） */
  size: number;
}

/** 各姿态的绘制高度（px，按 340 宽窗口标定） */
const POSE_SIZE: Record<PetState, number> = {
  idle: 196,
  walk: 184,
  run: 178,
  jump: 196,
  crawl: 176,
  roll: 188,
  sleep: 172,
  belly: 186,
  play: 186,
  remind: 196,
};

/** 律动参数：bob 上下起伏幅度、rate 频率、rock 摇摆角度、breathe 呼吸缩放 */
const MOTION: Record<PetState, { bob: number; rate: number; rock: number; breathe: number }> = {
  idle: { bob: 1.6, rate: 1.5, rock: 0, breathe: 0.014 },
  walk: { bob: 1.4, rate: 1.45, rock: 0, breathe: 0 },
  run: { bob: 3.6, rate: 5.2, rock: 2.0, breathe: 0 },
  jump: { bob: 0, rate: 3.4, rock: 0, breathe: 0 },
  crawl: { bob: 1.4, rate: 3.6, rock: 0.7, breathe: 0 },
  roll: { bob: 0, rate: 1.6, rock: 0, breathe: 0 },
  sleep: { bob: 0, rate: 0.55, rock: 0, breathe: 0.032 },
  belly: { bob: 1.2, rate: 0.9, rock: 2.4, breathe: 0.02 },
  play: { bob: 3.2, rate: 4.4, rock: 2.6, breathe: 0 },
  remind: { bob: 2.2, rate: 2.6, rock: 0, breathe: 0.008 },
};

/** 步态序列规格：一张图里横向排 8 个相位 */
const FRAME_W = 300;
const FRAME_H = 234;
const SHEET_COLS = 17;
const SHEET_ROWS = 5;
/** 一张雪碧图里的实际帧数（85 帧步态，按相位取整，不叠合） */
const SHEET_FRAMES = 85;
/** 换姿势时的交叉淡化时长（ms） */
const FADE_MS = 240;

/** 主题现在是对精灵图做色彩映射，不再换毛色 */
const FILTERS: Record<string, string> = {
  sakura: "saturate(1.04) contrast(1.02)",
  cream: "saturate(0.98) brightness(1.03) hue-rotate(8deg)",
  mist: "saturate(0.72) brightness(1.02) hue-rotate(158deg)",
  night: "saturate(0.6) brightness(0.78) hue-rotate(198deg)",
};

interface Sprite {
  img: HTMLImageElement;
  ok: boolean;
}

function loadSprite(src: string): Sprite {
  const img = new Image();
  const sprite: Sprite = { img, ok: false };
  img.decoding = "async";
  img.onload = () => {
    sprite.ok = true;
  };
  img.src = src;
  return sprite;
}

export class PetRig {
  private sprites = new Map<string, Sprite>();
  private species: SpeciesDef = speciesById(loadSpecies());
  private theme = "sakura";
  private state: PetState = "idle";
  private stateAt = 0;
  private gaze = { dx: 0, dy: 0 };
  /** 视线分档平滑用的展示值 */
  private gazeShown = 0;
  private pokes: { at: number; x: number; y: number }[] = [];

  private travel = 0;
  private skel = new Skeleton();
  private skelFor = "";
  private skelToken = 0;
  /** 待机原图的小动作：只做整体位移/倾斜/压缩，不切图、不拼关节 */
  private idleMicro: { name: string; start: number; until: number } | null = null;
  private nextIdleMicro = 0;

  constructor() {
    this.warmup();
    this.loadRig();
  }

  /** 给当前生肖装骨骼；没有配套图就继续用整图 */
  private loadRig() {
    const id = this.species.id;
    if (this.skelFor === id) return;
    this.skelFor = id;
    const token = ++this.skelToken;
    void this.skel.load(id).then((ok) => {
      if (token !== this.skelToken) return;
      if (!ok) this.skelFor = "";
    });
  }

  /** 预载当前生肖用到的所有图 */
  private warmup() {
    for (const src of Object.values(this.species.poses)) {
      if (src) this.sprite(src);
    }
  }

  /** 换生肖：清掉旧图，重载新的一套 */
  setSpecies(id: SpeciesId) {
    if (id === this.species.id) return;
    this.species = speciesById(id);
    this.sprites.clear();
    this.warmup();
    this.loadRig();
  }

  /**
   * 这个生肖有没有专门的走/跑姿势图。
   * 没有的话，位移状态会拿站姿图平移，看起来就是「滑步」——行为机据此禁掉走动。
   */
  canTravel(): boolean {
    return Boolean(this.species.poses.walk);
  }

  private sprite(src: string): Sprite {
    let s = this.sprites.get(src);
    if (!s) {
      s = loadSprite(src);
      this.sprites.set(src, s);
    }
    return s;
  }

  /** 切换状态；faceDir 由行为机给出，决定朝向 */
  setState(next: PetState, at = performance.now(), _faceDir = 1) {
    if (next !== this.state) {
      this.state = next;
      this.stateAt = at;
      this.travel = 0;
    }
  }

  setTheme(theme: string) {
    this.theme = theme;
  }

  /** 本地预览用：强制播放一个待机小动作 */
  forceMicro(name: string, now = performance.now()) {
    this.idleMicro = { name, start: now, until: now + 1400 };
    this.nextIdleMicro = now + 5000;
  }

  /** 面板相对宠物中心的方向，已归一化到 [-1,1] */
  setGaze(dx: number, dy: number) {
    this.gaze.dx = Math.max(-1, Math.min(1, dx));
    this.gaze.dy = Math.max(-1, Math.min(1, dy));
  }

  /** 摸一下：冒个小爱心 */
  poke(at = performance.now()) {
    this.pokes.push({ at, x: 0.5, y: 0.42 });
    if (this.pokes.length > 6) this.pokes.shift();
  }

  draw(
    ctx: CanvasRenderingContext2D,
    now: number,
    dt: number,
    w: number,
    h: number,
    x: number,
    faceDir: number,
  ) {
    ctx.clearRect(0, 0, w, h);
    const groundY = h - 46;
    const t = now / 1000;
    const elapsed = now - this.stateAt;
    const motion = MOTION[this.state];

    // 待机小动作：只在原图路径生效，绝不改关节，因此不会出现穿模
    if (this.state === "idle") {
      if (!this.idleMicro && now > this.nextIdleMicro) {
        const names = ["peek", "hop", "sway", "perk"];
        const name = names[Math.floor(Math.random() * names.length)];
        this.idleMicro = { name, start: now, until: now + 900 + Math.random() * 700 };
        this.nextIdleMicro = this.idleMicro.until + 4200 + Math.random() * 5200;
      }
      if (this.idleMicro && now > this.idleMicro.until) this.idleMicro = null;
    } else {
      this.idleMicro = null;
    }
    const micro = this.idleMicro?.name ?? "";
    const mt = this.idleMicro ? (now - this.idleMicro.start) / 1000 : 0;
    let idleHop = 0;
    let idleTilt = 0;
    let idleSway = 0;
    let idleSquash = 1;
    if (micro === "peek") {
      idleTilt = Math.sin(mt * 3.2) * 2.4;
      idleSway = Math.sin(mt * 3.2) * 2.2;
    } else if (micro === "hop") {
      idleHop = Math.abs(Math.sin(mt * 7)) * 7;
      idleSquash = 1 + Math.sin(mt * 7) * 0.012;
    } else if (micro === "sway") {
      idleTilt = Math.sin(mt * 3.6) * 3.2;
    } else if (micro === "perk") {
      idleTilt = Math.sin(mt * 2.2) * 1.2;
      idleSquash = 1.012;
    }

    // 视线分档做一点迟滞，避免面板小幅移动时换图抖动
    this.gazeShown += (this.gaze.dx - this.gazeShown) * Math.min(1, dt / 220);
    const pose = this.poseFor();

    // 位移动画按实际走过的路程推进相位，走得越快步频越高
    this.travel += dt;
    const phase =
      this.state === "walk" || this.state === "run" || this.state === "crawl"
        ? (this.travel / 1000) * motion.rate * Math.PI * 2
        : t * motion.rate * Math.PI * 2;

    let bob = Math.abs(Math.sin(phase)) * motion.bob;
    const rock = Math.sin(phase) * motion.rock;
    let breathe = 1 + Math.sin(t * motion.rate * Math.PI * 2) * motion.breathe;
    let spin = 0;
    let lift = 0;

    if (this.state === "jump") {
      // 起跳—滞空—落地压缩，900ms 一轮
      const p = (elapsed % 900) / 900;
      const arc = Math.sin(Math.min(1, p / 0.72) * Math.PI);
      lift = arc * 34;
      bob = 0;
      breathe = p > 0.86 ? 1 - 0.05 * Math.sin(((p - 0.86) / 0.14) * Math.PI) : 1;
    } else if (this.state === "roll") {
      // 侧身翻滚：整张图缓慢转一圈，看起来就是在滚
      spin = ((elapsed % 1700) / 1700) * Math.PI * 2;
      lift = Math.abs(Math.sin(spin)) * 6;
    }

    // 有骨骼就走关节驱动：同一套图层，参数连续过渡，不换图
    if (this.skel.ok && !STATIC_STATES.has(this.state)) {
      const size = POSE_SIZE[this.state] ?? 196;
      this.shadow(ctx, x, groundY + 2, size * 0.42, 0);
      ctx.save();
      ctx.filter = FILTERS[this.theme] ?? FILTERS.sakura;
      this.skel.draw(ctx, now, dt, this.state, groundY, x, size, faceDir);
      ctx.restore();
      this.hearts(ctx, now, x, groundY - size * 0.94);
      return;
    }

    const sprite = this.sprite(pose.src);
    if (!sprite.ok) return;

    const anchorX = x + idleSway;
    const anchorY = groundY - lift - bob - idleHop;
    const scale = this.poseScale(pose, sprite.img, w, h) * breathe * idleSquash;
    const isSheet = sprite.img.naturalWidth === FRAME_W * SHEET_COLS;
    const drawW = (isSheet ? FRAME_W : sprite.img.naturalWidth) * scale;
    const drawH = (isSheet ? FRAME_H : sprite.img.naturalHeight) * scale;

    this.shadow(ctx, anchorX, groundY + 2, drawW * 0.42, lift);

    ctx.save();
    ctx.filter = FILTERS[this.theme] ?? FILTERS.sakura;
    ctx.translate(anchorX, anchorY);
    if (faceDir < 0) ctx.scale(-1, 1);
    if (spin) ctx.rotate(spin);
    else if (rock) ctx.rotate((rock * Math.PI) / 180);
    // 看向面板时轻微侧倾，头跟着焦点走
    if (this.state === "idle" || this.state === "belly" || this.state === "remind") {
      ctx.rotate(((this.gaze.dy * -1.4 + idleTilt) * Math.PI) / 180);
    }

    if (this.state === "walk" && isSheet) {
      // 85 帧步态按相位取整，单帧绘制：没有叠合、没有半透明，画面不会闪
      let idx = Math.floor((phase / (Math.PI * 2)) * SHEET_FRAMES) % SHEET_FRAMES;
      if (idx < 0) idx += SHEET_FRAMES;
      const sx = (idx % SHEET_COLS) * FRAME_W;
      const sy = Math.floor(idx / SHEET_COLS) * FRAME_H;
      ctx.drawImage(
        sprite.img, sx, sy, FRAME_W, FRAME_H,
        -drawW / 2, -drawH, drawW, drawH,
      );
    } else {
      ctx.drawImage(sprite.img, -drawW / 2, -drawH, drawW, drawH);
    }
    ctx.restore();

    if (this.state === "sleep") this.zzz(ctx, now, anchorX + drawW * 0.24, anchorY - drawH * 0.62);
    this.hearts(ctx, now, anchorX, anchorY - drawH * 0.94);
  }

  /** 某个姿势在窗口里的绘制倍率 */
  private poseScale(pose: Pose, img: HTMLImageElement, w: number, h: number) {
    const sheet = img.naturalWidth === FRAME_W * SHEET_COLS;
    const iw = sheet ? FRAME_W : img.naturalWidth;
    const ih = sheet ? FRAME_H : img.naturalHeight;
    // 蜷着睡、四脚腾空的姿势是横着长的，只按高度缩放会把窗口撑破，
    // 所以宽度也设一道上限，取两者更小的那个。
    const byH = pose.size / ih;
    const byW = (w * 0.94) / iw;
    return Math.min(byH, byW) * this.scaleFactor(w, h);
  }

  /** 窗口尺寸变化时整体等比缩放，基准是 340×340 */
  private scaleFactor(w: number, h: number) {
    const s = Math.min(w / 340, h / 340);
    return Math.max(0.55, Math.min(1.35, s));
  }

  private poseFor(): Pose {
    return { src: resolvePose(this.species, this.state), fit: "h", size: POSE_SIZE[this.state] ?? 196 };
  }

  private shadow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, lift: number) {
    const alpha = Math.max(0.05, 0.16 - lift / 260);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(40,32,44,${alpha})`);
    g.addColorStop(1, "rgba(40,32,44,0)");
    ctx.save();
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private zzz(ctx: CanvasRenderingContext2D, now: number, x: number, y: number) {
    ctx.save();
    ctx.fillStyle = "rgba(120,104,132,0.72)";
    ctx.font = "600 15px -apple-system, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    for (let i = 0; i < 3; i++) {
      const p = (now / 2400 + i / 3) % 1;
      ctx.globalAlpha = 0.75 * (1 - p);
      ctx.fillText("z", x + p * 14, y - p * 42 - i * 4);
    }
    ctx.restore();
  }

  /**
   * 摸一下冒的爱心：位置跟着宠物当前站位，不写死在窗口中央。
   * 用路径画而不是文字符号——白毛上 16px 的 ♥ 基本看不见，这里加白描边和投影才浮得起来。
   */
  private hearts(ctx: CanvasRenderingContext2D, now: number, x: number, y: number) {
    this.pokes = this.pokes.filter((p) => now - p.at < 1100);
    for (const p of this.pokes) {
      const k = (now - p.at) / 1100;
      const pop = 1 + 0.22 * Math.sin(Math.min(1, k * 3.2) * Math.PI);
      const s = 11 * pop;
      const cx = x + (p.x - 0.5) * 46 + k * 14;
      const cy = y - 10 - k * 46;
      ctx.save();
      ctx.globalAlpha = 0.95 * (1 - k * k);
      ctx.beginPath();
      ctx.moveTo(cx, cy + s * 0.4);
      ctx.bezierCurveTo(cx - s * 1.15, cy - s * 0.35, cx - s * 0.45, cy - s * 1.05, cx, cy - s * 0.32);
      ctx.bezierCurveTo(cx + s * 0.45, cy - s * 1.05, cx + s * 1.15, cy - s * 0.35, cx, cy + s * 0.4);
      ctx.closePath();
      const g = ctx.createLinearGradient(cx, cy - s, cx, cy + s);
      g.addColorStop(0, "#ff9db4");
      g.addColorStop(1, "#f0557d");
      ctx.fillStyle = g;
      ctx.shadowColor = "rgba(180,60,95,0.35)";
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 1;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.stroke();
      ctx.restore();
    }
  }
}
