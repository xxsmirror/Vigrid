import type { ActionUnit, StatusInput } from './action';
import type { DamageSchool, FiveStats } from './combat';
import type { ArenaConfig, SpatialEntity, Vec2 } from './spatial';

/** 斩杀加成配置：目标当前血量百分比低于阈值时放大本次伤害。 */
export interface SkillExecuteConfig {
  /** 血量阈值（0~1，目标 hp / maxHp 严格低于该值时触发）。 */
  thresholdPct: number;
  /** 触发后的伤害倍率（1.8 表示 ×1.8）。 */
  multiplier: number;
}

/** 技能伤害子契约（进入 7 步伤害结算管线所需的最小配置）。 */
export interface SkillDamageConfig {
  baseDmg: number;
  /** 使用施法者哪一项衍生攻击力作为 scalingStat。 */
  scaling: 'physAtk' | 'magicAtk' | 'none';
  ratio: number;
  school: DamageSchool;
  dodgeable: boolean;
  /** 残血斩杀加成（可选）。 */
  execute?: SkillExecuteConfig;
}

/** 技能硬控子契约（走 statusResist 与连控 DR）。 */
export interface SkillHardControlConfig {
  durationMs: number;
}

/** 近战技能效果：命中范围内敌方单位，可附带伤害、击退、硬控与状态。 */
export interface MeleeSkillEffect {
  kind: 'melee';
  /** 以施法者与目标圆心距离判定的攻击范围（px）。 */
  range: number;
  damage?: SkillDamageConfig;
  /** 命中时向目标方向施加的击退距离（px，受目标 mass 修正）。 */
  knockback?: { distance: number };
  hardControl?: SkillHardControlConfig;
  statuses?: readonly StatusInput[];
}

/** 弹道技能效果：直线匀速飞行，命中敌方单位结算伤害/控制/状态。 */
export interface ProjectileSkillEffect {
  kind: 'projectile';
  /** 基础飞行速度（px/s，生成时乘施法者 projSpeedScale）。 */
  speed: number;
  radius: number;
  maxDistance: number;
  pierceCount?: number;
  damage: SkillDamageConfig;
  hardControl?: SkillHardControlConfig;
  statuses?: readonly StatusInput[];
}

/** 地面区域技能效果：按 tickIntervalMs 周期对范围内符合阵营单位生效。 */
export interface ZoneSkillEffect {
  kind: 'zone';
  /** 基础半径（px，生成时乘施法者 aoeScale）。 */
  radius: number;
  durationMs: number;
  tickIntervalMs: number;
  targetSide: 'enemy' | 'ally';
  /** 区域中心基准点：施法者自身或最近敌方单位。 */
  center: 'self' | 'nearest-enemy';
  /** 在基准点基础上的确定性偏移。 */
  offset?: Vec2;
  damage?: SkillDamageConfig;
  /** 每次区域生效对目标施加的治疗量（基础值，乘施法者 healShieldMult）。 */
  heal?: number;
  hardControl?: SkillHardControlConfig;
  statuses?: readonly StatusInput[];
}

/** 治疗技能效果。 */
export interface HealSkillEffect {
  kind: 'heal';
  amount: number;
  target: 'self' | 'lowest-ally';
}

/** 护盾技能效果。 */
export interface ShieldSkillEffect {
  kind: 'shield';
  amount: number;
  durationMs: number;
  target: 'self' | 'lowest-ally';
}

/** 召唤物模板（轻量级契约，Slice 4 召唤物不主动施法）。 */
export interface SummonSpec {
  maxHp: number;
  pDef?: number;
  mDef?: number;
  moveSpeed?: number;
}

/** 召唤技能效果。 */
export interface SummonSkillEffect {
  kind: 'summon';
  summon: SummonSpec;
  /** 单次施法召唤数量（默认 1，受人口上限 FIFO 驱逐约束）。 */
  count?: number;
  /** 首个召唤物相对施法者的偏移（默认 BALANCE.summon.defaultSpawnOffset）。 */
  spawnOffset?: Vec2;
}

/** 纯状态技能效果。 */
export interface StatusSkillEffect {
  kind: 'status';
  target: 'self' | 'enemy' | 'lowest-ally';
  statuses: readonly StatusInput[];
  /** target='enemy' 时选取最近敌人的搜索范围（px）。 */
  range?: number;
}

/** 位移模式：朝目标突进 / 带伪 Z 轴跳劈 / 反向后撤。 */
export type DashMode = 'DASH_TO_TARGET' | 'LEAP_TO_TARGET' | 'BACKSTEP';

/** 位移技能效果（位移终点统一经 clampToArena 钳位，防穿墙/穿柱）。 */
export interface DashSkillEffect {
  kind: 'dash';
  mode: DashMode;
  /** backstep 后撤距离；dash/leap 最大位移距离（px）。 */
  distance?: number;
  /** dash/leap 终点与目标保持的圆心距离（px）。 */
  stopDistance?: number;
  /** leap 起始高度（px）与初始垂直速度（px/s）。 */
  leapZ?: number;
  leapVz?: number;
  /** 落地/突进后对范围内敌方生效的攻击范围（px，<= 0 不结算命中）。 */
  range?: number;
  damage?: SkillDamageConfig;
  knockback?: { distance: number };
  hardControl?: SkillHardControlConfig;
  statuses?: readonly StatusInput[];
  /** 位移完成后对施法者自身施加的状态（如后撤附带格挡）。 */
  selfStatuses?: readonly StatusInput[];
}

/** 净化技能效果：调用 cleanseDebuffs 移除可净化 Debuff 与眩晕。 */
export interface CleanseSkillEffect {
  kind: 'cleanse';
  target: 'self' | 'lowest-ally';
}

/** 开局常驻质变被动（在 runBattle 初始化时应用一次）。 */
export interface PassiveSkillEffect {
  kind: 'passive';
  summonCapBonus?: number;
  lifestealRateBonus?: number;
  thornsRateBonus?: number;
  critRateBonus?: number;
  hasteBonus?: number;
  healShieldMultBonus?: number;
  physAtkBonus?: number;
  magicAtkBonus?: number;
  moveSpeedBonus?: number;
}

export type SkillEffect =
  | MeleeSkillEffect
  | ProjectileSkillEffect
  | ZoneSkillEffect
  | HealSkillEffect
  | ShieldSkillEffect
  | SummonSkillEffect
  | StatusSkillEffect
  | DashSkillEffect
  | CleanseSkillEffect
  | PassiveSkillEffect;

/** 轻量级技能契约：供主循环驱动动作状态机与实体生成。 */
export interface SkillDef {
  id: string;
  windupMs: number;
  recoveryMs: number;
  energyCost: number;
  /** 基础冷却（ms，启动施法时按施法者急速换算并对齐 50ms）。 */
  cooldownMs: number;
  ignoresGcd?: boolean;
  effect: SkillEffect;
}

/** 战场单位完整运行态：动作/状态机单位 + 空间实体 + 阵营/召唤/技能字段。 */
export interface BattleUnit extends ActionUnit, SpatialEntity {
  teamId: string;
  isSummon: boolean;
  ownerId: string | null;
  /** 该单位可同时拥有的召唤物人口上限（默认 3，可配置至 4）。 */
  summonCap: number;
  /** 当前移动/朝向意图（零向量表示静止）。 */
  moveDir: Vec2;
  skills: readonly SkillDef[];
  /** 初始五维快照（用于回放与调试，可选）。 */
  five?: FiveStats;
  /** 创建时所在 tick（召唤/初始单位 = 0 或召唤时刻）。 */
  spawnTick: number;
  /** 是否已被驱逐/因召唤主阵亡而离场（不再参与任何结算）。 */
  despawned: boolean;
  /** 死亡事件/清场是否已处理（防重复发射 UNIT_DEATH）。 */
  deathHandled: boolean;
  /** 开局常驻被动是否已应用（首次入账初始化时置位，保证只应用一次）。 */
  passiveApplied?: boolean;
}

/** 弹道实体。 */
export interface Projectile {
  id: string;
  ownerId: string;
  teamId: string;
  skillId: string;
  x: number;
  y: number;
  dir: Vec2;
  /** 已乘 projSpeedScale 的实际速度（px/s）。 */
  speed: number;
  radius: number;
  maxDistance: number;
  traveled: number;
  /** 剩余穿透次数（0 表示命中首个目标后销毁）。 */
  pierceCount: number;
  /** 已经命中过的单位 id（防同一弹道多次命中同一目标）。 */
  hitIds: string[];
  alive: boolean;
  createdTick: number;
  damage: SkillDamageConfig | null;
  hardControl: SkillHardControlConfig | null;
  statuses: readonly StatusInput[];
}

/** 地面区域实体。 */
export interface GroundZone {
  id: string;
  ownerId: string;
  teamId: string;
  skillId: string;
  x: number;
  y: number;
  /** 已乘 aoeScale 的实际半径（px）。 */
  radius: number;
  remainingMs: number;
  durationMs: number;
  tickIntervalMs: number;
  tickTimerMs: number;
  targetSide: 'enemy' | 'ally';
  damage: SkillDamageConfig | null;
  healAmount: number | null;
  hardControl: SkillHardControlConfig | null;
  statuses: readonly StatusInput[];
  alive: boolean;
  createdTick: number;
}

/** 拾取物种类。 */
export type PickupKind = 'heal' | 'energy' | 'buff';

/** 拾取物实体（仅存活英雄可拾取，召唤物不可拾取）。 */
export interface Pickup {
  id: string;
  kind: PickupKind;
  x: number;
  y: number;
  /** 回血/回能数值；buff 类型可为 0，实际增益由 status 描述。 */
  amount: number;
  status: StatusInput | null;
  remainingMs: number;
  maxLifetimeMs: number;
  createdTick: number;
  collected: boolean;
  expired: boolean;
}

/** 主循环提供给决策钩子的只读上下文。 */
export interface DecisionContext {
  tick: number;
  timeMs: number;
  units: readonly BattleUnit[];
  projectiles: readonly Projectile[];
  zones: readonly GroundZone[];
  pickups: readonly Pickup[];
  arena: ArenaConfig;
}

/** 单个单位本 Tick 的指令。 */
export interface UnitCommand {
  unitId: string;
  moveDir?: Vec2;
  castSkillId?: string;
}

/**
 * 可注入决策接口：Slice 4 仅用于测试脚本注入，不实现 AI。
 * 实现必须是确定性的（相同上下文返回相同指令）。
 */
export interface DecisionProvider {
  decide(context: DecisionContext): readonly UnitCommand[];
}

/** 主循环初始单位配置。 */
export interface BattleUnitSetup {
  id: string;
  teamId: string;
  five: FiveStats;
  x: number;
  y: number;
  skills: readonly SkillDef[];
  hp?: number;
  shield?: number;
  trauma?: number;
  energy?: number;
  pDef?: number;
  mDef?: number;
  lifestealRate?: number;
  thornsRate?: number;
  maxEnergy?: number;
  radius?: number;
  mass?: number;
  z?: number;
  vz?: number;
  summonCap?: number;
  isSummon?: boolean;
  ownerId?: string | null;
  moveDir?: Vec2;
}

/** 主循环初始拾取物配置。 */
export interface BattlePickupSetup {
  id?: string;
  kind: PickupKind;
  x: number;
  y: number;
  amount: number;
  status?: StatusInput;
  maxLifetimeMs?: number;
}
