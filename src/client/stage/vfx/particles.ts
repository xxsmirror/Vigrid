import type { Prng } from '../../../types/combat';
import { clamp01, clampRange, lerp } from './vfxMath';
import { VFX_CONFIG } from './vfxConfig';

export type ParticleKind = 'spark' | 'shard' | 'debris';

/** 单个粒子（纯数据，渲染层每帧按此重绘）。 */
export interface Particle {
  readonly kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 线性阻尼系数（1/s）：速度按 exp(-drag * dt) 衰减。 */
  readonly dragPerSec: number;
  readonly sizePx: number;
  rotationRad: number;
  readonly spinRadPerSec: number;
  ageMs: number;
  readonly lifetimeMs: number;
  readonly color: number;
}

/** 撞墙 / 破盾 / 击倒的扩散冲击波环。 */
export interface ShockwaveRing {
  readonly x: number;
  readonly y: number;
  readonly startRadiusPx: number;
  readonly endRadiusPx: number;
  ageMs: number;
  readonly lifetimeMs: number;
  readonly color: number;
  readonly lineWidthPx: number;
}

export interface BurstSpawnOptions {
  readonly kind: ParticleKind;
  readonly x: number;
  readonly y: number;
  readonly count: number;
  readonly speedMinPxPerSec: number;
  readonly speedMaxPxPerSec: number;
  readonly lifeMinMs: number;
  readonly lifeMaxMs: number;
  readonly sizeMinPx: number;
  readonly sizeMaxPx: number;
  readonly colors: readonly number[];
  readonly dragPerSec: number;
  /** 扇形中心角（弧度）；默认全向 2π 时忽略。 */
  readonly baseAngleRad?: number;
  /** 扇形张角（弧度）；默认 2π 全向。 */
  readonly spreadRad?: number;
  readonly spinMaxRadPerSec?: number;
}

export interface RingSpawnOptions {
  readonly x: number;
  readonly y: number;
  readonly startRadiusPx: number;
  readonly endRadiusPx: number;
  readonly lifetimeMs: number;
  readonly color: number;
  readonly lineWidthPx: number;
}

/** 粒子年龄归一化进度 0~1。 */
export function particleProgress(particle: Particle): number {
  if (!(particle.lifetimeMs > 0)) return 1;
  return clamp01(particle.ageMs / particle.lifetimeMs);
}

/** 粒子不透明度：线性淡出。 */
export function particleAlpha(particle: Particle): number {
  return 1 - particleProgress(particle);
}

/** 扩散环进度 0~1。 */
export function ringProgress(ring: ShockwaveRing): number {
  if (!(ring.lifetimeMs > 0)) return 1;
  return clamp01(ring.ageMs / ring.lifetimeMs);
}

/** 扩散环半径：ease-out 扩张（前期快、后期慢）。 */
export function ringRadius(ring: ShockwaveRing): number {
  const t = ringProgress(ring);
  const eased = 1 - (1 - t) * (1 - t);
  return lerp(ring.startRadiusPx, ring.endRadiusPx, eased);
}

/** 扩散环不透明度：线性淡出。 */
export function ringAlpha(ring: ShockwaveRing): number {
  return 1 - ringProgress(ring);
}

function randomRange(rng: Prng, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin;
  const lo = Math.min(safeMin, safeMax);
  const hi = Math.max(safeMin, safeMax);
  return lo + rng.next() * (hi - lo);
}

/**
 * 确定性粒子与冲击波系统（零 PixiJS 依赖）。
 * 使用注入的 Prng 生成散布，支持定向上限淘汰，所有对象在生命周期结束后自动清理。
 */
export class ParticleSystem {
  private readonly rng: Prng;
  private readonly particles: Particle[] = [];
  private readonly rings: ShockwaveRing[] = [];

  constructor(rng: Prng) {
    this.rng = rng;
  }

  /** 生成一簇径向或扇形粒子。 */
  spawnBurst(options: BurstSpawnOptions): void {
    const count = Number.isFinite(options.count)
      ? Math.max(0, Math.trunc(options.count))
      : 0;
    if (count <= 0) return;
    if (!Number.isFinite(options.x) || !Number.isFinite(options.y)) return;

    const palette =
      options.colors.length > 0 ? options.colors : [VFX_CONFIG.particles.ringDefaultColor];
    const spread = Number.isFinite(options.spreadRad)
      ? clampRange(options.spreadRad ?? Math.PI * 2, 0, Math.PI * 2)
      : Math.PI * 2;
    const baseAngle = Number.isFinite(options.baseAngleRad)
      ? (options.baseAngleRad ?? 0)
      : 0;
    const spinMax = Number.isFinite(options.spinMaxRadPerSec)
      ? Math.max(0, options.spinMaxRadPerSec ?? 0)
      : 0;

    for (let i = 0; i < count; i++) {
      const angle = baseAngle - spread / 2 + this.rng.next() * spread;
      const speed = randomRange(
        this.rng,
        options.speedMinPxPerSec,
        options.speedMaxPxPerSec,
      );
      const lifetimeMs = Math.max(
        1,
        randomRange(this.rng, options.lifeMinMs, options.lifeMaxMs),
      );
      const sizePx = Math.max(
        0.5,
        randomRange(this.rng, options.sizeMinPx, options.sizeMaxPx),
      );
      const color = palette[Math.floor(this.rng.next() * palette.length) % palette.length]!;
      const spin = (this.rng.next() * 2 - 1) * spinMax;
      this.particles.push({
        kind: options.kind,
        x: options.x,
        y: options.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        dragPerSec: Math.max(0, options.dragPerSec),
        sizePx,
        rotationRad: this.rng.next() * Math.PI * 2,
        spinRadPerSec: spin,
        ageMs: 0,
        lifetimeMs,
        color,
      });
    }

    const maxCount = VFX_CONFIG.particles.maxCount;
    while (this.particles.length > maxCount) {
      this.particles.shift();
    }
  }

  /** 生成一个扩散冲击波环。 */
  spawnRing(options: RingSpawnOptions): void {
    if (!Number.isFinite(options.x) || !Number.isFinite(options.y)) return;
    if (!Number.isFinite(options.lifetimeMs) || options.lifetimeMs <= 0) return;
    if (!Number.isFinite(options.endRadiusPx) || options.endRadiusPx <= 0) return;
    this.rings.push({
      x: options.x,
      y: options.y,
      startRadiusPx: Math.max(0, options.startRadiusPx),
      endRadiusPx: options.endRadiusPx,
      ageMs: 0,
      lifetimeMs: options.lifetimeMs,
      color: options.color,
      lineWidthPx: Math.max(1, options.lineWidthPx),
    });
    while (this.rings.length > VFX_CONFIG.particles.maxRings) {
      this.rings.shift();
    }
  }

  /** 按真实帧间隔推进：阻尼衰减速度、位移积分、年龄增长与过期清理。 */
  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    const dtSec = realDtMs / 1000;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const particle = this.particles[i]!;
      particle.ageMs += realDtMs;
      if (particle.ageMs >= particle.lifetimeMs) {
        this.particles.splice(i, 1);
        continue;
      }
      const damping = Math.exp(-particle.dragPerSec * dtSec);
      particle.vx *= damping;
      particle.vy *= damping;
      particle.x += particle.vx * dtSec;
      particle.y += particle.vy * dtSec;
      particle.rotationRad += particle.spinRadPerSec * dtSec;
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const ring = this.rings[i]!;
      ring.ageMs += realDtMs;
      if (ring.ageMs >= ring.lifetimeMs) {
        this.rings.splice(i, 1);
      }
    }
  }

  getParticles(): readonly Particle[] {
    return this.particles;
  }

  getRings(): readonly ShockwaveRing[] {
    return this.rings;
  }

  isActive(): boolean {
    return this.particles.length > 0 || this.rings.length > 0;
  }

  clear(): void {
    this.particles.length = 0;
    this.rings.length = 0;
  }
}
