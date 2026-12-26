/**
 * 代码打击感（Hit Feel）集中可调参数表。
 * 仅存放客户端演出参数，不参与任何战斗数值结算；core/ 内核完全无感知。
 */

/** 打击反馈等级：决定顿帧、闪白、震屏、粒子与飘字力度。 */
export type ImpactTier =
  | 'graze'
  | 'normal'
  | 'heavy'
  | 'crit'
  | 'shieldBreak'
  | 'wallSlam'
  | 'death'
  | 'summonDeath';

/** 单个等级的完整反馈参数。 */
export interface ImpactProfile {
  /** 基础顿帧时长（ms，进入 BattlePlayer 后按倍速缩放）。 */
  readonly hitstopMs: number;
  /** 受击闪白持续时长（ms，按真实时间衰减）。 */
  readonly flashMs: number;
  /** 闪白峰值强度 0~1（叠加在单位白色覆盖层的 alpha 上）。 */
  readonly flashStrength: number;
  /** 方向性震屏峰值位移（px）。 */
  readonly shakeAmplitudePx: number;
  /** 震屏持续时长（ms）。 */
  readonly shakeDurationMs: number;
  /** 径向爆裂火花数量。 */
  readonly sparkCount: number;
  /** 扩散环最大半径（px，0 表示不生成）。 */
  readonly ringRadiusPx: number;
  /** 扩散环存活时长（ms）。 */
  readonly ringDurationMs: number;
  /** 直线碎片数量（破盾碎片）。 */
  readonly shardCount: number;
  /** 阻尼碎石数量（撞墙碎石）。 */
  readonly debrisCount: number;
}

/** 分层飘字类型。 */
export type FloatingTextKind =
  | 'normal'
  | 'crit'
  | 'graze'
  | 'shield'
  | 'trauma'
  | 'heal';

/** 单类飘字的视觉样式与动画参数。 */
export interface FloatingTextStyle {
  readonly color: string;
  readonly strokeColor: string;
  readonly fontSizePx: number;
  readonly fontWeight: 'normal' | 'bold';
  /** 飘字总存活时长（ms）。 */
  readonly lifetimeMs: number;
  /** 上升速度（px/s）。 */
  readonly riseSpeedPxPerSec: number;
  /** 弹出缩放动画时长（ms）。 */
  readonly popDurationMs: number;
  /** 弹出起始缩放。 */
  readonly popStartScale: number;
  /** 弹出峰值缩放（>1 表示放大回弹，=1 表示仅从起始缩放收敛到 1）。 */
  readonly popPeakScale: number;
  /** 峰值出现的时间占比 0~1。 */
  readonly popPeakRatio: number;
}

export const VFX_CONFIG = {
  /** 各打击等级基线（顿帧 / 闪白 / 方向性震屏 / 冲击波与粒子）。 */
  impacts: {
    /** 擦伤 / DoT / 次要伤害：无顿帧，极轻反馈。 */
    graze: {
      hitstopMs: 0,
      flashMs: 45,
      flashStrength: 0.4,
      shakeAmplitudePx: 1,
      shakeDurationMs: 60,
      sparkCount: 2,
      ringRadiusPx: 0,
      ringDurationMs: 0,
      shardCount: 0,
      debrisCount: 0,
    },
    /** 普通命中：20ms 轻顿 + 70ms 闪白 + 2px 微震屏。 */
    normal: {
      hitstopMs: 20,
      flashMs: 70,
      flashStrength: 0.55,
      shakeAmplitudePx: 2,
      shakeDurationMs: 80,
      sparkCount: 4,
      ringRadiusPx: 0,
      ringDurationMs: 0,
      shardCount: 0,
      debrisCount: 0,
    },
    /** 重击 / 主动技能命中：40ms 顿帧 + 90ms 闪白 + 5px 方向震屏。 */
    heavy: {
      hitstopMs: 40,
      flashMs: 90,
      flashStrength: 0.7,
      shakeAmplitudePx: 5,
      shakeDurationMs: 120,
      sparkCount: 8,
      ringRadiusPx: 0,
      ringDurationMs: 0,
      shardCount: 0,
      debrisCount: 0,
    },
    /** 暴击：75ms 顿帧 + 110ms 闪白 + 8px 方向震屏 + 爆裂火花。 */
    crit: {
      hitstopMs: 75,
      flashMs: 110,
      flashStrength: 0.9,
      shakeAmplitudePx: 8,
      shakeDurationMs: 160,
      sparkCount: 14,
      ringRadiusPx: 0,
      ringDurationMs: 0,
      shardCount: 0,
      debrisCount: 0,
    },
    /** 破盾：55ms 顿帧 + 青白扩散环 + 护盾碎片。 */
    shieldBreak: {
      hitstopMs: 55,
      flashMs: 90,
      flashStrength: 0.8,
      shakeAmplitudePx: 4,
      shakeDurationMs: 120,
      sparkCount: 0,
      ringRadiusPx: 44,
      ringDurationMs: 260,
      shardCount: 10,
      debrisCount: 0,
    },
    /** 撞墙 / 撞柱：70ms 顿帧 + 法线方向 9px 震屏 + 冲击波环 + 8 颗阻尼碎石。 */
    wallSlam: {
      hitstopMs: 70,
      flashMs: 95,
      flashStrength: 0.75,
      shakeAmplitudePx: 9,
      shakeDurationMs: 180,
      sparkCount: 0,
      ringRadiusPx: 62,
      ringDurationMs: 320,
      shardCount: 0,
      debrisCount: 8,
    },
    /** 英雄击倒：90ms 顿帧 + 10px 大震屏 + 击倒扩散波。 */
    death: {
      hitstopMs: 90,
      flashMs: 110,
      flashStrength: 0.85,
      shakeAmplitudePx: 10,
      shakeDurationMs: 200,
      sparkCount: 6,
      ringRadiusPx: 78,
      ringDurationMs: 360,
      shardCount: 0,
      debrisCount: 0,
    },
    /** 召唤物消散：轻量版击倒反馈，避免抢戏。 */
    summonDeath: {
      hitstopMs: 25,
      flashMs: 60,
      flashStrength: 0.6,
      shakeAmplitudePx: 4,
      shakeDurationMs: 110,
      sparkCount: 3,
      ringRadiusPx: 36,
      ringDurationMs: 220,
      shardCount: 0,
      debrisCount: 0,
    },
  } satisfies Record<ImpactTier, ImpactProfile>,

  /** 分层飘字：字号 / 配色 / 弹出回弹 / 防重叠错位 / 同屏上限。 */
  floatingText: {
    /** 同一单位连续跳字的判定窗口（ms）与错位层数（横向左右 + 纵向抬升）。 */
    laneStepMs: 200,
    laneCount: 4,
    laneOffsetX: 14,
    laneOffsetY: 16,
    /** 同屏最大活跃飘字数量（超出时淘汰最旧，防止对象堆积）。 */
    maxActive: 48,
    /** 生命末尾淡出占比。 */
    fadeTailRatio: 0.35,
    styles: {
      /** 普通伤害：白 / 浅灰。 */
      normal: {
        color: '#f4f4f5',
        strokeColor: '#09090b',
        fontSizePx: 17,
        fontWeight: 'bold',
        lifetimeMs: 780,
        riseSpeedPxPerSec: 44,
        popDurationMs: 90,
        popStartScale: 0.85,
        popPeakScale: 1,
        popPeakRatio: 0.45,
      },
      /** 暴击：金黄放大 + 弹出缩放回弹。 */
      crit: {
        color: '#fde047',
        strokeColor: '#78350f',
        fontSizePx: 25,
        fontWeight: 'bold',
        lifetimeMs: 950,
        riseSpeedPxPerSec: 56,
        popDurationMs: 190,
        popStartScale: 0.35,
        popPeakScale: 1.35,
        popPeakRatio: 0.45,
      },
      /** 擦伤 / 减免：偏小灰白。 */
      graze: {
        color: '#d4d4d8',
        strokeColor: '#18181b',
        fontSizePx: 13,
        fontWeight: 'normal',
        lifetimeMs: 620,
        riseSpeedPxPerSec: 36,
        popDurationMs: 70,
        popStartScale: 0.9,
        popPeakScale: 1,
        popPeakRatio: 0.45,
      },
      /** 护盾吸收：青蓝。 */
      shield: {
        color: '#67e8f9',
        strokeColor: '#083344',
        fontSizePx: 17,
        fontWeight: 'bold',
        lifetimeMs: 820,
        riseSpeedPxPerSec: 42,
        popDurationMs: 90,
        popStartScale: 0.85,
        popPeakScale: 1,
        popPeakRatio: 0.45,
      },
      /** 创伤加深：暗红 / 紫红。 */
      trauma: {
        color: '#be123c',
        strokeColor: '#1f0812',
        fontSizePx: 13,
        fontWeight: 'bold',
        lifetimeMs: 720,
        riseSpeedPxPerSec: 34,
        popDurationMs: 80,
        popStartScale: 0.9,
        popPeakScale: 1,
        popPeakRatio: 0.45,
      },
      /** 治疗：翠绿 `+数值`。 */
      heal: {
        color: '#4ade80',
        strokeColor: '#052e16',
        fontSizePx: 18,
        fontWeight: 'bold',
        lifetimeMs: 820,
        riseSpeedPxPerSec: 46,
        popDurationMs: 100,
        popStartScale: 0.8,
        popPeakScale: 1,
        popPeakRatio: 0.45,
      },
    } satisfies Record<FloatingTextKind, FloatingTextStyle>,
  },

  /** 方向性震屏：沿冲击矢量推出后阻尼回弹，禁止纯随机抖动。 */
  shake: {
    /** 多道冲击叠加后的最大向量位移（px）。 */
    maxAmplitudePx: 22,
    /** 余弦回弹周数（1.25 → 推出后完整反向回弹再衰减）。 */
    rebounds: 1.25,
  },

  /** 受击闪白：单次最长持续时间上限（ms）。 */
  flash: {
    maxDurationMs: 400,
  },

  /** 粒子与冲击波环集中配色与上限。 */
  particles: {
    /** 同屏最大粒子数（超出淘汰最旧）。 */
    maxCount: 180,
    /** 同屏最大扩散环数。 */
    maxRings: 24,
    sparkColors: [0xfef3c7, 0xffffff, 0xe4e4e7],
    critSparkColors: [0xfde047, 0xffffff, 0xfbbf24],
    deathSparkColors: [0xfda4af, 0xffffff, 0xfecdd3],
    shieldShardColors: [0xa5f3fc, 0x67e8f9, 0xffffff],
    debrisColors: [0xa1a1aa, 0x71717a, 0xd4d4d8],
    ringDefaultColor: 0xffffff,
    ringShieldColor: 0x67e8f9,
    ringWallColor: 0xd6d3d1,
    ringDeathColor: 0xfda4af,
  },
} as const;
