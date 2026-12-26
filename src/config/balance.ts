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
    /** 石柱开关：false 时为空场（用于测试对比） */
    pillarsEnabled: true,
    wallDamageMaxHpRatio: 0.08,
    wallStunMs: 600,
  },

  /** 空间物理与伪 Z 轴（Slice 2 使用） */
  spatial: {
    /** 默认英雄碰撞半径（px） */
    heroRadius: 20,
    /** 默认召唤物碰撞半径（px） */
    summonRadius: 12,
    /** 击退防隧穿分段步长上限（px） */
    knockbackMaxStepPx: 10,
    /** 石柱推出与边界复钳的最大迭代次数（防死循环） */
    pillarResolveMaxPasses: 4,
    /** 伪 Z 轴重力加速度（px/s^2） */
    gravity: 900,
    /** 越障/高空阈值：z >= 该值视为高空，跳过与地面单位的软挤开（px） */
    airbornePassZ: 30,
  },

  /** 动作状态机与资源常量（Slice 3 使用） */
  action: {
    /** 默认能量上限 */
    defaultMaxEnergy: 100,
    /** 默认开局能量（未显式传入 energy 时使用） */
    defaultInitialEnergy: 30,
    /** 前摇被打断时，该技能进入实际冷却的比例 */
    interruptCdPenaltyRatio: 0.5,
    /** 前摇被打断时，扣除能量消耗的比例 */
    interruptEnergyPenaltyRatio: 0.5,
  },

  /** 召唤物防崩铁律（Slice 4 使用） */
  summon: {
    maxCount: 3,
    maxCountWithPassive: 4,
    heartbeatHpLossRatio: 0.025,
    mass: 0.2,
    aggroWeight: 0.35,
    /** 击杀召唤物溢出伤害溅射搜索半径（px，优先召唤主） */
    overflowRadius: 150,
    /** 击杀召唤物返还击杀技能剩余冷却比例 */
    killCdRefundRatio: 0.3,
    /** 多只召唤物连续生成时的间距（px） */
    spawnSpacing: 30,
    /** 召唤技能默认相对施法者的生成偏移 */
    defaultSpawnOffset: { x: 40, y: 0 },
  },

  /** 拾取物（Slice 4 使用） */
  pickup: {
    /** 可拾取触发半径（px，圆心距） */
    radius: 24,
    /** 拾取物默认存在时长（ms） */
    maxLifetimeMs: 10000,
  },
} as const;
