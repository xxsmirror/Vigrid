import { BALANCE } from '../../config/balance';
import type {
  BattleFrameSnapshot,
  ProjectileSnapshot,
  SnapshotActionState,
  UnitSnapshot,
} from '../../types/snapshot';

/** 默认逻辑帧步长（20Hz = 50ms）。 */
export const DEFAULT_TICK_MS = BALANCE.time.tickMs;

/** 插值后的单个单位视图数据（全部为纯数值/离散字段）。 */
export interface InterpolatedUnit {
  readonly id: string;
  readonly teamId: string;
  readonly archetypeId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly trauma: number;
  readonly energy: number;
  readonly maxEnergy: number;
  readonly actionState: SnapshotActionState;
  readonly actionId: string | null;
  readonly actionProgress: number;
  readonly teleported: boolean;
  readonly statusIds: readonly string[];
}

/** 插值后的单个弹道视图数据。 */
export interface InterpolatedProjectile {
  readonly id: string;
  readonly ownerId: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
}

/** 任意渲染时刻（60fps）对应的插值帧。 */
export interface InterpolatedFrame {
  readonly tick: number;
  readonly timeMs: number;
  readonly alpha: number;
  readonly units: readonly InterpolatedUnit[];
  readonly projectiles: readonly InterpolatedProjectile[];
}

/** 将数值钳位到 [0, 1]（NaN/负值归零）。 */
export function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}

/** 标量线性插值。 */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** 角度归一到 (-π, π]，与内核 facing 约定一致（避免 -0）。 */
export function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const tau = Math.PI * 2;
  let normalized = angle % tau;
  if (normalized <= -Math.PI) normalized += tau;
  else if (normalized > Math.PI) normalized -= tau;
  return normalized === 0 ? 0 : normalized;
}

/** 沿最短弧度路径插值（跨 ±π 不走远路）。 */
export function lerpAngleShortest(from: number, to: number, t: number): number {
  const delta = normalizeAngle(to - from);
  const base = normalizeAngle(from);
  return normalizeAngle(base + delta * clamp01(t));
}

function cloneUnit(unit: UnitSnapshot, teleported: boolean): InterpolatedUnit {
  return {
    id: unit.id,
    teamId: unit.teamId,
    archetypeId: unit.archetypeId,
    x: unit.x,
    y: unit.y,
    z: unit.z,
    vx: unit.vx,
    vy: unit.vy,
    facing: unit.facing,
    hp: unit.hp,
    maxHp: unit.maxHp,
    shield: unit.shield,
    trauma: unit.trauma,
    energy: unit.energy,
    maxEnergy: unit.maxEnergy,
    actionState: unit.actionState,
    actionId: unit.actionId,
    actionProgress: unit.actionProgress,
    teleported,
    statusIds: unit.statusIds,
  };
}

function cloneProjectile(projectile: ProjectileSnapshot): InterpolatedProjectile {
  return {
    id: projectile.id,
    ownerId: projectile.ownerId,
    kind: projectile.kind,
    x: projectile.x,
    y: projectile.y,
    vx: projectile.vx,
    vy: projectile.vy,
    radius: projectile.radius,
  };
}

function interpolateUnit(
  a: UnitSnapshot,
  b: UnitSnapshot,
  alpha: number,
): InterpolatedUnit {
  // 下一帧发生瞬移（位移技能激活）：直接跳变到目标帧，不允许拖影穿过场地。
  if (b.teleported) return cloneUnit(b, true);

  const sameAction = a.actionState === b.actionState && a.actionId === b.actionId;
  return {
    id: a.id,
    teamId: a.teamId,
    archetypeId: a.archetypeId,
    x: lerp(a.x, b.x, alpha),
    y: lerp(a.y, b.y, alpha),
    z: lerp(a.z, b.z, alpha),
    vx: lerp(a.vx, b.vx, alpha),
    vy: lerp(a.vy, b.vy, alpha),
    facing: lerpAngleShortest(a.facing, b.facing, alpha),
    hp: lerp(a.hp, b.hp, alpha),
    maxHp: lerp(a.maxHp, b.maxHp, alpha),
    shield: lerp(a.shield, b.shield, alpha),
    trauma: lerp(a.trauma, b.trauma, alpha),
    energy: lerp(a.energy, b.energy, alpha),
    maxEnergy: lerp(a.maxEnergy, b.maxEnergy, alpha),
    // 离散字段取起始帧，到达下一帧边界时再切换，避免动作标签闪烁。
    actionState: a.actionState,
    actionId: a.actionId,
    actionProgress: sameAction
      ? lerp(a.actionProgress, b.actionProgress, alpha)
      : a.actionProgress,
    teleported: false,
    statusIds: a.statusIds,
  };
}

function interpolateProjectile(
  a: ProjectileSnapshot,
  b: ProjectileSnapshot,
  alpha: number,
): InterpolatedProjectile {
  return {
    id: a.id,
    ownerId: a.ownerId,
    kind: a.kind,
    x: lerp(a.x, b.x, alpha),
    y: lerp(a.y, b.y, alpha),
    vx: lerp(a.vx, b.vx, alpha),
    vy: lerp(a.vy, b.vy, alpha),
    radius: a.radius,
  };
}

/**
 * 将 20Hz 快照流按任意视觉时间（ms）插值为 60fps 可用的帧。
 * - tick = floor(visualTimeMs / tickMs)，alpha = (visualTimeMs % tickMs) / tickMs；
 * - 超出末帧时钳位到最后一帧静态展示；
 * - 下一帧 teleported === true 时该单位整条状态直接跳变；
 * - 仅存在于下一帧的单位/弹道（新生成）在当前区间隐藏，到帧边界再出现。
 */
export function interpolateFrames(
  frames: readonly BattleFrameSnapshot[],
  visualTimeMs: number,
  tickMs: number = DEFAULT_TICK_MS,
): InterpolatedFrame | null {
  if (frames.length === 0) return null;

  const step = Number.isFinite(tickMs) && tickMs > 0 ? tickMs : DEFAULT_TICK_MS;
  const time = Number.isFinite(visualTimeMs) && visualTimeMs > 0 ? visualTimeMs : 0;
  const lastIndex = frames.length - 1;
  const rawIndex = Math.floor(time / step);

  if (rawIndex >= lastIndex) {
    const last = frames[lastIndex];
    if (!last) return null;
    return {
      tick: last.tick,
      timeMs: last.timeMs,
      alpha: 0,
      units: last.units.map((unit) => cloneUnit(unit, unit.teleported)),
      projectiles: last.projectiles.map(cloneProjectile),
    };
  }

  const index = Math.max(0, rawIndex);
  const a = frames[index];
  const b = frames[index + 1];
  if (!a || !b) return null;

  const alpha = clamp01((time - index * step) / step);

  const bUnitsById = new Map<string, UnitSnapshot>();
  for (const unit of b.units) bUnitsById.set(unit.id, unit);

  const units: InterpolatedUnit[] = [];
  for (const unitA of a.units) {
    const unitB = bUnitsById.get(unitA.id);
    units.push(
      unitB
        ? interpolateUnit(unitA, unitB, alpha)
        : cloneUnit(unitA, unitA.teleported),
    );
  }

  const bProjectilesById = new Map<string, ProjectileSnapshot>();
  for (const projectile of b.projectiles) {
    bProjectilesById.set(projectile.id, projectile);
  }

  const projectiles: InterpolatedProjectile[] = [];
  for (const projectileA of a.projectiles) {
    const projectileB = bProjectilesById.get(projectileA.id);
    projectiles.push(
      projectileB
        ? interpolateProjectile(projectileA, projectileB, alpha)
        : cloneProjectile(projectileA),
    );
  }

  return {
    tick: a.tick,
    timeMs: a.timeMs + alpha * step,
    alpha,
    units,
    projectiles,
  };
}
