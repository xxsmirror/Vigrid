import { clamp01, clampRange, lerp } from './vfxMath';
import {
  VFX_CONFIG,
  type FloatingTextKind,
  type FloatingTextStyle,
} from './vfxConfig';

export interface FloatingTextSpawn {
  /** 飘字锚点单位 id（同锚点连续跳字时用于错位防重叠）。 */
  readonly anchorId: string;
  /** 世界坐标 x（受击点 / 目标中心）。 */
  readonly x: number;
  /** 世界坐标 y（头顶锚点）。 */
  readonly y: number;
  readonly text: string;
  readonly kind: FloatingTextKind;
}

/** 活跃飘字项（纯数据，渲染层直接按 x/y/scale/alpha 同步 Text）。 */
export interface FloatingTextItem {
  readonly id: number;
  readonly anchorId: string;
  readonly kind: FloatingTextKind;
  readonly text: string;
  x: number;
  y: number;
  ageMs: number;
  readonly lifetimeMs: number;
  alpha: number;
  scale: number;
}

interface AnchorLaneState {
  lastSpawnMs: number;
  lane: number;
}

function easeOutQuad(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/** 弹出缩放曲线：快速放大到峰值（可过冲 >1）再回落收敛到 1。 */
export function computeTextScale(kind: FloatingTextKind, ageMs: number): number {
  const style: FloatingTextStyle = VFX_CONFIG.floatingText.styles[kind];
  const age = Number.isFinite(ageMs) && ageMs > 0 ? ageMs : 0;
  const duration = style.popDurationMs > 0 ? style.popDurationMs : 1;
  const t = clamp01(age / duration);
  const peakRatio = clampRange(style.popPeakRatio, 0.01, 0.99);

  if (t <= peakRatio) {
    const u = easeOutQuad(t / peakRatio);
    return lerp(style.popStartScale, style.popPeakScale, u);
  }
  const v = easeOutCubic((t - peakRatio) / (1 - peakRatio));
  return lerp(style.popPeakScale, 1, v);
}

/** 淡出曲线：生命前段保持不透明，末尾按 fadeTailRatio 线性淡出到 0。 */
export function computeTextAlpha(kind: FloatingTextKind, ageMs: number): number {
  const style: FloatingTextStyle = VFX_CONFIG.floatingText.styles[kind];
  const remaining = style.lifetimeMs - (Number.isFinite(ageMs) ? ageMs : 0);
  const tail = Math.max(1, style.lifetimeMs * VFX_CONFIG.floatingText.fadeTailRatio);
  return clamp01(remaining / tail);
}

/** 同一锚点连续跳字的错位偏移：左右微错开 + 逐行上抬。 */
export function laneOffsetPx(lane: number): { x: number; y: number } {
  const config = VFX_CONFIG.floatingText;
  const safeLane =
    ((Math.trunc(Number.isFinite(lane) ? lane : 0) % config.laneCount) +
      config.laneCount) %
    config.laneCount;
  if (safeLane === 0) return { x: 0, y: 0 };
  const row = Math.ceil(safeLane / 2);
  const side = safeLane % 2 === 1 ? 1 : -1;
  return {
    x: side * config.laneOffsetX * row,
    y: -config.laneOffsetY * row,
  };
}

/** 按飘字类别返回固定分区偏移（主伤害居中 / 创伤右上 / 护盾左上 / 治疗上方）。 */
export function floatingTextZonePx(kind: FloatingTextKind): { x: number; y: number } {
  return VFX_CONFIG.floatingText.zones[kind];
}

/**
 * 分层飘字纯逻辑（零 PixiJS 依赖）。
 * - 先按飘字类别落到固定分区，避免同帧「伤害 + 创伤/护盾」互相叠压；
 * - 同一锚点、同一类别短时间连续跳字再做递增错位（横向左右 + 纵向抬升），窗口过后复位；
 * - 同屏活跃数量受 maxActive 限制，超出淘汰最旧；
 * - 生命周期结束/重置时立刻清理，防止对象堆积与内存泄漏。
 */
export class FloatingTextModel {
  private itemsList: FloatingTextItem[] = [];
  private readonly lanes = new Map<string, AnchorLaneState>();
  private nextId = 1;
  private clockMs = 0;

  /** 生成一条飘字；按类别分区，同锚点同类短时间内连续生成自动错位。 */
  spawn(spawn: FloatingTextSpawn): FloatingTextItem {
    const style = VFX_CONFIG.floatingText.styles[spawn.kind];
    const zone = floatingTextZonePx(spawn.kind);
    const lane = this.assignLane(spawn.anchorId, spawn.kind);
    const offset = laneOffsetPx(lane);

    while (this.itemsList.length >= VFX_CONFIG.floatingText.maxActive) {
      this.itemsList.shift();
    }

    const item: FloatingTextItem = {
      id: this.nextId,
      anchorId: spawn.anchorId,
      kind: spawn.kind,
      text: spawn.text,
      x: spawn.x + zone.x + offset.x,
      y: spawn.y + zone.y + offset.y,
      ageMs: 0,
      lifetimeMs: style.lifetimeMs,
      alpha: computeTextAlpha(spawn.kind, 0),
      scale: computeTextScale(spawn.kind, 0),
    };
    this.nextId += 1;
    this.itemsList.push(item);
    return item;
  }

  /** 按真实帧间隔推进：上升位移、淡出、缩放回弹与过期清理。 */
  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    this.clockMs += realDtMs;
    const dtSec = realDtMs / 1000;

    for (let i = this.itemsList.length - 1; i >= 0; i--) {
      const item = this.itemsList[i]!;
      const style = VFX_CONFIG.floatingText.styles[item.kind];
      item.ageMs += realDtMs;
      if (item.ageMs >= item.lifetimeMs) {
        this.itemsList.splice(i, 1);
        continue;
      }
      item.y -= style.riseSpeedPxPerSec * dtSec;
      item.alpha = computeTextAlpha(item.kind, item.ageMs);
      item.scale = computeTextScale(item.kind, item.ageMs);
    }

    // 清理长期未再跳字的锚点错位记录（避免锚点字典无限增长）。
    const staleAfterMs = VFX_CONFIG.floatingText.laneStepMs * 4;
    for (const [anchorId, state] of this.lanes) {
      if (this.clockMs - state.lastSpawnMs > staleAfterMs) {
        this.lanes.delete(anchorId);
      }
    }
  }

  getItems(): readonly FloatingTextItem[] {
    return this.itemsList;
  }

  getActiveCount(): number {
    return this.itemsList.length;
  }

  clear(): void {
    this.itemsList = [];
    this.lanes.clear();
    this.clockMs = 0;
  }

  private assignLane(anchorId: string, kind: FloatingTextKind): number {
    const config = VFX_CONFIG.floatingText;
    // 分区独立计 lane：同帧不同类别互不挤占错位序列。
    const key = `${anchorId}\u0000${kind}`;
    const state = this.lanes.get(key);
    if (!state || this.clockMs - state.lastSpawnMs > config.laneStepMs) {
      this.lanes.set(key, { lastSpawnMs: this.clockMs, lane: 0 });
      return 0;
    }
    const lane = (state.lane + 1) % config.laneCount;
    state.lane = lane;
    state.lastSpawnMs = this.clockMs;
    return lane;
  }
}
