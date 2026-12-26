import type { StatusKind } from './action';
import type { CcResolution, DamageResult, HealResult } from './combat';
import type { WallImpact } from './spatial';

/** 战斗事件公共字段：tick 与基于 tick * TICK_MS 的毫秒时间。 */
export interface BattleEventBase {
  tick: number;
  timeMs: number;
}

/** 伤害来源种类（用于事件溯源与统计归类）。 */
export type DamageSourceKind =
  | 'skill'
  | 'projectile'
  | 'zone'
  | 'wallSlam'
  | 'splash'
  | 'dot';

/** 治疗来源种类。 */
export type HealSourceKind = 'skill' | 'zone' | 'heartbeat' | 'pickup';

/** 召唤物离场原因。 */
export type SummonDespawnReason =
  | 'KILLED'
  | 'DECAY'
  | 'OWNER_DEAD'
  | 'CAP_EVICTED';

/** 对局结束原因。 */
export type BattleOutcome = 'ELIMINATION' | 'TIMEOUT';

export interface CastStartEvent extends BattleEventBase {
  type: 'CAST_START';
  casterId: string;
  skillId: string;
  windupMs: number;
  cooldownMs: number;
  recoveryMs: number;
}

export interface CastActivateEvent extends BattleEventBase {
  type: 'CAST_ACTIVATE';
  casterId: string;
  skillId: string;
}

export interface CastInterruptEvent extends BattleEventBase {
  type: 'CAST_INTERRUPT';
  casterId: string;
  skillId: string;
  energyPenalty: number;
  cooldownPenaltyMs: number;
}

export interface DamageEvent extends BattleEventBase {
  type: 'DAMAGE';
  sourceId: string | null;
  sourceTeamId: string | null;
  skillId: string | null;
  sourceKind: DamageSourceKind;
  isSecondary: boolean;
  targetId: string;
  result: DamageResult;
}

export interface HealEvent extends BattleEventBase {
  type: 'HEAL';
  sourceId: string | null;
  targetId: string;
  sourceKind: HealSourceKind;
  result: HealResult;
}

export interface WallSlamEvent extends BattleEventBase {
  type: 'WALL_SLAM';
  sourceId: string | null;
  sourceTeamId: string | null;
  skillId: string | null;
  targetId: string;
  impact: WallImpact;
  damage: DamageResult;
  cc: CcResolution;
  /** 本次撞墙实际施加的眩晕时长（ms，免疫时为 0）。 */
  stunAppliedMs: number;
}

export interface StatusApplyEvent extends BattleEventBase {
  type: 'STATUS_APPLY';
  targetId: string;
  sourceId: string | null;
  statusId: string;
  kind: StatusKind;
  durationMs: number;
}

export interface StatusExpireEvent extends BattleEventBase {
  type: 'STATUS_EXPIRE';
  targetId: string;
  statusId: string;
  kind: StatusKind | null;
}

export interface ProjectileSpawnEvent extends BattleEventBase {
  type: 'PROJECTILE_SPAWN';
  projectileId: string;
  ownerId: string;
  teamId: string;
  skillId: string;
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  speed: number;
  radius: number;
  maxDistance: number;
  pierceCount: number;
}

export interface ProjectileHitEvent extends BattleEventBase {
  type: 'PROJECTILE_HIT';
  projectileId: string;
  ownerId: string;
  skillId: string;
  targetId: string;
  x: number;
  y: number;
  remainingPierce: number;
  killed: boolean;
}

export interface ZoneSpawnEvent extends BattleEventBase {
  type: 'ZONE_SPAWN';
  zoneId: string;
  ownerId: string;
  teamId: string;
  skillId: string;
  x: number;
  y: number;
  radius: number;
  durationMs: number;
  tickIntervalMs: number;
  targetSide: 'enemy' | 'ally';
}

export interface ZoneTickEvent extends BattleEventBase {
  type: 'ZONE_TICK';
  zoneId: string;
  ownerId: string;
  skillId: string;
  x: number;
  y: number;
  radius: number;
  affectedIds: string[];
}

export interface SummonSpawnEvent extends BattleEventBase {
  type: 'SUMMON_SPAWN';
  summonId: string;
  ownerId: string;
  teamId: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  cap: number;
}

export interface SummonDespawnEvent extends BattleEventBase {
  type: 'SUMMON_DESPAWN';
  summonId: string;
  ownerId: string;
  reason: SummonDespawnReason;
}

export interface SummonOverflowEvent extends BattleEventBase {
  type: 'SUMMON_OVERFLOW';
  /** 被击杀的召唤物。 */
  summonId: string;
  ownerId: string | null;
  killerId: string;
  killerTeamId: string;
  skillId: string | null;
  /** 溢出伤害量（postMitDmg - hpBeforeHit）。 */
  overflow: number;
  /** 溅射目标（150px 内最近敌方，优先召唤主；无目标时为 null）。 */
  splashTargetId: string | null;
}

export interface SummonDecayEvent extends BattleEventBase {
  type: 'SUMMON_DECAY';
  summonId: string;
  ownerId: string;
  amount: number;
  hpAfter: number;
}

export interface PickupSpawnEvent extends BattleEventBase {
  type: 'PICKUP_SPAWN';
  pickupId: string;
  kind: 'heal' | 'energy' | 'buff';
  x: number;
  y: number;
  amount: number;
  maxLifetimeMs: number;
}

export interface PickupCollectEvent extends BattleEventBase {
  type: 'PICKUP_COLLECT';
  pickupId: string;
  unitId: string;
  teamId: string;
  kind: 'heal' | 'energy' | 'buff';
  amount: number;
  hpAfter: number;
  energyAfter: number;
}

export interface UnitDeathEvent extends BattleEventBase {
  type: 'UNIT_DEATH';
  unitId: string;
  teamId: string;
  isSummon: boolean;
  ownerId: string | null;
  killerId: string | null;
  skillId: string | null;
}

export interface BattleEndEvent extends BattleEventBase {
  type: 'BATTLE_END';
  outcome: BattleOutcome;
  winnerTeamId: string | null;
  elapsedTicks: number;
  elapsedMs: number;
}

/** 战场确定性事件流可辨识联合。 */
export type BattleEvent =
  | CastStartEvent
  | CastActivateEvent
  | CastInterruptEvent
  | DamageEvent
  | HealEvent
  | WallSlamEvent
  | StatusApplyEvent
  | StatusExpireEvent
  | ProjectileSpawnEvent
  | ProjectileHitEvent
  | ZoneSpawnEvent
  | ZoneTickEvent
  | SummonSpawnEvent
  | SummonDespawnEvent
  | SummonOverflowEvent
  | SummonDecayEvent
  | PickupSpawnEvent
  | PickupCollectEvent
  | UnitDeathEvent
  | BattleEndEvent;

/** 单个单位的统计汇总。 */
export interface BattleUnitStatSummary {
  unitId: string;
  teamId: string;
  isSummon: boolean;
  /** 该单位造成的有效伤害（实际扣血量之和）。 */
  damageDealt: number;
  /** 该单位承受的有效伤害（实际扣血量之和）。 */
  damageTaken: number;
  /** 该单位实际提供的治疗量。 */
  healingDone: number;
  /** 该单位承受的治疗量。 */
  healingReceived: number;
  /** 该单位造成的护盾消耗量（破盾后的护盾损失点）。 */
  shieldAbsorbed: number;
  kills: number;
  deaths: number;
}

/** 单个阵营的统计汇总（含超时裁决所需的剩余英雄血量百分比）。 */
export interface BattleTeamSummary {
  teamId: string;
  damageDealt: number;
  healingDone: number;
  kills: number;
  remainingHeroHp: number;
  totalHeroMaxHp: number;
  remainingHeroHpPct: number;
}

/** 对局统计汇总（始终开启，不随 recordEvents 关闭）。 */
export interface BattleStats {
  totalDamageDealt: number;
  totalHealingDone: number;
  totalShieldAbsorbed: number;
  totalKills: number;
  perUnit: Record<string, BattleUnitStatSummary>;
  perTeam: Record<string, BattleTeamSummary>;
}

/** 终局单位快照（便于确定性回放比对与测试断言）。 */
export interface BattleUnitSnapshot {
  id: string;
  teamId: string;
  isSummon: boolean;
  ownerId: string | null;
  hp: number;
  maxHp: number;
  effectiveMaxHp: number;
  shield: number;
  trauma: number;
  energy: number;
  maxEnergy: number;
  actionState: string;
  alive: boolean;
  despawned: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  mass: number;
  cooldowns: Record<string, number>;
  gcdRemainingMs: number;
  statuses: Array<{ id: string; kind: StatusKind; remainingMs: number }>;
}

/** 无头主循环对局结果。 */
export interface BattleResult {
  seed: number;
  winnerTeamId: string | null;
  outcome: BattleOutcome;
  elapsedTicks: number;
  elapsedMs: number;
  stats: BattleStats;
  finalUnits: BattleUnitSnapshot[];
  /** recordEvents=false 时为空数组，降低千场风洞内存占用。 */
  events: BattleEvent[];
}
