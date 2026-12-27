import type { SnapshotActionState } from '../../../types/snapshot';
import { resolveArchetypeTheme } from '../assets/archetypeTheme';
import { clamp01 } from './vfxMath';
import { VFX_CONFIG } from './vfxConfig';

/**
 * 位移残影纯数据系统（零 PixiJS / DOM 依赖）。
 *
 * 触发条件：
 * 1. 快照 `teleported === true`：沿「上一帧位置 → 当前帧位置」路径均分留下 4 个残影；
 * 2. 高速位移：速度 ≥ 阈值且累计位移达到步长时，在当前位置留下 1 个残影。
 * 首次观察某单位只建立基线，避免 seek / replay 清场后的首帧误触发。
 * 残影按职业主题色 afterimage 染色，随真实时间淡出。
 */

export interface AfterimageUnitState {
  readonly unitId: string;
  readonly archetypeId: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: number;
  readonly teleported: boolean;
  readonly z: number;
  readonly actionState: SnapshotActionState;
}

export interface Afterimage {
  readonly id: number;
  readonly unitId: string;
  readonly archetypeId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly facingSign: 1 | -1;
  readonly color: number;
  readonly maxAlpha: number;
  ageMs: number;
  readonly lifetimeMs: number;
}

interface UnitTrace {
  x: number;
  y: number;
  accumulatedPx: number;
  lastSpawnAtMs: number;
}

/** 残影不透明度：随年龄二次曲线快速淡出。 */
export function afterimageAlpha(image: Afterimage): number {
  if (!(image.lifetimeMs > 0)) return 0;
  const t = clamp01(image.ageMs / image.lifetimeMs);
  const remain = 1 - t;
  return image.maxAlpha * remain * remain;
}

export class AfterimageSystem {
  private readonly images: Afterimage[] = [];
  private readonly traces = new Map<string, UnitTrace>();
  private clockMs = 0;
  private nextId = 1;

  /**
   * 每渲染帧观察当前所有单位（同一单位每帧只调用一次）。
   * 注意：teleported 帧会直接重建基线，后续普通帧不会把瞬移路径误判为高速位移。
   */
  observe(units: readonly AfterimageUnitState[]): void {
    for (const unit of units) {
      this.observeUnit(unit);
    }
  }

  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    this.clockMs += realDtMs;
    for (let i = this.images.length - 1; i >= 0; i--) {
      const image = this.images[i]!;
      image.ageMs += realDtMs;
      if (image.ageMs >= image.lifetimeMs) {
        this.images.splice(i, 1);
      }
    }
  }

  getImages(): readonly Afterimage[] {
    return this.images;
  }

  isActive(): boolean {
    return this.images.length > 0;
  }

  clear(): void {
    this.images.length = 0;
    this.traces.clear();
    this.clockMs = 0;
  }

  private observeUnit(unit: AfterimageUnitState): void {
    if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) return;
    const trace = this.traces.get(unit.unitId);
    if (!trace) {
      this.traces.set(unit.unitId, {
        x: unit.x,
        y: unit.y,
        accumulatedPx: 0,
        lastSpawnAtMs: this.clockMs,
      });
      return;
    }

    const previousX = trace.x;
    const previousY = trace.y;
    trace.x = unit.x;
    trace.y = unit.y;

    if (unit.teleported) {
      this.spawnTeleportTrail(unit, previousX, previousY);
      trace.accumulatedPx = 0;
      trace.lastSpawnAtMs = this.clockMs;
      return;
    }

    const speed = Math.hypot(unit.vx, unit.vy);
    const cfg = VFX_CONFIG.afterimage;
    if (speed >= cfg.speedThresholdPxPerSec) {
      const moved = Math.hypot(unit.x - previousX, unit.y - previousY);
      trace.accumulatedPx += moved;
      if (trace.accumulatedPx >= cfg.speedStepPx) {
        trace.accumulatedPx = 0;
        trace.lastSpawnAtMs = this.clockMs;
        this.spawnImage(unit, unit.x, unit.y, cfg.speedLifetimeMs);
      }
      return;
    }
    trace.accumulatedPx = 0;
  }

  private spawnTeleportTrail(
    unit: AfterimageUnitState,
    fromX: number,
    fromY: number,
  ): void {
    const cfg = VFX_CONFIG.afterimage;
    const count = Math.max(1, Math.trunc(cfg.teleportCount));
    for (let i = 1; i <= count; i++) {
      const t = i / (count + 1);
      this.spawnImage(
        unit,
        fromX + (unit.x - fromX) * t,
        fromY + (unit.y - fromY) * t,
        cfg.teleportLifetimeMs,
      );
    }
  }

  private spawnImage(
    unit: AfterimageUnitState,
    x: number,
    y: number,
    lifetimeMs: number,
  ): void {
    const cfg = VFX_CONFIG.afterimage;
    const theme = resolveArchetypeTheme(unit.archetypeId);
    const facingSign: 1 | -1 = Math.cos(unit.facing) < 0 ? -1 : 1;
    const image: Afterimage = {
      id: this.nextId++,
      unitId: unit.unitId,
      archetypeId: unit.archetypeId,
      x,
      y,
      z: Number.isFinite(unit.z) && unit.z > 0 ? unit.z : 0,
      facingSign,
      color: theme.afterimage,
      maxAlpha: cfg.maxAlpha,
      ageMs: 0,
      lifetimeMs,
    };
    this.images.push(image);
    this.pruneUnitImages(unit.unitId);
    while (this.images.length > cfg.maxActive) {
      this.images.shift();
    }
  }

  private pruneUnitImages(unitId: string): void {
    const maxPerUnit = VFX_CONFIG.afterimage.maxPerUnit;
    let count = 0;
    for (const image of this.images) {
      if (image.unitId === unitId) count++;
    }
    while (count > maxPerUnit) {
      const index = this.images.findIndex((image) => image.unitId === unitId);
      if (index < 0) break;
      this.images.splice(index, 1);
      count--;
    }
  }
}
