import { BALANCE } from '../config/balance';
import type {
  CombatantSlice,
  DamageHooks,
  DamageInput,
  DamageResult,
  HealInput,
  HealResult,
  HitType,
} from '../types/combat';
import {
  computeEffectiveMaxHp,
  computeMitigation,
  computeSuddenDeath,
} from './stats';

interface HpDamageOutcome {
  actualHpLoss: number;
  traumaAdd: number;
  effectiveMaxHp: number;
}

function emptyHooks(): DamageHooks {
  return {
    lifestealAmount: 0,
    lifestealActual: 0,
    thornsAmount: 0,
    thornsShieldAbsorb: 0,
    thornsActualHpLoss: 0,
    thornsTraumaAdd: 0,
    rageGain: 0,
  };
}

/** 直接扣减生命并转化不可逆创伤（用于步骤 6 与反伤二次伤害）。 */
function applyHpDamage(target: CombatantSlice, amount: number): HpDamageOutcome {
  const currentHp = Math.max(0, target.hp);
  const actualHpLoss = Math.min(currentHp, Math.max(0, amount));
  target.hp = currentHp - actualHpLoss;

  const traumaAdd = Math.round(actualHpLoss * BALANCE.combat.traumaRatio);
  target.trauma += traumaAdd;

  return {
    actualHpLoss,
    traumaAdd,
    effectiveMaxHp: computeEffectiveMaxHp(target.maxHp, target.trauma),
  };
}

function terminatedResult(
  target: CombatantSlice,
  opts: {
    dodged: boolean;
    invulnerable: boolean;
    dodgeRoll: number | null;
    suddenDeathDmgMult: number;
  },
): DamageResult {
  return {
    dodged: opts.dodged,
    invulnerable: opts.invulnerable,

    dodgeRoll: opts.dodgeRoll,
    varianceRoll: null,
    hitTypeRoll: null,

    hitType: null,
    variance: 0,
    rawDamage: 0,
    hitTypeMult: 0,
    blockMult: 0,
    suddenDeathDmgMult: opts.suddenDeathDmgMult,

    preMitDmg: 0,
    mitigation: 0,
    postMitDmg: 0,

    effectiveShieldAbsorb: 0,
    shieldLoss: 0,
    hpLoss: 0,

    actualHpLoss: 0,
    traumaAdd: 0,
    effectiveMaxHp: computeEffectiveMaxHp(target.maxHp, target.trauma),
    killed: false,

    hooks: emptyHooks(),
  };
}

/**
 * 7 步伤害结算管线（docs/spec.md 第 3 节）。
 * 严格按 1→7 顺序原地更新 attacker/target 的生命、护盾、创伤与怒气。
 */
export function resolveDamage(input: DamageInput): DamageResult {
  const { attacker, target, prng } = input;
  const combat = BALANCE.combat;
  const sudden = computeSuddenDeath(input.elapsedSec);

  // 步骤 1：命中 / 闪避（仅可闪避技能消费 u1）
  let dodgeRoll: number | null = null;
  if (input.dodgeable) {
    dodgeRoll = prng.next();
    if (dodgeRoll < target.dodgeRate) {
      return terminatedResult(target, {
        dodged: true,
        invulnerable: false,
        dodgeRoll,
        suddenDeathDmgMult: sudden.suddenDeathDmgMult,
      });
    }
  }

  // 步骤 2：无敌 / 格挡
  if (target.invulnerable) {
    return terminatedResult(target, {
      dodged: false,
      invulnerable: true,
      dodgeRoll,
      suddenDeathDmgMult: sudden.suddenDeathDmgMult,
    });
  }
  const blockMult = target.blocking ? combat.blockMult : 1;

  // 步骤 3：基础伤害 + 浮动 ±8% + 单骰表（暴击 / 擦伤）
  const varianceRoll = prng.next();
  const variance =
    combat.varianceMin + varianceRoll * combat.varianceSpan;

  const hitTypeRoll = prng.next();
  let hitType: HitType;
  let hitTypeMult: number;
  if (hitTypeRoll < attacker.critRate) {
    hitType = 'crit';
    hitTypeMult = combat.critMult;
  } else if (hitTypeRoll < attacker.critRate + combat.grazeWindow) {
    hitType = 'graze';
    hitTypeMult = combat.grazeMult;
  } else {
    hitType = 'normal';
    hitTypeMult = 1;
  }

  const rawDamage = input.baseDmg + input.scalingStat * input.ratio;
  const preMitDmg =
    rawDamage *
    variance *
    hitTypeMult *
    blockMult *
    sudden.suddenDeathDmgMult;

  // 步骤 4：防御减伤
  let mitigation: number;
  if (input.school === 'true') {
    mitigation = combat.trueDamageMitigation;
  } else if (input.school === 'physical') {
    mitigation = computeMitigation(target.pDef);
  } else {
    mitigation = computeMitigation(target.mDef);
  }
  const postMitDmg = preMitDmg * mitigation;

  // 步骤 5：护盾吸收（破盾不放大溢出）
  const shieldBreakMult = Math.max(
    combat.minShieldBreakMult,
    attacker.shieldBreakMult,
  );
  const currentShield = Math.max(0, target.shield);
  const effectiveShieldAbsorb = currentShield / shieldBreakMult;

  let shieldLoss: number;
  let hpLoss: number;
  if (postMitDmg <= effectiveShieldAbsorb) {
    shieldLoss = Math.round(postMitDmg * shieldBreakMult);
    target.shield = Math.max(0, currentShield - shieldLoss);
    hpLoss = 0;
  } else {
    shieldLoss = currentShield;
    target.shield = 0;
    hpLoss = Math.round(postMitDmg - effectiveShieldAbsorb);
  }

  // 步骤 6：真实扣血与不可逆创伤
  const damaged = applyHpDamage(target, hpLoss);
  const killed = target.hp <= 0;

  // 步骤 7：事件钩子（isSecondary 时全部跳过，防止反伤/吸血递归）
  const hooks = emptyHooks();
  if (!input.isSecondary) {
    // 吸血（受攻击者创伤上限约束）
    const lifestealAmount = Math.round(
      damaged.actualHpLoss * attacker.lifestealRate * sudden.suddenDeathHealMult,
    );
    hooks.lifestealAmount = lifestealAmount;
    if (lifestealAmount > 0) {
      const attackerCap = computeEffectiveMaxHp(attacker.maxHp, attacker.trauma);
      const room = Math.max(0, attackerCap - attacker.hp);
      const lifestealActual = Math.min(lifestealAmount, room);
      attacker.hp += lifestealActual;
      hooks.lifestealActual = lifestealActual;
    }

    // 反伤（isSecondary: true）：真实伤害不吃防御，先由攻击者护盾 1:1 吸收
    //（不吃破盾倍率），剩余溢出再扣减生命并按 18% 转化为创伤，不再触发任何钩子
    const thornsAmount = Math.round(postMitDmg * target.thornsRate);
    hooks.thornsAmount = thornsAmount;
    if (thornsAmount > 0) {
      const attackerShield = Math.max(0, attacker.shield);
      const thornsShieldAbsorb = Math.min(attackerShield, thornsAmount);
      attacker.shield = attackerShield - thornsShieldAbsorb;
      hooks.thornsShieldAbsorb = thornsShieldAbsorb;

      const overflow = thornsAmount - thornsShieldAbsorb;
      if (overflow > 0) {
        const thornsOutcome = applyHpDamage(attacker, overflow);
        hooks.thornsActualHpLoss = thornsOutcome.actualHpLoss;
        hooks.thornsTraumaAdd = thornsOutcome.traumaAdd;
      }
    }

    // 受击涨怒
    const rageGain =
      target.maxHp > 0
        ? Math.min(
            combat.rageCap,
            (damaged.actualHpLoss / target.maxHp) * combat.ragePerHpPct,
          )
        : 0;
    target.energy += rageGain;
    hooks.rageGain = rageGain;
  }

  return {
    dodged: false,
    invulnerable: false,

    dodgeRoll,
    varianceRoll,
    hitTypeRoll,

    hitType,
    variance,
    rawDamage,
    hitTypeMult,
    blockMult,
    suddenDeathDmgMult: sudden.suddenDeathDmgMult,

    preMitDmg,
    mitigation,
    postMitDmg,

    effectiveShieldAbsorb,
    shieldLoss,
    hpLoss,

    actualHpLoss: damaged.actualHpLoss,
    traumaAdd: damaged.traumaAdd,
    effectiveMaxHp: damaged.effectiveMaxHp,
    killed,

    hooks,
  };
}

/**
 * 治疗结算：先按治疗倍率取整，再被 target 的有效生命上限（maxHp - trauma）截断。
 * 任何治疗都不可超过 effectiveMaxHp。
 */
export function resolveHeal(input: HealInput): HealResult {
  const { target } = input;
  const healShieldMult = input.healShieldMult ?? 1;
  const suddenDeathHealMult = input.suddenDeathHealMult ?? 1;

  const requestedHeal = Math.max(
    0,
    Math.round(
      Math.max(0, input.rawHeal) * healShieldMult * suddenDeathHealMult,
    ),
  );
  const effectiveMaxHp = computeEffectiveMaxHp(target.maxHp, target.trauma);
  const room = Math.max(0, effectiveMaxHp - target.hp);
  const actualHeal = Math.min(requestedHeal, room);
  target.hp += actualHeal;

  return {
    requestedHeal,
    actualHeal,
    blockedByCap: requestedHeal - actualHeal,
    effectiveMaxHp,
    hpAfter: target.hp,
  };
}
