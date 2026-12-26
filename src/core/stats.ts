import { BALANCE } from '../config/balance';
import type {
  CcResolution,
  DerivedStats,
  DrState,
  FiveStats,
  SuddenDeathState,
} from '../types/combat';

/** 数值边界钳位工具。 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 将毫秒时间对齐到 50ms Tick 的整数倍。 */
export function roundTo50(ms: number): number {
  const align = BALANCE.cooldown.alignMs;
  return Math.round(ms / align) * align;
}

/** 受不可逆创伤约束后的有效生命上限。 */
export function computeEffectiveMaxHp(maxHp: number, trauma: number): number {
  return Math.max(BALANCE.combat.minEffectiveMaxHp, maxHp - trauma);
}

/**
 * 五维衍生属性推导（docs/spec.md 第 2 节）。
 * 不产生任何随机数，纯函数。
 */
export function deriveStats(stats: FiveStats): DerivedStats {
  const conCfg = BALANCE.stats.con;
  const strCfg = BALANCE.stats.str;
  const agiCfg = BALANCE.stats.agi;
  const intCfg = BALANCE.stats.int;
  const spiCfg = BALANCE.stats.spi;

  const statusResistDenominator = stats.spi + spiCfg.statusResistHalfPoint;

  return {
    maxHp: conCfg.baseMaxHp + stats.con * conCfg.maxHpPerCon,
    mass: Math.max(
      BALANCE.combat.minMass,
      conCfg.baseMass + stats.con * conCfg.massPerCon,
    ),
    hpRegenPerSec: stats.con * conCfg.hpRegenPerSecPerCon,

    physAtk: strCfg.basePhysAtk + stats.str * strCfg.physAtkPerStr,
    shieldBreakMult: Math.max(
      BALANCE.combat.minShieldBreakMult,
      strCfg.baseShieldBreakMult + stats.str * strCfg.shieldBreakMultPerStr,
    ),
    poiseBreak: strCfg.basePoiseBreak + stats.str * strCfg.poiseBreakPerStr,

    atkSpeedMult: agiCfg.baseAtkSpeedMult + stats.agi * agiCfg.atkSpeedMultPerAgi,
    moveSpeed: agiCfg.baseMoveSpeed + stats.agi * agiCfg.moveSpeedPerAgi,
    dodgeRate: clamp(
      stats.agi * agiCfg.dodgeRatePerAgi,
      agiCfg.dodgeRateMin,
      agiCfg.dodgeRateMax,
    ),
    critRate: clamp(
      agiCfg.baseCritRate + stats.agi * agiCfg.critRatePerAgi,
      agiCfg.critRateMin,
      agiCfg.critRateMax,
    ),

    magicAtk: intCfg.baseMagicAtk + stats.int * intCfg.magicAtkPerInt,
    haste: stats.int * intCfg.hastePerInt,
    aoeScale:
      1 + Math.min(stats.int * intCfg.aoeScalePerInt, intCfg.aoeScaleBonusMax),
    projSpeedScale:
      1 +
      Math.min(
        stats.int * intCfg.projSpeedScalePerInt,
        intCfg.projSpeedScaleBonusMax,
      ),

    energyRegenPerSec:
      spiCfg.baseEnergyRegenPerSec +
      stats.spi * spiCfg.energyRegenPerSecPerSpi,
    healShieldMult:
      spiCfg.baseHealShieldMult + stats.spi * spiCfg.healShieldMultPerSpi,
    statusResist:
      statusResistDenominator > 0 ? stats.spi / statusResistDenominator : 0,
    buffDurationMult:
      spiCfg.baseBuffDurationMult +
      Math.min(
        stats.spi * spiCfg.buffDurationMultPerSpi,
        spiCfg.buffDurationMultBonusMax,
      ),
  };
}

/**
 * 双曲线防御减伤：mitigation = 100 / (100 + def)。
 * 真伤不走本函数（恒为 1.0）。
 */
export function computeMitigation(def: number): number {
  const safeDef = Math.max(0, def);
  return BALANCE.combat.defenseConstant / (BALANCE.combat.defenseConstant + safeDef);
}

/**
 * 技能实际冷却：roundTo50(baseCdMs / (1 + haste / 100))。
 */
export function computeActualCdMs(baseCdMs: number, haste: number): number {
  const factor = Math.max(
    BALANCE.cooldown.minHasteFactor,
    1 + haste / 100,
  );
  return Math.max(0, roundTo50(Math.max(0, baseCdMs) / factor));
}

/**
 * GCD 实际时长：默认 400ms，受急速缩短但下限 250ms，并对齐 50ms。
 */
export function computeGcdMs(haste: number): number {
  const factor = Math.max(
    BALANCE.cooldown.minHasteFactor,
    1 + haste / 100,
  );
  const raw = BALANCE.cooldown.baseGcdMs / factor;
  return clamp(
    roundTo50(raw),
    BALANCE.cooldown.minGcdMs,
    BALANCE.cooldown.baseGcdMs,
  );
}

/**
 * 25s 死斗疲劳倍率。
 * overtime = max(0, elapsedSec - 25)
 * suddenDeathDmgMult = 1 + overtime * 0.06
 * suddenDeathHealMult = max(0.15, 1 - overtime * 0.05)
 */
export function computeSuddenDeath(elapsedSec: number): SuddenDeathState {
  const cfg = BALANCE.suddenDeath;
  const overtimeSec = Math.max(0, elapsedSec - cfg.startSec);
  return {
    overtimeSec,
    suddenDeathDmgMult: 1 + overtimeSec * cfg.dmgMultPerSec,
    suddenDeathHealMult: Math.max(
      cfg.minHealMult,
      1 - overtimeSec * cfg.healMultPerSec,
    ),
  };
}

/** 连控递减初始状态。 */
export const INITIAL_DR_STATE: DrState = {
  applied: [],
  immunityUntilMs: 0,
};

/**
 * 连控递减纯计算：
 * - 硬控基础时长先受异常抗性折减：baseDuration * (1 - statusResist)；
 * - 8 秒滑动窗口内第 1/2/3 次硬控分别按 100% / 50% / 25% 生效，并对齐 50ms；
 * - 第 4 次触发 4000ms 霸体免疫并清空连控链，霸体结束后重新从 100% 计算；
 * - 霸体期间硬控直接无效且不延长霸体。
 */
export function resolveHardCc(
  state: DrState,
  nowMs: number,
  baseDurationMs: number,
  statusResist = 0,
): CcResolution {
  const cfg = BALANCE.dr;
  const windowStart = nowMs - cfg.windowMs;
  const active = state.applied.filter((record) => record.atMs > windowStart);
  const priorCountInWindow = active.length;

  if (nowMs < state.immunityUntilMs) {
    return {
      appliedDurationMs: 0,
      multiplier: 0,
      immune: true,
      triggeredImmunity: false,
      priorCountInWindow,
      nextState: state,
    };
  }

  if (priorCountInWindow + 1 >= cfg.immunityTriggerCount) {
    return {
      appliedDurationMs: 0,
      multiplier: 0,
      immune: true,
      triggeredImmunity: true,
      priorCountInWindow,
      nextState: {
        applied: [],
        immunityUntilMs: nowMs + cfg.immunityDurationMs,
      },
    };
  }

  const multiplier =
    cfg.multipliers[priorCountInWindow] ??
    cfg.multipliers[cfg.multipliers.length - 1] ??
    0;
  const resistMult = 1 - clamp(statusResist, 0, 1);
  const appliedDurationMs = Math.max(
    0,
    roundTo50(Math.max(0, baseDurationMs) * resistMult * multiplier),
  );
  const record = { atMs: nowMs, durationMs: appliedDurationMs };

  return {
    appliedDurationMs,
    multiplier,
    immune: false,
    triggeredImmunity: false,
    priorCountInWindow,
    nextState: {
      applied: [...active, record],
      immunityUntilMs: 0,
    },
  };
}
