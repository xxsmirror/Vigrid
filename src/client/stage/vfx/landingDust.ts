import type { Prng } from '../../../types/combat';
import { clamp01, lerp } from './vfxMath';
import { VFX_CONFIG } from './vfxConfig';

/**
 * 伪 Z 轴落地烟尘与地面阴影纯逻辑（零 PixiJS / DOM 依赖）。
 */

/** 落地判定容差：内核落地瞬间 z 精确为 0，这里留极小浮点容差。 */
export const LANDING_EPSILON = 1e-6;

/**
 * 落地瞬间判定：上一帧在空中（prevZ > 0）且本帧落回地面（z ≈ 0）。
 * 首帧基线由 LandingTracker 负责，避免 seek 后把 z=0 误判为落地。
 */
export function detectLanding(prevZ: number, z: number): boolean {
  if (!Number.isFinite(prevZ) || !Number.isFinite(z)) return false;
  return prevZ > LANDING_EPSILON && Math.abs(z) <= LANDING_EPSILON;
}

export interface GroundShadowStyle {
  readonly scale: number;
  readonly alpha: number;
}

/** 地面椭圆阴影：z 越高越小越淡（线性插值到 minScale / minAlpha）。 */
export function computeGroundShadow(z: number): GroundShadowStyle {
  const cfg = VFX_CONFIG.groundShadow;
  const safeZ = Number.isFinite(z) && z > 0 ? z : 0;
  const t = clamp01(safeZ / cfg.maxHeightPx);
  return {
    scale: lerp(1, cfg.minScale, t),
    alpha: lerp(cfg.baseAlpha, cfg.minAlpha, t),
  };
}

export interface LandingUnitSample {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface LandingEvent {
  readonly unitId: string;
  readonly x: number;
  readonly y: number;
}

/**
 * 落地追踪器：逐帧记录每个单位的 z，只在 `prevZ > 0 && z === 0` 的瞬间产出事件。
 * 首次 observe 只建立基线；reset 后同样只建基线（seek / replay 不会误触发烟尘）。
 */
export class LandingTracker {
  private readonly prevZ = new Map<string, number>();
  private initialized = false;

  observe(units: readonly LandingUnitSample[]): LandingEvent[] {
    const landed: LandingEvent[] = [];
    const seen = new Set<string>();

    for (const unit of units) {
      if (!Number.isFinite(unit.z)) continue;
      seen.add(unit.id);
      const previous = this.prevZ.get(unit.id);
      if (
        this.initialized &&
        previous !== undefined &&
        detectLanding(previous, unit.z)
      ) {
        landed.push({ unitId: unit.id, x: unit.x, y: unit.y });
      }
      this.prevZ.set(unit.id, unit.z);
    }

    for (const id of this.prevZ.keys()) {
      if (!seen.has(id)) this.prevZ.delete(id);
    }
    this.initialized = true;
    return landed;
  }

  reset(): void {
    this.prevZ.clear();
    this.initialized = false;
  }
}

export interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  readonly sizePx: number;
  ageMs: number;
  readonly lifetimeMs: number;
  readonly color: number;
  readonly dragPerSec: number;
  readonly flatten: number;
}

export function dustProgress(particle: DustParticle): number {
  if (!(particle.lifetimeMs > 0)) return 1;
  return clamp01(particle.ageMs / particle.lifetimeMs);
}

export function dustAlpha(particle: DustParticle): number {
  return 1 - dustProgress(particle);
}

/** 落地烟尘系统：确定性一圈横向扩散的地面烟尘粒子（按真实时间衰减）。 */
export class LandingDustSystem {
  private readonly rng: Prng;
  private readonly particles: DustParticle[] = [];

  constructor(rng: Prng) {
    this.rng = rng;
  }

  /** 在落点生成一圈横向扩散烟尘（纵向压扁成地面椭圆感）。 */
  spawnLanding(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const cfg = VFX_CONFIG.landingDust;
    const count = Math.max(0, Math.trunc(cfg.count));
    if (count <= 0) return;

    for (let i = 0; i < count; i++) {
      const baseAngle = (i / count) * Math.PI * 2;
      const jitter =
        (this.rng.next() - 0.5) * ((Math.PI * 2) / count) * 0.7;
      const angle = baseAngle + jitter;
      const speed = lerp(
        cfg.speedMinPxPerSec,
        cfg.speedMaxPxPerSec,
        this.rng.next(),
      );
      const lifetimeMs = Math.max(
        1,
        lerp(cfg.lifeMinMs, cfg.lifeMaxMs, this.rng.next()),
      );
      const sizePx = Math.max(
        1,
        lerp(cfg.sizeMinPx, cfg.sizeMaxPx, this.rng.next()),
      );
      const palette = cfg.colors;
      const color =
        palette[Math.floor(this.rng.next() * palette.length) % palette.length]!;

      this.particles.push({
        x: x + Math.cos(angle) * 4,
        y: y + cfg.offsetY + Math.sin(angle) * 2.2,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * cfg.horizontalFlatten,
        sizePx,
        ageMs: 0,
        lifetimeMs,
        color,
        dragPerSec: cfg.dragPerSec,
        flatten: cfg.horizontalFlatten,
      });
    }

    while (this.particles.length > cfg.maxActive) {
      this.particles.shift();
    }
  }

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
    }
  }

  getParticles(): readonly DustParticle[] {
    return this.particles;
  }

  isActive(): boolean {
    return this.particles.length > 0;
  }

  clear(): void {
    this.particles.length = 0;
  }
}
