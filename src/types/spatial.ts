import type {
  CcResolution,
  CombatantSlice,
  DamageResult,
  DrState,
} from './combat';

/** 2D 平面向量。 */
export interface Vec2 {
  x: number;
  y: number;
}

/**
 * 空间实体快照（二维坐标 + 圆碰撞半径 + 质量 + 伪 Z 轴状态）。
 * 物理函数按原地更新 x/y/z/vz 的约定操作，调用方需要快照时自行拷贝。
 */
export interface SpatialEntity {
  id: string;
  x: number;
  y: number;
  radius: number;
  /** 质量：决定软挤开位移权重与击退距离（mass 越低被推得越远）。 */
  mass: number;
  /** 伪 Z 轴高度（px），0 表示贴地。 */
  z: number;
  /** 垂直速度（px/s），正值为上升。 */
  vz: number;
}

/** 石柱（圆形障碍）配置。 */
export interface PillarConfig {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

/** 竞技场配置：矩形边界 + 石柱列表与开关 + 撞墙结算参数。 */
export interface ArenaConfig {
  readonly width: number;
  readonly height: number;
  readonly pillars: readonly PillarConfig[];
  /** 石柱开关：false 时为空场（仅边界碰撞生效）。 */
  readonly pillarsEnabled: boolean;
  /** 撞墙附加伤害占 maxHp 比例（固定物理伤害）。 */
  readonly wallDamageMaxHpRatio: number;
  /** 撞墙基础眩晕时长（ms，进入 statusResist 与连控 DR 前）。 */
  readonly wallStunMs: number;
}

/** 撞墙类型：竞技场边界 / 石柱。 */
export type WallImpactKind = 'boundary' | 'pillar';

/** 击退撞墙的位置信息。 */
export interface WallImpact {
  kind: WallImpactKind;
  /** 撞到的石柱索引（kind === 'pillar' 时有效，否则为 null）。 */
  pillarIndex: number | null;
  /** 钳位后的合法接触点坐标。 */
  x: number;
  y: number;
}

/** 撞墙结算结果：固定物理伤害（isSecondary）+ 走 statusResist/连控 DR 的眩晕。 */
export interface WallSlamResult {
  impact: WallImpact;
  /** 撞墙附加伤害的 7 步管线结果（不可闪避/暴击/浮动，受 pDef 减伤，可吃死斗增伤，isSecondary: true）。 */
  damage: DamageResult;
  /**
   * 撞墙眩晕的连控递减结算结果。
   * 目标处于 invulnerable 时同时免疫伤害与眩晕：此处返回免疫占位结果（immune=true，
   * nextState 原样返回传入 drState），且跳过 resolveHardCc、不计入连控 DR 链。
   */
  cc: CcResolution;
}

/** 击退结算结果。 */
export interface KnockbackResult {
  /** 质量修正后的理论击退距离：baseKb / max(0.1, mass)。 */
  actualKb: number;
  from: Vec2;
  to: Vec2;
  wallSlam: boolean;
  wallSlamResult: WallSlamResult | null;
  /** 实际执行的子步数（每步 <= knockbackMaxStepPx，遇碰撞提前终止）。 */
  steps: number;
}

/** 单次击退输入。 */
export interface KnockbackInput {
  /** 被击退单位（原地更新 x/y）。 */
  entity: SpatialEntity;
  /** 被击退单位的伤害切片（撞墙伤害结算时原地更新 hp/shield/trauma）。 */
  target: CombatantSlice;
  /** 击退方向（非零向量，内部归一化；零向量则无位移）。 */
  direction: Vec2;
  /** 击退方给出的基础击退距离（px，受目标 mass 修正）。 */
  baseKb: number;
  arena: ArenaConfig;
  /** 战斗已进行秒数（可选，默认 0）：超过 25s 时死斗增伤同样作用于撞墙伤害。 */
  elapsedSec?: number;
  /** 当前战斗时间（ms），用于连控 DR 8s 滑动窗口。 */
  nowMs: number;
  drState: DrState;
  statusResist: number;
}

/** 常规移动/软挤开后的边界与石柱钳位结果。 */
export interface ArenaClampResult {
  x: number;
  y: number;
  hitBoundary: boolean;
  hitPillar: boolean;
  pillarIndex: number | null;
}

/** 两单位圆碰撞软挤开结果。 */
export interface SeparationResult {
  separated: boolean;
  /** 实际处理的重叠深度（px）；未发生挤开时为 0。 */
  overlap: number;
  /** 从 a 指向 b 的单位法线（坐标完全重合时为按 id 字典序的默认方向）。 */
  normal: Vec2;
  /** a 承担的理论推开量：overlap * mB / (mA + mB)。 */
  pushA: number;
  /** b 承担的理论推开量：overlap * mA / (mA + mB)。 */
  pushB: number;
}

/** 伪 Z 轴单步结算结果。 */
export interface VerticalStepResult {
  z: number;
  vz: number;
  /** 本步是否恰好落地（仅从 z > 0 下降穿过 0 的那一步为 true）。 */
  justLanded: boolean;
  /** 本步结束后是否处于高空（z >= AIRBORNE_PASS_Z）。 */
  airborne: boolean;
}
