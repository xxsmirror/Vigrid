import { clamp01, lerp } from './vfxMath';
import { VFX_CONFIG } from './vfxConfig';

/**
 * 巨型新月刀光纯数据系统（零 PixiJS / DOM 依赖）。
 *
 * 由 CAST_ACTIVATE 事件在施法者前方生成，尺寸约为角色身高的 2~2.5 倍，
 * 按职业主题色染色；生命周期按真实帧间隔衰减（顿帧期间照常播放），
 * reset / clear 可随 seek / replay 瞬间清场。
 */

export interface SlashArc {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  /** 刀光朝向（弧度，0 = 朝右；与挥砍者 facing 对齐）。 */
  readonly angleRad: number;
  readonly color: number;
  readonly sizePx: number;
  ageMs: number;
  readonly lifetimeMs: number;
}

export interface SlashArcSpawnOptions {
  readonly x: number;
  readonly y: number;
  readonly angleRad: number;
  readonly color: number;
  readonly sizePx?: number;
  readonly lifetimeMs?: number;
}

/** 进度 0→1。 */
export function slashArcProgress(arc: SlashArc): number {
  if (!(arc.lifetimeMs > 0)) return 1;
  return clamp01(arc.ageMs / arc.lifetimeMs);
}

/** 不透明度：前 15% 全亮保持峰值，随后线性淡出。 */
export function slashArcAlpha(arc: SlashArc): number {
  const t = slashArcProgress(arc);
  if (t <= 0.15) return 1;
  return 1 - clamp01((t - 0.15) / 0.85);
}

/** 相对基础尺寸的缩放：ease-out 向外张开。 */
export function slashArcScale(arc: SlashArc): number {
  const t = slashArcProgress(arc);
  const eased = 1 - (1 - t) * (1 - t);
  return lerp(VFX_CONFIG.slashArc.startScale, VFX_CONFIG.slashArc.endScale, eased);
}

export class SlashArcSystem {
  private readonly arcs: SlashArc[] = [];
  private nextId = 1;

  spawn(options: SlashArcSpawnOptions): SlashArc | null {
    if (!Number.isFinite(options.x) || !Number.isFinite(options.y)) return null;
    if (!Number.isFinite(options.angleRad)) return null;
    if (!Number.isFinite(options.color)) return null;
    const lifetimeMs = options.lifetimeMs ?? VFX_CONFIG.slashArc.lifetimeMs;
    if (!(lifetimeMs > 0)) return null;
    const sizePx = options.sizePx ?? VFX_CONFIG.slashArc.baseSizePx;
    if (!(sizePx > 0)) return null;

    const arc: SlashArc = {
      id: this.nextId++,
      x: options.x,
      y: options.y,
      angleRad: options.angleRad,
      color: options.color,
      sizePx,
      ageMs: 0,
      lifetimeMs,
    };
    this.arcs.push(arc);
    while (this.arcs.length > VFX_CONFIG.slashArc.maxActive) {
      this.arcs.shift();
    }
    return arc;
  }

  /** 按真实帧间隔推进年龄并清理过期刀光。 */
  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const arc = this.arcs[i]!;
      arc.ageMs += realDtMs;
      if (arc.ageMs >= arc.lifetimeMs) {
        this.arcs.splice(i, 1);
      }
    }
  }

  getArcs(): readonly SlashArc[] {
    return this.arcs;
  }

  isActive(): boolean {
    return this.arcs.length > 0;
  }

  clear(): void {
    this.arcs.length = 0;
  }
}
