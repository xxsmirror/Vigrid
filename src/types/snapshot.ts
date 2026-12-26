import type { BattleResult } from './events';

/** 快照动作状态（与内核 ActionState 对应的小写视图状态）。 */
export type SnapshotActionState =
  | 'idle'
  | 'move'
  | 'windup'
  | 'active'
  | 'recover'
  | 'stunned'
  | 'dead';

/**
 * 单个单位在某个逻辑帧末（50ms / 20Hz）的只读渲染快照。
 * 全部字段为可 JSON 序列化的纯数据，不持有内核可变实体引用。
 */
export interface UnitSnapshot {
  readonly id: string;
  readonly teamId: string;
  readonly archetypeId: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  /** 朝向（弧度，-π ~ π）。 */
  readonly facing: number;
  /** 伪 Z 轴高度（默认 0，用于击飞/跳跃落地）。 */
  readonly z: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  /** 创伤值（血量上限压制量）。 */
  readonly trauma: number;
  readonly energy: number;
  readonly maxEnergy: number;
  readonly actionState: SnapshotActionState;
  /** 当前施法技能 id（仅 windup/active/recover 阶段非空）。 */
  readonly actionId: string | null;
  /** 动作进度 0~1：前摇 0→1、判定帧 1、后摇 1→0。 */
  readonly actionProgress: number;
  /** 本帧是否发生瞬移（位移技能），渲染层跳过 lerp 直接跳变。 */
  readonly teleported: boolean;
  readonly statusIds: readonly string[];
}

/** 单个弹道在某个逻辑帧末的渲染快照。 */
export interface ProjectileSnapshot {
  readonly id: string;
  readonly ownerId: string;
  /** 技能 id（用于渲染层区分弹道种类与配色）。 */
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
}

/** 单个逻辑帧末的整场战场快照（只读 POJO）。 */
export interface BattleFrameSnapshot {
  readonly tick: number;
  readonly timeMs: number;
  readonly units: readonly UnitSnapshot[];
  readonly projectiles: readonly ProjectileSnapshot[];
}

/**
 * 无头主循环对局结果 + 可选渲染快照流。
 * 结构上兼容 BattleResult：recordSnapshots=false 时 frames 为空数组。
 */
export interface BattleReplayResult extends BattleResult {
  readonly frames: readonly BattleFrameSnapshot[];
}
