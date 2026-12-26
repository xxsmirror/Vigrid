/** 确定性伪随机数生成器接口（Slice 1 起所有随机行为必须消费注入实例）。 */
export interface Prng {
  /** 返回 [0, 1) 区间内的确定性浮点数。 */
  next(): number;
}

/** 基础五维属性（默认测试总点数 = 100）。 */
export interface FiveStats {
  con: number;
  str: number;
  agi: number;
  int: number;
  spi: number;
}

/** 五维衍生属性（公式见 docs/spec.md 第 2 节）。 */
export interface DerivedStats {
  maxHp: number;
  mass: number;
  hpRegenPerSec: number;

  physAtk: number;
  shieldBreakMult: number;
  poiseBreak: number;

  atkSpeedMult: number;
  moveSpeed: number;
  dodgeRate: number;
  critRate: number;

  magicAtk: number;
  haste: number;
  aoeScale: number;
  projSpeedScale: number;

  energyRegenPerSec: number;
  healShieldMult: number;
  statusResist: number;
  buffDurationMult: number;
}

/** 伤害类型：物理 / 魔法 / 真伤（真伤减伤恒为 1.0）。 */
export type DamageSchool = 'physical' | 'magic' | 'true';

/** 单骰表命中的结果类型。 */
export type HitType = 'normal' | 'crit' | 'graze';

/**
 * 战斗单位在伤害/治疗结算管线中的基础数据切片。
 * 仅包含 Slice 1 管线所需字段，空间与状态机字段留待后续 Slice 扩展。
 */
export interface CombatantSlice {
  hp: number;
  maxHp: number;
  shield: number;
  trauma: number;
  energy: number;

  pDef: number;
  mDef: number;

  shieldBreakMult: number;
  dodgeRate: number;
  critRate: number;
  lifestealRate: number;
  thornsRate: number;
  healShieldMult: number;

  blocking: boolean;
  invulnerable: boolean;
}

/** 7 步伤害结算管线输入。 */
export interface DamageInput {
  attacker: CombatantSlice;
  target: CombatantSlice;
  prng: Prng;

  baseDmg: number;
  scalingStat: number;
  ratio: number;
  school: DamageSchool;
  dodgeable: boolean;

  /** 用于计算死斗疲劳倍率的战斗已进行秒数。 */
  elapsedSec: number;

  /** 二次伤害（反伤、溅射等）标记：为 true 时跳过全部事件钩子，阻止递归。 */
  isSecondary?: boolean;
}

/** 第 7 步事件钩子实际结算明细。 */
export interface DamageHooks {
  /** 吸血理论回复量：Math.round(actualHpLoss * lifestealRate * suddenDeathHealMult)。 */
  lifestealAmount: number;
  /** 受攻击者创伤上限截断后的实际回复量。 */
  lifestealActual: number;
  /** 反伤理论伤害：Math.round(postMitDmg * thornsRate)。 */
  thornsAmount: number;
  /** 反伤先由攻击者护盾 1:1 吸收的部分（不吃破盾倍率）。 */
  thornsShieldAbsorb: number;
  /** 反伤护盾溢出后实际扣减攻击者生命值（受剩余生命截断）。 */
  thornsActualHpLoss: number;
  /** 反伤造成的创伤转化。 */
  thornsTraumaAdd: number;
  /** 受击涨怒实际入账值。 */
  rageGain: number;
}

/** 7 步伤害结算结果（全部中间量保留以便 Golden Test 与事件流回放）。 */
export interface DamageResult {
  dodged: boolean;
  invulnerable: boolean;

  dodgeRoll: number | null;
  varianceRoll: number | null;
  hitTypeRoll: number | null;

  hitType: HitType | null;
  variance: number;
  rawDamage: number;
  hitTypeMult: number;
  blockMult: number;
  suddenDeathDmgMult: number;

  preMitDmg: number;
  mitigation: number;
  postMitDmg: number;

  effectiveShieldAbsorb: number;
  shieldLoss: number;
  hpLoss: number;

  actualHpLoss: number;
  traumaAdd: number;
  effectiveMaxHp: number;
  killed: boolean;

  hooks: DamageHooks;
}

/** 治疗输入。rawHeal 为技能基础治疗量，倍率默认 1。 */
export interface HealInput {
  target: CombatantSlice;
  rawHeal: number;
  healShieldMult?: number;
  suddenDeathHealMult?: number;
}

/** 治疗结果（受不可逆创伤上限截断）。 */
export interface HealResult {
  requestedHeal: number;
  actualHeal: number;
  blockedByCap: number;
  effectiveMaxHp: number;
  hpAfter: number;
}

/** 死斗疲劳倍率快照。 */
export interface SuddenDeathState {
  overtimeSec: number;
  suddenDeathDmgMult: number;
  suddenDeathHealMult: number;
}

/** 硬控历史记录（用于 8 秒滑动窗口连控递减）。 */
export interface HardCcRecord {
  atMs: number;
  durationMs: number;
}

/** 连控递减状态（不可变，由 resolveHardCc 返回新状态）。 */
export interface DrState {
  readonly applied: readonly HardCcRecord[];
  readonly immunityUntilMs: number;
}

/** 单次硬控结算结果。 */
export interface CcResolution {
  /** 经递减并对齐 50ms 后实际生效的硬控时长。 */
  appliedDurationMs: number;
  /** 本次采用的递减倍率（0 表示免疫/未生效）。 */
  multiplier: number;
  /** 是否被已有或本次触发的霸体免疫挡下。 */
  immune: boolean;
  /** 本次是否触发第 4 次连控的 4000ms 霸体免疫。 */
  triggeredImmunity: boolean;
  /** 进入本次结算前，8 秒窗口内的已生效硬控次数。 */
  priorCountInWindow: number;
  nextState: DrState;
}
