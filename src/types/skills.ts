import type { FiveStats } from './combat';
import type { BattleUnitSetup, SkillDef } from './entities';

/** 5 大标准测试职业原型。 */
export type ArchetypeId =
  | 'WARRIOR'
  | 'ASSASSIN'
  | 'MAGE'
  | 'PRIEST'
  | 'NECROMANCER';

/** 技能槽位（抽取骨架：1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE）。 */
export type SkillSlot = 'BASIC' | 'MOBILITY' | 'CORE' | 'ULTIMATE';

/** 供 Utility AI 统一评分的技能意图标签。 */
export type SkillIntent =
  | 'BURST'
  | 'SUSTAIN'
  | 'CC'
  | 'GAP_CLOSE'
  | 'KITE'
  | 'SHIELD'
  | 'HEAL'
  | 'CLEANSE'
  | 'SUMMON'
  | 'EXECUTE';

/** 全部合法技能意图标签（静态校验与遍历用）。 */
export const SKILL_INTENTS: readonly SkillIntent[] = [
  'BURST',
  'SUSTAIN',
  'CC',
  'GAP_CLOSE',
  'KITE',
  'SHIELD',
  'HEAL',
  'CLEANSE',
  'SUMMON',
  'EXECUTE',
];

/** 职业原型基础配置（五维总和严格 = 100）。 */
export interface ArchetypeConfig {
  readonly id: ArchetypeId;
  readonly name: string;
  /** 战斗定位与风洞测试重点。 */
  readonly role: string;
  readonly five: FiveStats;
  readonly pDef: number;
  readonly mDef: number;
  /** 召唤人口上限（未配置时由引擎回退 BALANCE.summon.maxCount = 3）。 */
  readonly summonCap?: number;
}

/** 技能池中的完整技能定义：引擎可执行的 SkillDef + 构筑/意图元数据。 */
export interface PoolSkillDef extends SkillDef {
  readonly name: string;
  readonly archetype: ArchetypeId;
  readonly slot: SkillSlot;
  readonly intents: readonly SkillIntent[];
  readonly description?: string;
}

/** 英雄构筑生成器可选项。 */
export interface HeroBuildOptions {
  /** 生成的单位 id（默认 `${archetype}-hero`）。 */
  unitId?: string;
  /** 阵营 id（默认 `team-a`）。 */
  teamId?: string;
  /** 初始横坐标（默认 200）。 */
  x?: number;
  /** 初始纵坐标（默认 250）。 */
  y?: number;
  /** 开局能量（默认 100，满能量便于直接释放技能）。 */
  energy?: number;
  /** 是否开启轻微零和五维波动（默认 false；开启后总和仍为 100 且单项 >= 5）。 */
  variance?: boolean;
}

/** 英雄构筑产出：6 技能骨架 + 可直接喂给 runBattle 的 BattleUnitSetup。 */
export interface HeroBuild {
  readonly archetype: ArchetypeId;
  readonly five: FiveStats;
  readonly pDef: number;
  readonly mDef: number;
  readonly summonCap?: number;
  /** 抽中的 6 个技能（1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE）。 */
  readonly skills: readonly PoolSkillDef[];
  /** 可直接传入 runBattle({ units: [build.setup] }) 的初始配置。 */
  readonly setup: BattleUnitSetup;
}
