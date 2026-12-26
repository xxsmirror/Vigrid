import type {
  CcResolution,
  CombatantSlice,
  DamageSchool,
  DamageResult,
  DerivedStats,
  DrState,
  HealResult,
} from './combat';

/** 动作状态机状态（docs/spec.md 第 3 节）。 */
export type ActionState =
  | 'IDLE'
  | 'MOVE'
  | 'WINDUP'
  | 'ACTIVE'
  | 'RECOVERY'
  | 'STUNNED'
  | 'DEAD';

/**
 * 当前施法上下文。
 * windupRemainingMs / recoveryRemainingMs 同时存在：
 * - WINDUP 阶段倒计时 windupRemainingMs，recoveryRemainingMs 保留完整后摇待用；
 * - ACTIVE/RECOVERY 阶段 windupRemainingMs 为 0，倒计时 recoveryRemainingMs。
 */
export interface CastContext {
  skillId: string;
  windupRemainingMs: number;
  recoveryRemainingMs: number;
  interrupted: boolean;
  /** 启动施法时快照的完整能量消耗（用于前摇打断的 50% 能量惩罚）。 */
  energyCost: number;
  /** 启动施法时快照的完整实际冷却 ms（已对齐 50ms，用于前摇打断的 50% 冷却惩罚）。 */
  cooldownMs: number;
  /** 启动施法时快照的本次 GCD 时长 ms（0 表示不触发 GCD）。 */
  gcdMs: number;
}

/** 充能层数槽位。 */
export interface ChargeSlot {
  max: number;
  current: number;
  /** 单层充能恢复所需总时长（ms，对齐 50ms）。 */
  rechargeMs: number;
  /** 距离下一层充能恢复的剩余时长（ms）。 */
  rechargeRemainingMs: number;
}

/** 冷却 / GCD / 充能快照（用于状态检查、事件输出与测试断言）。 */
export interface CooldownSnapshot {
  cooldowns: Record<string, number>;
  charges: Record<string, ChargeSlot>;
  gcdRemainingMs: number;
}

/** 技能施法规格（启动施法所需的最小子集）。 */
export interface SkillCastSpec {
  skillId: string;
  windupMs: number;
  recoveryMs: number;
  energyCost: number;
  /** 已按急速换算并对齐 50ms 的实际冷却（ms）。 */
  cooldownMs: number;
  /** 是否忽略 GCD（默认 false，受公共冷却约束）。 */
  ignoresGcd?: boolean;
}

/** 施法启动被拒绝的原因。 */
export type CastRejectReason =
  | 'dead'
  | 'state'
  | 'stunned'
  | 'energy'
  | 'cooldown'
  | 'charges'
  | 'gcd';

/** 施法启动结果。 */
export interface StartCastResult {
  started: boolean;
  reason: CastRejectReason | null;
  /** 前摇为 0 时直接踏入 ACTIVE 判定帧并触发资源扣除。 */
  activated: boolean;
}

/** 单 Tick 动作状态步进结果。 */
export interface ActionStepResult {
  activated: boolean;
  activatedSkillId: string | null;
  state: ActionState;
  died: boolean;
  stunEnded: boolean;
}

/** 前摇打断结果。 */
export interface InterruptResult {
  interrupted: boolean;
  skillId: string | null;
  energyPenalty: number;
  cooldownPenaltyMs: number;
  state: ActionState;
}

/** 状态效果种类（限时护盾、DoT、HoT、无敌、格挡、霸体、眩晕、属性修正）。 */
export type StatusKind =
  | 'shield'
  | 'dot'
  | 'hot'
  | 'invulnerable'
  | 'block'
  | 'unstoppable'
  | 'stun'
  | 'statMod';

/** 状态效果可修正的属性键。 */
export type StatModKey =
  | 'maxHp'
  | 'mass'
  | 'hpRegenPerSec'
  | 'physAtk'
  | 'shieldBreakMult'
  | 'poiseBreak'
  | 'atkSpeedMult'
  | 'moveSpeed'
  | 'dodgeRate'
  | 'critRate'
  | 'magicAtk'
  | 'haste'
  | 'energyRegenPerSec'
  | 'healShieldMult'
  | 'pDef'
  | 'mDef';

/** 单条属性修正：flat 加算，mult 乘算（1.1 表示 +10%）。 */
export interface StatModifier {
  stat: StatModKey;
  flat?: number;
  mult?: number;
}

/** 状态效果公共字段。 */
export interface StatusBase {
  /** 唯一实例 id（默认取 kind），同 id 状态按刷新策略合并。 */
  id: string;
  kind: StatusKind;
  /** 剩余时长（ms），每 Tick 递减 50ms，<= 0 自动移除。 */
  remainingMs: number;
  /** 施加时对齐 50ms 后的总时长（ms）。 */
  durationMs: number;
  /** 是否可被 cleanseDebuffs 净化。 */
  cleanseable: boolean;
  /** 施加者 id（可选，用于事件溯源）。 */
  sourceId?: string;
}

/** 限时护盾：施加时叠加到单位 shield，到期同步清零对应护盾值。 */
export interface ShieldStatus extends StatusBase {
  kind: 'shield';
  shieldAmount: number;
}

/** 持续伤害：每 500ms 心跳结算一次（吃死斗增伤，isSecondary: true，可致死）。 */
export interface DotStatus extends StatusBase {
  kind: 'dot';
  damagePerHeartbeat: number;
  school: DamageSchool;
}

/** 持续治疗：每 500ms 心跳结算一次（吃死斗衰减与创伤上限）。 */
export interface HotStatus extends StatusBase {
  kind: 'hot';
  healPerHeartbeat: number;
}

/** 限时无敌：期间免受伤害与硬控（不写连控 DR 链）。 */
export interface InvulnerableStatus extends StatusBase {
  kind: 'invulnerable';
}

/** 限时格挡：同步 unit.blocking（伤害 × 0.50）。 */
export interface BlockStatus extends StatusBase {
  kind: 'block';
}

/** 霸体：期间免疫硬控且不写连控 DR 链。 */
export interface UnstoppableStatus extends StatusBase {
  kind: 'unstoppable';
}

/** 硬控眩晕：剩余时长驱动 STUNNED 状态机的恢复时机。 */
export interface StunStatus extends StatusBase {
  kind: 'stun';
}

/** 属性修正状态。 */
export interface StatModStatus extends StatusBase {
  kind: 'statMod';
  modifiers: readonly StatModifier[];
}

/** 状态效果可辨识联合。 */
export type StatusEffect =
  | ShieldStatus
  | DotStatus
  | HotStatus
  | InvulnerableStatus
  | BlockStatus
  | UnstoppableStatus
  | StunStatus
  | StatModStatus;

interface StatusInputBase {
  id?: string;
  durationMs: number;
  sourceId?: string;
  cleanseable?: boolean;
}

export interface ShieldStatusInput extends StatusInputBase {
  kind: 'shield';
  shieldAmount: number;
}

export interface DotStatusInput extends StatusInputBase {
  kind: 'dot';
  damagePerHeartbeat: number;
  /** 伤害类型（默认 'true' 真伤）。 */
  school?: DamageSchool;
}

export interface HotStatusInput extends StatusInputBase {
  kind: 'hot';
  healPerHeartbeat: number;
}

export interface InvulnerableStatusInput extends StatusInputBase {
  kind: 'invulnerable';
}

export interface BlockStatusInput extends StatusInputBase {
  kind: 'block';
}

export interface UnstoppableStatusInput extends StatusInputBase {
  kind: 'unstoppable';
}

export interface StunStatusInput extends StatusInputBase {
  kind: 'stun';
}

export interface StatModStatusInput extends StatusInputBase {
  kind: 'statMod';
  modifiers: readonly StatModifier[];
  /** 是否按增益类 Buff 处理（影响 buffDurationMult 缩放与默认可净化性）。 */
  buff?: boolean;
}

/** applyStatus 输入。 */
export type StatusInput =
  | ShieldStatusInput
  | DotStatusInput
  | HotStatusInput
  | InvulnerableStatusInput
  | BlockStatusInput
  | UnstoppableStatusInput
  | StunStatusInput
  | StatModStatusInput;

/** applyStatus 可选项。 */
export interface ApplyStatusOptions {
  /** 施法者 buffDurationMult：仅作用于增益类 Buff 的持续时间（缩放后对齐 50ms）。 */
  casterBuffDurationMult?: number;
  /** 同 id 状态已存在时的刷新策略：'replace' 覆盖（默认）| 'extend' 剩余时长取较长者。 */
  refresh?: 'replace' | 'extend';
}

/** tickStatuses 结果。 */
export interface StatusTickResult {
  expiredIds: string[];
  /** 本 tick 因护盾状态到期清零的护盾值。 */
  shieldCleared: number;
}

/** applyHardControl 输入。 */
export interface HardControlInput {
  nowMs: number;
  baseDurationMs: number;
  /** 覆盖异常抗性；缺省取 unit.derived.statusResist。 */
  statusResist?: number;
}

/** applyHardControl 结果。 */
export interface HardControlResult {
  /** Slice 1 连控递减结算结果。 */
  cc: CcResolution;
  /** 本次硬控实际生效时长（ms，0 表示免疫）。 */
  appliedDurationMs: number;
  /** 是否被免疫（DEAD / invulnerable / unstoppable / DR 霸体）。 */
  immune: boolean;
  /** 是否成功施加眩晕。 */
  applied: boolean;
  /** 是否触发第 4 次连控的 4000ms 霸体。 */
  triggeredImmunity: boolean;
  /** 若打断前摇则返回打断结算，否则为 null。 */
  interrupt: InterruptResult | null;
  /** 施加/刷新后单位身上的眩晕剩余时长（取较长者）；未生效为 0。 */
  stunRemainingMs: number;
}

/** cleanseDebuffs 结果。 */
export interface CleanseResult {
  removedIds: string[];
  restoredIdle: boolean;
}

/** stepHeartbeat 结果。 */
export interface HeartbeatResult {
  triggered: boolean;
  tick: number;
  suddenDeathDmgMult: number;
  suddenDeathHealMult: number;
  hpRegen: HealResult | null;
  /** 本次实际入账的自然回能（已钳位到 maxEnergy）。 */
  energyRegen: number;
  dotResults: DamageResult[];
  hotResults: HealResult[];
  energyAfter: number;
  died: boolean;
}

/**
 * 动作/状态机完整单位：在 Slice 1 的 CombatantSlice 基础上扩展动作状态、
 * 施法上下文、冷却/充能/GCD 槽位、状态效果列表与连控 DR 状态。
 */
export interface ActionUnit extends CombatantSlice {
  id: string;
  actionState: ActionState;
  currentCast: CastContext | null;
  cooldowns: Record<string, number>;
  charges: Record<string, ChargeSlot>;
  gcdRemainingMs: number;
  statuses: StatusEffect[];
  drState: DrState;
  /** 能量上限（默认 BALANCE.action.defaultMaxEnergy = 100）。 */
  maxEnergy: number;
  /** Slice 1 五维衍生属性（心跳回复、抗性、急速、Buff 时长缩放共用）。 */
  derived: DerivedStats;
}
