/**
 * 全部平衡常量集中定义（docs/spec.md）。
 * 严禁在 core/ 中散落魔术数字。
 */
export const BALANCE = {
  /** 仿真时钟与战场规格 */
  time: {
    tickMs: 50,
    dtSec: 0.05,
    heartbeatTicks: 10,
    heartbeatMs: 500,
    maxTicks: 1200,
    maxBattleMs: 60000,
  },

  /** 五维属性推导系数 */
  stats: {
    con: {
      baseMaxHp: 500,
      maxHpPerCon: 25,
      baseMass: 1,
      massPerCon: 0.02,
      hpRegenPerSecPerCon: 0.4,
    },
    str: {
      basePhysAtk: 40,
      physAtkPerStr: 3,
      baseShieldBreakMult: 1,
      shieldBreakMultPerStr: 0.008,
      basePoiseBreak: 10,
      poiseBreakPerStr: 0.5,
    },
    agi: {
      baseAtkSpeedMult: 1,
      atkSpeedMultPerAgi: 0.012,
      baseMoveSpeed: 120,
      moveSpeedPerAgi: 2.5,
      dodgeRatePerAgi: 0.004,
      dodgeRateMin: 0,
      dodgeRateMax: 0.35,
      baseCritRate: 0.05,
      critRatePerAgi: 0.006,
      critRateMin: 0,
      critRateMax: 0.75,
    },
    int: {
      baseMagicAtk: 40,
      magicAtkPerInt: 3,
      hastePerInt: 1.2,
      aoeScalePerInt: 0.003,
      aoeScaleBonusMax: 0.25,
      projSpeedScalePerInt: 0.004,
      projSpeedScaleBonusMax: 0.35,
    },
    spi: {
      baseEnergyRegenPerSec: 8,
      energyRegenPerSecPerSpi: 0.4,
      baseHealShieldMult: 1,
      healShieldMultPerSpi: 0.015,
      statusResistHalfPoint: 100,
      baseBuffDurationMult: 1,
      buffDurationMultPerSpi: 0.005,
      buffDurationMultBonusMax: 0.4,
    },
  },

  /** 核心战斗结算常量 */
  combat: {
    defenseConstant: 100,
    trueDamageMitigation: 1,

    varianceMin: 0.92,
    varianceSpan: 0.16,

    critMult: 1.6,
    grazeMult: 0.65,
    grazeWindow: 0.1,

    blockMult: 0.5,

    traumaRatio: 0.18,
    minEffectiveMaxHp: 1,

    rageCap: 25,
    ragePerHpPct: 60,

    killSplashRange: 150,
    killCdRefundRatio: 0.3,

    /** 数值消毒下限（docs/rules/40-security.md） */
    minMass: 0.1,
    minShieldBreakMult: 0.1,
  },

  /** 技能急速与 GCD */
  cooldown: {
    alignMs: 50,
    baseGcdMs: 400,
    minGcdMs: 250,
    /** 急速分母下限（除零保护） */
    minHasteFactor: 0.1,
  },

  /** 25s 死斗疲劳 */
  suddenDeath: {
    startSec: 25,
    dmgMultPerSec: 0.06,
    healMultPerSec: 0.05,
    minHealMult: 0.15,
  },

  /** 8s 滑动窗口连控递减 */
  dr: {
    windowMs: 8000,
    multipliers: [1, 0.5, 0.25],
    immunityTriggerCount: 4,
    immunityDurationMs: 4000,
  },

  /** 竞技场规格（Slice 2 使用） */
  arena: {
    width: 800,
    height: 500,
    pillars: [
      { x: 260, y: 250, radius: 30 },
      { x: 540, y: 250, radius: 30 },
    ],
    wallDamageMaxHpRatio: 0.08,
    wallStunMs: 600,
  },

  /** 召唤物防崩铁律（Slice 4 使用） */
  summon: {
    maxCount: 3,
    maxCountWithPassive: 4,
    heartbeatHpLossRatio: 0.025,
    mass: 0.2,
    aggroWeight: 0.35,
  },
} as const;
