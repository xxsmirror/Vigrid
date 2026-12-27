import { clamp01, lerp } from './vfxMath';
import { VFX_CONFIG } from './vfxConfig';

/**
 * 十字星芒纯数据系统（暴击 / 重击 / 远程施法与命中闪光，零 PixiJS 依赖）。
 */

export interface CrossStar {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly color: number;
  readonly sizePx: number;
  ageMs: number;
  readonly lifetimeMs: number;
}

export interface CrossStarSpawnOptions {
  readonly x: number;
  readonly y: number;
  readonly color?: number;
  readonly sizePx: number;
  readonly lifetimeMs: number;
}

export function crossStarProgress(star: CrossStar): number {
  if (!(star.lifetimeMs > 0)) return 1;
  return clamp01(star.ageMs / star.lifetimeMs);
}

export function crossStarAlpha(star: CrossStar): number {
  const t = crossStarProgress(star);
  return 1 - t * t;
}

/** 弹出缩放：前 35% 从 startScale 冲至 peakScale，随后回落至 1。 */
export function crossStarScale(star: CrossStar): number {
  const t = crossStarProgress(star);
  const { startScale, peakScale } = VFX_CONFIG.crossStar;
  if (t < 0.35) {
    return lerp(startScale, peakScale, t / 0.35);
  }
  return lerp(peakScale, 1, clamp01((t - 0.35) / 0.65));
}

export class CrossStarSystem {
  private readonly stars: CrossStar[] = [];
  private nextId = 1;

  spawn(options: CrossStarSpawnOptions): CrossStar | null {
    if (!Number.isFinite(options.x) || !Number.isFinite(options.y)) return null;
    if (!(options.sizePx > 0) || !(options.lifetimeMs > 0)) return null;
    const color = options.color ?? VFX_CONFIG.crossStar.color;
    const star: CrossStar = {
      id: this.nextId++,
      x: options.x,
      y: options.y,
      color,
      sizePx: options.sizePx,
      ageMs: 0,
      lifetimeMs: options.lifetimeMs,
    };
    this.stars.push(star);
    while (this.stars.length > VFX_CONFIG.crossStar.maxActive) {
      this.stars.shift();
    }
    return star;
  }

  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    for (let i = this.stars.length - 1; i >= 0; i--) {
      const star = this.stars[i]!;
      star.ageMs += realDtMs;
      if (star.ageMs >= star.lifetimeMs) {
        this.stars.splice(i, 1);
      }
    }
  }

  getStars(): readonly CrossStar[] {
    return this.stars;
  }

  isActive(): boolean {
    return this.stars.length > 0;
  }

  clear(): void {
    this.stars.length = 0;
  }
}
