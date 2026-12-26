import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { resolveDamage, resolveHeal } from '../src/core/damage';
import { createMulberry32, SequencePrng } from '../src/core/prng';
import {
  computeActualCdMs,
  computeGcdMs,
  computeMitigation,
  computeSuddenDeath,
  deriveStats,
  INITIAL_DR_STATE,
  resolveHardCc,
  roundTo50,
} from '../src/core/stats';
import type {
  CombatantSlice,
  DerivedStats,
  FiveStats,
} from '../src/types/combat';

/** 测试用战斗单位切片构造器：由五维推导填充默认字段，再按需覆写。 */
function makeCombatant(
  five: FiveStats,
  overrides: Partial<CombatantSlice> = {},
): CombatantSlice {
  const derived = deriveStats(five);
  const base: CombatantSlice = {
    hp: derived.maxHp,
    maxHp: derived.maxHp,
    shield: 0,
    trauma: 0,
    energy: 0,
    pDef: 0,
    mDef: 0,
    shieldBreakMult: derived.shieldBreakMult,
    dodgeRate: derived.dodgeRate,
    critRate: derived.critRate,
    lifestealRate: 0,
    thornsRate: 0,
    healShieldMult: derived.healShieldMult,
    blocking: false,
    invulnerable: false,
  };
  return { ...base, ...overrides };
}

/** Golden Case A：CON30 / STR25 / AGI20 / INT15 / SPI10（总点数 100）。 */
const CASE_A_STATS: FiveStats = { con: 30, str: 25, agi: 20, int: 15, spi: 10 };

/** Golden Case B 攻击者：CON20 / STR20 / AGI50 / INT5 / SPI5（总点数 100）。 */
const CASE_B_ATTACKER_STATS: FiveStats = {
  con: 20,
  str: 20,
  agi: 50,
  int: 5,
  spi: 5,
};

/** Golden Case B 目标：CON40 / STR10 / AGI10 / INT30 / SPI10（总点数 100）。 */
const CASE_B_TARGET_STATS: FiveStats = {
  con: 40,
  str: 10,
  agi: 10,
  int: 30,
  spi: 10,
};

function expectDerived(actual: DerivedStats, expected: DerivedStats): void {
  const keys: Array<keyof DerivedStats> = [
    'maxHp',
    'mass',
    'hpRegenPerSec',
    'physAtk',
    'shieldBreakMult',
    'poiseBreak',
    'atkSpeedMult',
    'moveSpeed',
    'dodgeRate',
    'critRate',
    'magicAtk',
    'haste',
    'aoeScale',
    'projSpeedScale',
    'energyRegenPerSec',
    'healShieldMult',
    'statusResist',
    'buffDurationMult',
  ];
  for (const key of keys) {
    expect(actual[key], `derived.${key}`).toBeCloseTo(expected[key], 10);
  }
}

describe('Golden Case A：五维推导、急速冷却、护盾不放大溢出、创伤与治疗上限', () => {
  it('五维衍生属性逐项等于手算值', () => {
    const derived = deriveStats(CASE_A_STATS);

    expectDerived(derived, {
      maxHp: 1250,
      mass: 1.6,
      hpRegenPerSec: 12,
      physAtk: 115,
      shieldBreakMult: 1.2,
      poiseBreak: 22.5,
      atkSpeedMult: 1.24,
      moveSpeed: 170,
      dodgeRate: 0.08,
      critRate: 0.17,
      magicAtk: 85,
      haste: 18,
      aoeScale: 1.045,
      projSpeedScale: 1.06,
      energyRegenPerSec: 12,
      healShieldMult: 1.15,
      statusResist: 10 / 110,
      buffDurationMult: 1.05,
    });
  });

  it('双曲线防御与 50ms 对齐急速冷却', () => {
    expect(computeMitigation(60)).toBeCloseTo(0.625, 10);
    expect(computeMitigation(25)).toBeCloseTo(0.8, 10);
    expect(computeMitigation(0)).toBe(1);

    // 技能 CD：roundTo50(base / (1 + haste / 100))
    expect(roundTo50(2542.3728813559323)).toBe(2550);
    expect(computeActualCdMs(3000, 18)).toBe(2550);
    expect(computeActualCdMs(1000, 18)).toBe(850);
    // GCD 默认 400ms，受急速缩短但下限 250ms
    expect(computeGcdMs(0)).toBe(400);
    expect(computeGcdMs(18)).toBe(350);
    expect(computeGcdMs(150)).toBe(250);
  });

  it('伤害 7 步管线：破盾溢出按未放大伤害扣血并转化 18% 创伤', () => {
    const attacker = makeCombatant(CASE_A_STATS);
    const target = makeCombatant(CASE_A_STATS, {
      shield: 100,
      pDef: 60,
      mDef: 25,
    });
    const prng = new SequencePrng([0.5, 0.25, 0.5]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 100,
      scalingStat: 115, // attacker.physAtk = 115
      ratio: 1,
      school: 'physical',
      dodgeable: true,
      elapsedSec: 0,
    });

    // 随机数消费顺序：u1 闪避 -> u3 浮动 -> u4 单骰表
    expect(prng.consumed).toBe(3);
    expect(result.dodged).toBe(false);
    expect(result.invulnerable).toBe(false);
    expect(result.dodgeRoll).toBe(0.5);
    expect(result.varianceRoll).toBe(0.25);
    expect(result.hitTypeRoll).toBe(0.5);

    // 步骤 3：raw = 100 + 115 * 1 = 215；variance = 0.92 + 0.25 * 0.16 = 0.96
    expect(result.hitType).toBe('normal');
    expect(result.variance).toBeCloseTo(0.96, 10);
    expect(result.rawDamage).toBe(215);
    expect(result.hitTypeMult).toBe(1);
    expect(result.blockMult).toBe(1);
    expect(result.suddenDeathDmgMult).toBe(1);
    expect(result.preMitDmg).toBeCloseTo(206.4, 10);

    // 步骤 4：206.4 * (100 / 160) = 129
    expect(result.mitigation).toBeCloseTo(0.625, 10);
    expect(result.postMitDmg).toBeCloseTo(129, 10);

    // 步骤 5：effectiveShieldAbsorb = 100 / 1.2 = 83.3333...
    // 溢出 hpLoss = round(129 - 83.3333...) = round(45.6666...) = 46（不被 1.2 放大）
    expect(result.effectiveShieldAbsorb).toBeCloseTo(100 / 1.2, 10);
    expect(result.shieldLoss).toBe(100);
    expect(result.hpLoss).toBe(46);
    expect(target.shield).toBe(0);

    // 步骤 6：hp = 1250 - 46 = 1204；trauma = round(46 * 0.18) = round(8.28) = 8
    expect(result.actualHpLoss).toBe(46);
    expect(target.hp).toBe(1204);
    expect(result.traumaAdd).toBe(8);
    expect(target.trauma).toBe(8);
    expect(result.effectiveMaxHp).toBe(1242);
    expect(result.killed).toBe(false);

    // 步骤 7：无吸血/反伤，受击涨怒 = min(25, 46 / 1250 * 60) = 2.208
    expect(result.hooks).toEqual({
      lifestealAmount: 0,
      lifestealActual: 0,
      thornsAmount: 0,
      thornsShieldAbsorb: 0,
      thornsActualHpLoss: 0,
      thornsTraumaAdd: 0,
      rageGain: 2.208,
    });
    expect(target.energy).toBeCloseTo(2.208, 10);
    // 攻击者未被反伤/吸血影响
    expect(attacker.hp).toBe(1250);
    expect(attacker.trauma).toBe(0);
  });

  it('治疗受不可逆创伤上限截断', () => {
    const target = makeCombatant(CASE_A_STATS, {
      hp: 1204,
      trauma: 8,
    });

    // requested = round(100 * 1.15 * 1) = 115
    // effectiveMaxHp = 1250 - 8 = 1242，可用空间 = 1242 - 1204 = 38
    const heal = resolveHeal({
      target,
      rawHeal: 100,
      healShieldMult: target.healShieldMult,
      suddenDeathHealMult: 1,
    });

    expect(heal.requestedHeal).toBe(115);
    expect(heal.actualHeal).toBe(38);
    expect(heal.blockedByCap).toBe(77);
    expect(heal.effectiveMaxHp).toBe(1242);
    expect(heal.hpAfter).toBe(1242);
    expect(target.hp).toBe(1242);
  });
});

describe('Golden Case B：暴击/格挡/死斗、吸血/反伤/涨怒、闪避终止与 secondary 防递归', () => {
  it('Golden Case B 五维衍生属性逐项等于手算值', () => {
    expectDerived(deriveStats(CASE_B_ATTACKER_STATS), {
      maxHp: 1000,
      mass: 1.4,
      hpRegenPerSec: 8,
      physAtk: 100,
      shieldBreakMult: 1.16,
      poiseBreak: 20,
      atkSpeedMult: 1.6,
      moveSpeed: 245,
      dodgeRate: 0.2,
      critRate: 0.35,
      magicAtk: 55,
      haste: 6,
      aoeScale: 1.015,
      projSpeedScale: 1.02,
      energyRegenPerSec: 10,
      healShieldMult: 1.075,
      statusResist: 5 / 105,
      buffDurationMult: 1.025,
    });

    expectDerived(deriveStats(CASE_B_TARGET_STATS), {
      maxHp: 1500,
      mass: 1.8,
      hpRegenPerSec: 16,
      physAtk: 70,
      shieldBreakMult: 1.08,
      poiseBreak: 15,
      atkSpeedMult: 1.12,
      moveSpeed: 145,
      dodgeRate: 0.04,
      critRate: 0.11,
      magicAtk: 130,
      haste: 36,
      aoeScale: 1.09,
      projSpeedScale: 1.12,
      energyRegenPerSec: 12,
      healShieldMult: 1.15,
      statusResist: 10 / 110,
      buffDurationMult: 1.05,
    });
  });

  it('暴击 + 格挡 + 35s 死斗疲劳：完整 7 步含吸血上限、反伤二次伤害与涨怒', () => {
    const attacker = makeCombatant(CASE_B_ATTACKER_STATS, {
      hp: 940,
      trauma: 50,
      lifestealRate: 0.25,
      // 若反伤错误地再次触发攻击者反伤/吸血，将放大结果
      thornsRate: 0.5,
    });
    const target = makeCombatant(CASE_B_TARGET_STATS, {
      pDef: 50,
      mDef: 25,
      blocking: true,
      thornsRate: 0.2,
    });
    const prng = new SequencePrng([0.5, 0.75, 0.2]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 80,
      scalingStat: 100, // attacker.physAtk = 100
      ratio: 0.8,
      school: 'physical',
      dodgeable: true,
      elapsedSec: 35,
    });

    expect(prng.consumed).toBe(3);
    expect(result.dodged).toBe(false);
    expect(result.invulnerable).toBe(false);
    expect(result.dodgeRoll).toBe(0.5);
    expect(result.varianceRoll).toBe(0.75);
    expect(result.hitTypeRoll).toBe(0.2);
    expect(result.hitType).toBe('crit');

    // raw = 80 + 100 * 0.8 = 160
    // variance = 0.92 + 0.75 * 0.16 = 1.04
    // overtime = 35 - 25 = 10 -> dmgMult = 1 + 10 * 0.06 = 1.6, healMult = 1 - 10 * 0.05 = 0.5
    // preMit = 160 * 1.04 * 1.6 * 0.5 * 1.6 = 212.992
    expect(result.variance).toBeCloseTo(1.04, 10);
    expect(result.rawDamage).toBe(160);
    expect(result.hitTypeMult).toBe(1.6);
    expect(result.blockMult).toBe(0.5);
    expect(result.suddenDeathDmgMult).toBeCloseTo(1.6, 10);
    expect(result.preMitDmg).toBeCloseTo(212.992, 10);

    // 物理减伤 = 100 / (100 + 50) = 2/3
    // postMit = 212.992 * 2/3 = 141.994666...
    expect(result.mitigation).toBeCloseTo(100 / 150, 10);
    expect(result.postMitDmg).toBeCloseTo(212.992 * (100 / 150), 10);

    // 无护盾：hpLoss = round(141.994666...) = 142
    expect(result.effectiveShieldAbsorb).toBe(0);
    expect(result.shieldLoss).toBe(0);
    expect(result.hpLoss).toBe(142);

    // hp = 1500 - 142 = 1358；trauma = round(142 * 0.18) = round(25.56) = 26
    expect(result.actualHpLoss).toBe(142);
    expect(target.hp).toBe(1358);
    expect(result.traumaAdd).toBe(26);
    expect(target.trauma).toBe(26);
    expect(result.effectiveMaxHp).toBe(1474);
    expect(result.killed).toBe(false);

    // 钩子 1 吸血：round(142 * 0.25 * 0.5) = round(17.75) = 18
    // 攻击者有效上限 = 1000 - 50 = 950，当前 940 -> 实际回复 10，hp = 950
    // 钩子 2 反伤：round(141.994666... * 0.2) = round(28.398933...) = 28
    // 攻击者 hp = 950 - 28 = 922；反伤创伤 = round(28 * 0.18) = round(5.04) = 5 -> trauma = 55
    // 钩子 3 涨怒：min(25, 142 / 1500 * 60) = 5.68
    expect(result.hooks.lifestealAmount).toBe(18);
    expect(result.hooks.lifestealActual).toBe(10);
    expect(result.hooks.thornsAmount).toBe(28);
    expect(result.hooks.thornsShieldAbsorb).toBe(0);
    expect(result.hooks.thornsActualHpLoss).toBe(28);
    expect(result.hooks.thornsTraumaAdd).toBe(5);
    expect(result.hooks.rageGain).toBeCloseTo(5.68, 10);

    expect(attacker.hp).toBe(922);
    expect(attacker.trauma).toBe(55);
    expect(target.energy).toBeCloseTo(5.68, 10);

    // 反伤是二次伤害：不得再次触发攻击者反伤或吸血，目标状态不再变化
    expect(target.hp).toBe(1358);
    expect(target.trauma).toBe(26);
    expect(target.shield).toBe(0);
  });

  it('擦伤 + 魔法减伤 + 纯护盾吸收（不扣血、不转化创伤）', () => {
    const attacker = makeCombatant(CASE_B_ATTACKER_STATS);
    const target = makeCombatant(CASE_B_TARGET_STATS, {
      pDef: 50,
      mDef: 25,
      shield: 100,
    });
    const prng = new SequencePrng([0.5, 0, 0.4]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 60,
      scalingStat: 55, // attacker.magicAtk = 55
      ratio: 1,
      school: 'magic',
      dodgeable: true,
      elapsedSec: 0,
    });

    expect(prng.consumed).toBe(3);
    expect(result.hitType).toBe('graze');
    // 0.35 <= 0.4 < 0.35 + 0.10
    expect(result.variance).toBeCloseTo(0.92, 10);
    expect(result.rawDamage).toBe(115);
    expect(result.hitTypeMult).toBe(0.65);
    expect(result.blockMult).toBe(1);
    expect(result.suddenDeathDmgMult).toBe(1);
    // preMit = 115 * 0.92 * 0.65 = 68.77
    expect(result.preMitDmg).toBeCloseTo(68.77, 10);

    // 魔法减伤 = 100 / (100 + 25) = 0.8 -> postMit = 55.016
    expect(result.mitigation).toBeCloseTo(0.8, 10);
    expect(result.postMitDmg).toBeCloseTo(55.016, 10);

    // effectiveShieldAbsorb = 100 / 1.16 = 86.206896...
    // 55.016 <= 86.206896... -> shieldLoss = round(55.016 * 1.16) = round(63.81856) = 64
    expect(result.effectiveShieldAbsorb).toBeCloseTo(100 / 1.16, 10);
    expect(result.shieldLoss).toBe(64);
    expect(target.shield).toBe(36);
    expect(result.hpLoss).toBe(0);
    expect(result.actualHpLoss).toBe(0);
    expect(result.traumaAdd).toBe(0);
    expect(target.hp).toBe(1500);
    expect(target.trauma).toBe(0);
    expect(result.effectiveMaxHp).toBe(1500);
    expect(result.killed).toBe(false);

    expect(result.hooks).toEqual({
      lifestealAmount: 0,
      lifestealActual: 0,
      thornsAmount: 0,
      thornsShieldAbsorb: 0,
      thornsActualHpLoss: 0,
      thornsTraumaAdd: 0,
      rageGain: 0,
    });
    expect(target.energy).toBe(0);
  });

  it('闪避命中终止：仅消费 u1，后续随机数不消费且目标无变化', () => {
    const attacker = makeCombatant(CASE_B_ATTACKER_STATS);
    const target = makeCombatant(CASE_B_TARGET_STATS); // dodgeRate = 0.04
    const prng = new SequencePrng([0.03]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 200,
      scalingStat: 100, // attacker.physAtk = 100
      ratio: 1,
      school: 'physical',
      dodgeable: true,
      elapsedSec: 0,
    });

    expect(prng.consumed).toBe(1);
    expect(result.dodged).toBe(true);
    expect(result.invulnerable).toBe(false);
    expect(result.dodgeRoll).toBe(0.03);
    expect(result.varianceRoll).toBeNull();
    expect(result.hitTypeRoll).toBeNull();
    expect(result.hitType).toBeNull();
    expect(result.variance).toBe(0);
    expect(result.rawDamage).toBe(0);
    expect(result.preMitDmg).toBe(0);
    expect(result.postMitDmg).toBe(0);
    expect(result.actualHpLoss).toBe(0);
    expect(result.traumaAdd).toBe(0);
    expect(result.effectiveMaxHp).toBe(1500);
    expect(result.killed).toBe(false);
    expect(result.hooks.rageGain).toBe(0);
    expect(target.hp).toBe(1500);
    expect(target.trauma).toBe(0);
    expect(target.energy).toBe(0);
  });

  it('无敌终止：不消费任何随机数，目标无变化', () => {
    const attacker = makeCombatant(CASE_B_ATTACKER_STATS);
    const target = makeCombatant(CASE_B_TARGET_STATS, { invulnerable: true });
    const prng = new SequencePrng([]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 200,
      scalingStat: 100, // attacker.physAtk = 100
      ratio: 1,
      school: 'physical',
      dodgeable: false,
      elapsedSec: 0,
    });

    expect(prng.consumed).toBe(0);
    expect(result.dodged).toBe(false);
    expect(result.invulnerable).toBe(true);
    expect(result.varianceRoll).toBeNull();
    expect(result.actualHpLoss).toBe(0);
    expect(target.hp).toBe(1500);
    expect(target.energy).toBe(0);
  });

  it('isSecondary = true：完整走伤害步骤但跳过吸血/反伤/涨怒全部钩子', () => {
    const attacker = makeCombatant(CASE_B_ATTACKER_STATS, {
      hp: 940,
      trauma: 50,
      lifestealRate: 0.25,
      thornsRate: 0.5,
    });
    const target = makeCombatant(CASE_B_TARGET_STATS, {
      thornsRate: 0.2,
    });
    const prng = new SequencePrng([0.5, 0.5]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 100,
      scalingStat: 0,
      ratio: 0,
      school: 'true',
      dodgeable: false,
      elapsedSec: 0,
      isSecondary: true,
    });

    expect(prng.consumed).toBe(2);
    expect(result.hitType).toBe('normal');
    expect(result.variance).toBeCloseTo(1, 10);
    expect(result.rawDamage).toBe(100);
    expect(result.mitigation).toBe(1);
    expect(result.postMitDmg).toBe(100);
    expect(result.hpLoss).toBe(100);
    expect(result.actualHpLoss).toBe(100);
    expect(target.hp).toBe(1400);
    expect(result.traumaAdd).toBe(18);
    expect(target.trauma).toBe(18);
    expect(result.effectiveMaxHp).toBe(1482);

    expect(result.hooks).toEqual({
      lifestealAmount: 0,
      lifestealActual: 0,
      thornsAmount: 0,
      thornsShieldAbsorb: 0,
      thornsActualHpLoss: 0,
      thornsTraumaAdd: 0,
      rageGain: 0,
    });
    expect(attacker.hp).toBe(940);
    expect(attacker.trauma).toBe(50);
    expect(target.energy).toBe(0);
  });

  it('25s 死斗疲劳倍率曲线', () => {
    const at20 = computeSuddenDeath(20);
    expect(at20.overtimeSec).toBe(0);
    expect(at20.suddenDeathDmgMult).toBeCloseTo(1, 10);
    expect(at20.suddenDeathHealMult).toBeCloseTo(1, 10);

    const at25 = computeSuddenDeath(25);
    expect(at25.overtimeSec).toBe(0);
    expect(at25.suddenDeathDmgMult).toBeCloseTo(1, 10);
    expect(at25.suddenDeathHealMult).toBeCloseTo(1, 10);

    const at35 = computeSuddenDeath(35);
    expect(at35.overtimeSec).toBe(10);
    expect(at35.suddenDeathDmgMult).toBeCloseTo(1.6, 10);
    expect(at35.suddenDeathHealMult).toBeCloseTo(0.5, 10);

    // overtime = 60 - 25 = 35 -> heal = max(0.15, 1 - 35 * 0.05 = -0.75) = 0.15
    const at60 = computeSuddenDeath(60);
    expect(at60.overtimeSec).toBe(35);
    expect(at60.suddenDeathDmgMult).toBeCloseTo(3.1, 10);
    expect(at60.suddenDeathHealMult).toBe(0.15);
  });
});

describe('Golden Case B：8s 滑动窗口连控递减（100% -> 50% -> 25% -> 霸体）', () => {
  it('连续硬控递减、第 4 次触发 4s 霸体并清空连控链', () => {
    const first = resolveHardCc(INITIAL_DR_STATE, 0, 800);
    expect(first.appliedDurationMs).toBe(800);
    expect(first.multiplier).toBe(1);
    expect(first.immune).toBe(false);
    expect(first.triggeredImmunity).toBe(false);
    expect(first.priorCountInWindow).toBe(0);
    expect(first.nextState.applied).toEqual([{ atMs: 0, durationMs: 800 }]);
    expect(first.nextState.immunityUntilMs).toBe(0);

    const second = resolveHardCc(first.nextState, 1000, 800);
    expect(second.appliedDurationMs).toBe(400);
    expect(second.multiplier).toBe(0.5);
    expect(second.immune).toBe(false);
    expect(second.triggeredImmunity).toBe(false);
    expect(second.priorCountInWindow).toBe(1);
    expect(second.nextState.applied).toHaveLength(2);

    const third = resolveHardCc(second.nextState, 2000, 800);
    expect(third.appliedDurationMs).toBe(200);
    expect(third.multiplier).toBe(0.25);
    expect(third.immune).toBe(false);
    expect(third.triggeredImmunity).toBe(false);
    expect(third.priorCountInWindow).toBe(2);
    expect(third.nextState.applied).toHaveLength(3);

    const fourth = resolveHardCc(third.nextState, 3000, 800);
    expect(fourth.appliedDurationMs).toBe(0);
    expect(fourth.multiplier).toBe(0);
    expect(fourth.immune).toBe(true);
    expect(fourth.triggeredImmunity).toBe(true);
    expect(fourth.priorCountInWindow).toBe(3);
    expect(fourth.nextState.applied).toEqual([]);
    expect(fourth.nextState.immunityUntilMs).toBe(7000);

    // 霸体期间（5000 < 7000）：直接无效且不延长霸体
    const duringImmunity = resolveHardCc(fourth.nextState, 5000, 800);
    expect(duringImmunity.appliedDurationMs).toBe(0);
    expect(duringImmunity.multiplier).toBe(0);
    expect(duringImmunity.immune).toBe(true);
    expect(duringImmunity.triggeredImmunity).toBe(false);
    expect(duringImmunity.priorCountInWindow).toBe(0);
    expect(duringImmunity.nextState).toBe(fourth.nextState);

    // 霸体结束后（8000 >= 7000）连控链已重置：重新按 100% 生效
    const afterImmunity = resolveHardCc(duringImmunity.nextState, 8000, 800);
    expect(afterImmunity.appliedDurationMs).toBe(800);
    expect(afterImmunity.multiplier).toBe(1);
    expect(afterImmunity.immune).toBe(false);
    expect(afterImmunity.triggeredImmunity).toBe(false);
    expect(afterImmunity.priorCountInWindow).toBe(0);
    expect(afterImmunity.nextState.applied).toEqual([
      { atMs: 8000, durationMs: 800 },
    ]);
    expect(afterImmunity.nextState.immunityUntilMs).toBe(0);
  });

  it('8s 滑动窗口：超过 8s 的历史记录被剔除', () => {
    const first = resolveHardCc(INITIAL_DR_STATE, 0, 800);
    const second = resolveHardCc(first.nextState, 3000, 800);
    expect(second.appliedDurationMs).toBe(400);
    expect(second.multiplier).toBe(0.5);
    expect(second.priorCountInWindow).toBe(1);

    // now = 9000，窗口起点 = 1000：atMs=0 被剔除，仅剩 atMs=3000 一条 -> 本次仍为第 2 次（50%）
    const third = resolveHardCc(second.nextState, 9000, 800);
    expect(third.appliedDurationMs).toBe(400);
    expect(third.multiplier).toBe(0.5);
    expect(third.priorCountInWindow).toBe(1);
    expect(third.nextState.applied).toEqual([
      { atMs: 3000, durationMs: 400 },
      { atMs: 9000, durationMs: 400 },
    ]);
  });
});

describe('独立手算基线 A：破盾溢出、创伤、吸血、反伤护盾/扣血与涨怒', () => {
  it('严格断言全部手算数值', () => {
    const attackerStats: FiveStats = { con: 25, str: 35, agi: 20, int: 0, spi: 0 };
    const targetStats: FiveStats = { con: 25, str: 0, agi: 15, int: 0, spi: 30 };
    const attackerDerived = deriveStats(attackerStats);

    expect(attackerDerived.physAtk).toBe(145);
    expect(attackerDerived.shieldBreakMult).toBeCloseTo(1.28, 10);
    expect(attackerDerived.critRate).toBeCloseTo(0.17, 10);

    const attacker = makeCombatant(attackerStats, {
      hp: 1000,
      lifestealRate: 0.1,
      // 攻方当前无护盾，验证反伤溢出直接扣血
      shield: 0,
    });
    const target = makeCombatant(targetStats, {
      hp: 1000,
      shield: 80,
      trauma: 0,
      pDef: 60,
      thornsRate: 0.15,
    });

    // 本管线无格挡随机判定，按消费顺序（闪避 -> 浮动 -> 暴击擦伤单骰）调整序列：
    // 原序列 [0.50, 0.80, 0.75, 0.10] 去掉未被消费的格挡位 0.80
    const prng = new SequencePrng([0.5, 0.75, 0.1]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 60,
      scalingStat: attackerDerived.physAtk,
      ratio: 1.2,
      school: 'physical',
      dodgeable: true,
      elapsedSec: 20,
    });

    expect(prng.consumed).toBe(3);
    expect(result.dodgeRoll).toBe(0.5);
    expect(result.varianceRoll).toBe(0.75);
    expect(result.hitTypeRoll).toBe(0.1);
    expect(result.hitType).toBe('crit');

    // raw = 60 + 145 * 1.2 = 234
    // variance = 0.92 + 0.75 * 0.16 = 1.04；t=20s 未触发死斗（倍率 1）
    // preMit = 234 * 1.04 * 1.6 = 389.376
    expect(result.rawDamage).toBe(234);
    expect(result.variance).toBeCloseTo(1.04, 10);
    expect(result.suddenDeathDmgMult).toBe(1);
    expect(result.preMitDmg).toBeCloseTo(389.376, 9);

    // postMit = 389.376 * (100 / 160) = 243.36
    expect(result.mitigation).toBeCloseTo(0.625, 10);
    expect(result.postMitDmg).toBeCloseTo(243.36, 9);

    // effectiveShieldAbsorb = 80 / 1.28 = 62.5
    // hpLoss = round(243.36 - 62.5) = round(180.86) = 181（不被破盾倍率放大）
    expect(result.effectiveShieldAbsorb).toBeCloseTo(62.5, 10);
    expect(result.shieldLoss).toBe(80);
    expect(target.shield).toBe(0);
    expect(result.hpLoss).toBe(181);
    expect(result.actualHpLoss).toBe(181);
    expect(target.hp).toBe(819);

    // traumaAdd = round(181 * 0.18) = round(32.58) = 33；effectiveMaxHp = 1125 - 33 = 1092
    expect(result.traumaAdd).toBe(33);
    expect(target.trauma).toBe(33);
    expect(result.effectiveMaxHp).toBe(1092);
    expect(result.killed).toBe(false);

    // 吸血 = round(181 * 0.10 * 1) = round(18.1) = 18
    expect(result.hooks.lifestealAmount).toBe(18);
    expect(result.hooks.lifestealActual).toBe(18);

    // 反伤 = round(243.36 * 0.15) = round(36.504) = 37
    // 攻方无护盾 -> 37 全额溢出扣血，并按 18% 转化创伤：round(37 * 0.18) = round(6.66) = 7
    expect(result.hooks.thornsAmount).toBe(37);
    expect(result.hooks.thornsShieldAbsorb).toBe(0);
    expect(result.hooks.thornsActualHpLoss).toBe(37);
    expect(result.hooks.thornsTraumaAdd).toBe(7);
    expect(attacker.hp).toBe(981); // 1000 + 18 - 37
    expect(attacker.trauma).toBe(7);
    expect(attacker.shield).toBe(0);

    // 受击涨怒 = min(25, 181 / 1125 * 60) = 9.653333...
    expect(result.hooks.rageGain).toBeCloseTo((181 / 1125) * 60, 10);
    expect(result.hooks.rageGain).toBeCloseTo(9.65, 2);
    expect(target.energy).toBeCloseTo((181 / 1125) * 60, 10);
  });

  it('反伤先由攻击者护盾 1:1 吸收（不吃破盾倍率），仅溢出部分扣血并转化创伤', () => {
    const attackerStats: FiveStats = { con: 25, str: 35, agi: 20, int: 0, spi: 0 };
    const targetStats: FiveStats = { con: 25, str: 0, agi: 15, int: 0, spi: 30 };
    const attackerDerived = deriveStats(attackerStats);
    const attacker = makeCombatant(attackerStats, {
      hp: 1000,
      shield: 36,
    });
    const target = makeCombatant(targetStats, {
      hp: 1000,
      shield: 80,
      pDef: 60,
      thornsRate: 0.15,
    });
    const prng = new SequencePrng([0.5, 0.75, 0.1]);

    const result = resolveDamage({
      attacker,
      target,
      prng,
      baseDmg: 60,
      scalingStat: attackerDerived.physAtk,
      ratio: 1.2,
      school: 'physical',
      dodgeable: true,
      elapsedSec: 20,
    });

    // 反伤 = round(243.36 * 0.15) = 37
    // 攻方护盾 36 按 1:1 吸收（不除以 1.28）-> 溢出 1 点扣血，创伤 round(1 * 0.18) = 0
    expect(result.hooks.thornsAmount).toBe(37);
    expect(result.hooks.thornsShieldAbsorb).toBe(36);
    expect(result.hooks.thornsActualHpLoss).toBe(1);
    expect(result.hooks.thornsTraumaAdd).toBe(0);
    expect(attacker.shield).toBe(0);
    expect(attacker.hp).toBe(999);
    expect(attacker.trauma).toBe(0);
  });
});

describe('独立手算基线 B：急速 CD、死斗 30s 治疗截断与连控递减', () => {
  it('INT=25 -> haste=30，baseCd=6500ms -> actualCd=5000ms（100 ticks）', () => {
    const derived = deriveStats({ con: 0, str: 0, agi: 0, int: 25, spi: 0 });
    expect(derived.haste).toBeCloseTo(30, 10);

    const actualCd = computeActualCdMs(6500, derived.haste);
    expect(actualCd).toBe(5000);
    expect(actualCd / BALANCE.time.tickMs).toBe(100);
  });

  it('30s 死斗倍率与 SPI=30 治疗受创伤上限截断', () => {
    const sudden = computeSuddenDeath(30);
    expect(sudden.overtimeSec).toBe(5);
    expect(sudden.suddenDeathDmgMult).toBeCloseTo(1.3, 10);
    expect(sudden.suddenDeathHealMult).toBeCloseTo(0.75, 10);

    const healerStats: FiveStats = { con: 25, str: 0, agi: 0, int: 0, spi: 30 };
    const healerDerived = deriveStats(healerStats);
    expect(healerDerived.healShieldMult).toBeCloseTo(1.45, 10);
    expect(healerDerived.maxHp).toBe(1125);

    const target = makeCombatant(healerStats, { hp: 750, trauma: 225 });
    expect(target.maxHp).toBe(1125);

    const heal = resolveHeal({
      target,
      rawHeal: 200,
      healShieldMult: healerDerived.healShieldMult,
      suddenDeathHealMult: sudden.suddenDeathHealMult,
    });

    // effectiveMaxHp = 1125 - 225 = 900
    // 理论治疗 = round(200 * 1.45 * 0.75) = round(217.5) = 218
    // 可用空间 = 900 - 750 = 150 -> 实际治疗 150，hp = 900
    expect(heal.effectiveMaxHp).toBe(900);
    expect(heal.requestedHeal).toBe(218);
    expect(heal.actualHeal).toBe(150);
    expect(heal.blockedByCap).toBe(68);
    expect(heal.hpAfter).toBe(900);
    expect(target.hp).toBe(900);
  });

  it('SPI=25（statusResist=0.20）8s 内 4 次 1000ms 眩晕：800 -> 400 -> 200 -> 0（4s 霸体并清空连控链）', () => {
    const derived = deriveStats({ con: 0, str: 0, agi: 0, int: 0, spi: 25 });
    expect(derived.statusResist).toBeCloseTo(0.2, 10);
    const resist = derived.statusResist;

    // 抗性折减：1000 * (1 - 0.20) = 800ms
    const first = resolveHardCc(INITIAL_DR_STATE, 0, 1000, resist);
    expect(first.appliedDurationMs).toBe(800);
    expect(first.multiplier).toBe(1);
    expect(first.immune).toBe(false);
    expect(first.triggeredImmunity).toBe(false);

    const second = resolveHardCc(first.nextState, 1000, 1000, resist);
    expect(second.appliedDurationMs).toBe(400);
    expect(second.multiplier).toBe(0.5);
    expect(second.immune).toBe(false);
    expect(second.triggeredImmunity).toBe(false);

    const third = resolveHardCc(second.nextState, 2000, 1000, resist);
    expect(third.appliedDurationMs).toBe(200);
    expect(third.multiplier).toBe(0.25);
    expect(third.immune).toBe(false);
    expect(third.triggeredImmunity).toBe(false);

    // 第 4 次：0ms，进入 4000ms 霸体（3000 + 4000 = 7000），清空连控链
    const fourth = resolveHardCc(third.nextState, 3000, 1000, resist);
    expect(fourth.appliedDurationMs).toBe(0);
    expect(fourth.immune).toBe(true);
    expect(fourth.triggeredImmunity).toBe(true);
    expect(fourth.priorCountInWindow).toBe(3);
    expect(fourth.nextState.applied).toEqual([]);
    expect(fourth.nextState.immunityUntilMs).toBe(7000);
  });
});

describe('PRNG 确定性回归测试', () => {
  it('相同 seed 的 Mulberry32 产出完全一致序列，且首 6 项等于算法快照', () => {
    const a = createMulberry32(12345);
    const b = createMulberry32(12345);
    const seqA = Array.from({ length: 32 }, () => a.next());
    const seqB = Array.from({ length: 32 }, () => b.next());

    expect(seqA).toEqual(seqB);
    expect(seqA.slice(0, 6)).toEqual([
      0.9797282677609473,
      0.3067522644996643,
      0.484205421525985,
      0.817934412509203,
      0.5094283693470061,
      0.34747186047025025,
    ]);
    for (const value of seqA) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('不同 seed 产出不同序列', () => {
    const a = createMulberry32(1);
    const b = createMulberry32(2);
    expect(a.next()).not.toBe(b.next());
  });

  it('SequencePrng 按注入顺序消费，耗尽后抛错', () => {
    const prng = new SequencePrng([0.1, 0.2, 0.3]);
    expect(prng.consumed).toBe(0);
    expect(prng.next()).toBe(0.1);
    expect(prng.next()).toBe(0.2);
    expect(prng.consumed).toBe(2);
    expect(prng.next()).toBe(0.3);
    expect(prng.consumed).toBe(3);
    expect(() => prng.next()).toThrow(/SequencePrng/);
    expect(() => new SequencePrng([1])).toThrow(RangeError);
  });
});
