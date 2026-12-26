import type { BattleUnitSetup } from './entities';
import type { HeroBuild } from './skills';

/** 轴 1 风险偏好：低血越敢贴脸换血 / 低血拉扯保命 / 均衡。 */
export type RiskAppetite = 'BERSERKER' | 'CAUTIOUS' | 'STEADY';

/** 轴 2 团队视角：保护/奶队友或打贴脸刺客 / 独狼收割残血 / 锁高血高威胁核心。 */
export type TeamFocus = 'PROTECTOR' | 'FINISHER' | 'GIANT_SLAYER';

/** 轴 3 出手习惯：CD 一好倾泻连招 / 留打断与盾反制敌方前摇。 */
export type CastStyle = 'BURST_DUMP' | 'REACTIVE';

/** 怪癖（轻量级修正器），每名英雄随机附带 0～1 个。 */
export type QuirkId = 'WALL_BANGER' | 'BLOODLUST' | 'OVERCAUTIOUS' | 'SPELL_WEAVER';

/** 全部合法风险偏好（确定性抽签顺序）。 */
export const RISK_APPETITES: readonly RiskAppetite[] = [
  'BERSERKER',
  'CAUTIOUS',
  'STEADY',
];

/** 全部合法团队视角（确定性抽签顺序）。 */
export const TEAM_FOCUSES: readonly TeamFocus[] = [
  'PROTECTOR',
  'FINISHER',
  'GIANT_SLAYER',
];

/** 全部合法出手习惯（确定性抽签顺序）。 */
export const CAST_STYLES: readonly CastStyle[] = ['BURST_DUMP', 'REACTIVE'];

/** 全部合法怪癖（确定性抽签顺序）。 */
export const QUIRK_IDS: readonly QuirkId[] = [
  'WALL_BANGER',
  'BLOODLUST',
  'OVERCAUTIOUS',
  'SPELL_WEAVER',
];

/** 3 轴性格 + 0～1 个怪癖的完整性格档案。 */
export interface PersonalityProfile {
  readonly riskAppetite: RiskAppetite;
  readonly teamFocus: TeamFocus;
  readonly castStyle: CastStyle;
  readonly quirk: QuirkId | null;
}

/** 未显式配置性格时的中性默认档案（全轴均衡、无怪癖）。 */
export const DEFAULT_PERSONALITY: PersonalityProfile = {
  riskAppetite: 'STEADY',
  teamFocus: 'PROTECTOR',
  castStyle: 'BURST_DUMP',
  quirk: null,
};

/** 单位 id -> 性格档案查找表（支持普通对象或 ReadonlyMap）。 */
export type PersonalityProfileLookup =
  | Readonly<Record<string, PersonalityProfile | undefined>>
  | ReadonlyMap<string, PersonalityProfile>;

/** Utility AI 配置项。 */
export interface UtilityAiOptions {
  /** 未命中 profilesByUnitId 时使用的默认性格（缺省 DEFAULT_PERSONALITY）。 */
  defaultProfile?: PersonalityProfile;
}

/** 完整 Utility AI 配置（档案表 + 默认档案）。 */
export interface UtilityAiConfig extends UtilityAiOptions {
  profilesByUnitId: PersonalityProfileLookup;
}

/** generateHeroBuild 可选附带性格的选项。 */
export interface HeroBuildPersonalityOptions {
  /**
   * true：用注入 Prng 调用 generatePersonality 生成（额外消费 4 次 PRNG）；
   * 传入 PersonalityProfile：显式指定；
   * 缺省 / false：不附带性格且不消费 PRNG。
   */
  personality?: boolean | PersonalityProfile;
}

/** 允许携带可选性格档案的 BattleUnitSetup 扩展类型。 */
export type BattleUnitSetupWithPersonality = BattleUnitSetup & {
  readonly personality?: PersonalityProfile;
};

/** generateHeroBuild 的返回类型扩展：setup 可携带 optional personality。 */
export type HeroBuildWithPersonality = Omit<HeroBuild, 'setup'> & {
  readonly setup: BattleUnitSetupWithPersonality;
  readonly personality?: PersonalityProfile;
};
