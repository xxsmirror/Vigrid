import type { PersonalityProfile } from './ai';
import type { BattleOutcome } from './events';
import type { ArchetypeId, SkillSlot } from './skills';

/** 风洞批量调度配置（字段均可缺省，由调度器解析默认值）。 */
export interface WindTunnelConfig {
  /** 总对局数（默认 1000，按 5x5 职业对阵均衡轮转）。 */
  matches?: number;
  /** 基础种子（默认 20260101，每场对局与双方构筑由其确定性派生）。 */
  baseSeed?: number;
  /** 是否启用石柱（默认 true，与 BALANCE.arena 一致）。 */
  pillarsEnabled?: boolean;
  /** 是否开启五维零和波动（默认 false）。 */
  statVariance?: boolean;
}

/** 已解析默认值与边界消毒后的风洞配置。 */
export interface ResolvedWindTunnelConfig {
  readonly matches: number;
  readonly baseSeed: number;
  readonly pillarsEnabled: boolean;
  readonly statVariance: boolean;
}

/** 单场对局胜者方（team-a / team-b / 无）。 */
export type MatchWinnerSide = 'A' | 'B' | 'NONE';

/** 单场对局中单侧英雄的摘要记录（仅保留统计所需字段，不含事件日志）。 */
export interface MatchParticipantRecord {
  archetype: ArchetypeId;
  unitId: string;
  teamId: string;
  /** 构筑抽中的 6 个技能 ID。 */
  skillIds: readonly string[];
  /** 确定性性格档案（3 轴 + 0～1 怪癖）。 */
  personality: PersonalityProfile;
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  shieldAbsorbed: number;
  kills: number;
  deaths: number;
}

/** 千场风洞单场摘要记录（BattleStats 提炼，强制 recordEvents=false）。 */
export interface MatchRecord {
  /** 第几场（0 起始）。 */
  index: number;
  /** 本场战斗种子（由 baseSeed 确定性派生）。 */
  seed: number;
  /** 本场配对在 5x5 轮转表中的序号（0..24）。 */
  pairingIndex: number;
  archetypeA: ArchetypeId;
  archetypeB: ArchetypeId;
  mirror: boolean;
  /** 站位道：0 = 上方 y=150，1 = 下方 y=250（按场次交替，左右对称）。 */
  lane: 0 | 1;
  winnerSide: MatchWinnerSide;
  outcome: BattleOutcome;
  elapsedTicks: number;
  elapsedMs: number;
  /** 是否触发 25s 死斗疲劳（elapsedMs > 25000）。 */
  suddenDeathTriggered: boolean;
  /** 是否触发 60s 硬超时（outcome === 'TIMEOUT'）。 */
  hardTimeout: boolean;
  sideA: MatchParticipantRecord;
  sideB: MatchParticipantRecord;
}

/** 职业总胜率健康状态。 */
export type HealthStatus = 'LOW' | 'HEALTHY' | 'HIGH' | 'NO_DATA';

/** 极端克制方向。 */
export type ExtremeKind = 'DOMINANT' | 'DOMINATED' | null;

/** 5x5 对阵矩阵单元（以行职业视角统计对列职业的全部遭遇战）。 */
export interface ArchetypeMatchupCell {
  archetype: ArchetypeId;
  opponent: ArchetypeId;
  /** 登场次数（非镜像 1 场 = 1 次登场；镜像 1 场 = 2 次登场）。 */
  appearances: number;
  wins: number;
  winRate: number;
  extreme: boolean;
  extremeKind: ExtremeKind;
}

/** 5x5 矩阵单行（职业汇总 + 对 5 职业的单元格）。 */
export interface ArchetypeRow {
  archetype: ArchetypeId;
  appearances: number;
  wins: number;
  losses: number;
  draws: number;
  netWins: number;
  winRate: number;
  deviationFromEven: number;
  healthStatus: HealthStatus;
  cells: ArchetypeMatchupCell[];
}

/** 报表 1：5x5 职业胜率矩阵。 */
export interface ArchetypeMatrixReport {
  archetypeOrder: readonly ArchetypeId[];
  rows: ArchetypeRow[];
  healthyRange: readonly [number, number];
  extremeHighThreshold: number;
  extremeLowThreshold: number;
  unhealthyArchetypes: ArchetypeId[];
  extremeMatchups: ArchetypeMatchupCell[];
}

/** 报表 2：对局时长分布。 */
export interface DurationReport {
  count: number;
  meanMs: number;
  meanSec: number;
  p50Ms: number;
  p50Sec: number;
  p90Ms: number;
  p90Sec: number;
  minMs: number;
  minSec: number;
  maxMs: number;
  maxSec: number;
  suddenDeathCount: number;
  suddenDeathRate: number;
  hardTimeoutCount: number;
  hardTimeoutRate: number;
  targetRangeSec: readonly [number, number];
  maxHardTimeoutRate: number;
  meanInTargetRange: boolean;
  timeoutUnderLimit: boolean;
  status: 'PASS' | 'FAIL' | 'NO_DATA';
}

/** 目标区间判定状态。 */
export type TargetStatus = 'PASS' | 'FAIL' | 'NO_DATA';

/** 报表 3：盲盒爆冷率。 */
export interface UpsetReport {
  nonMirrorMatches: number;
  /** 对阵双方先验胜率恰好 50%、不计入爆冷统计的对局数。 */
  evenMatchups: number;
  /** 存在先验劣势方（对阵综合胜率 < 50%）的非镜像对局数。 */
  eligibleMatches: number;
  upsets: number;
  upsetRate: number;
  clearFavoriteDiffThreshold: number;
  clearFavoriteMatches: number;
  clearFavoriteUpsets: number;
  clearFavoriteUpsetRate: number;
  targetRange: readonly [number, number];
  overallStatus: TargetStatus;
  clearFavoriteStatus: TargetStatus;
}

/** 雷达标记：超模 / 废品 / 正常 / 样本不足。 */
export type RadarFlag = 'OP' | 'UP' | 'NORMAL' | 'INSUFFICIENT_SAMPLE';

/** 报表 4a：技能雷达行。 */
export interface SkillRadarRow {
  skillId: string;
  name: string;
  archetype: ArchetypeId | null;
  slot: SkillSlot | null;
  appearances: number;
  wins: number;
  winRate: number;
  deviationFromEven: number;
  avgDamageDealt: number;
  avgHealingDone: number;
  avgShieldAbsorbed: number;
  flag: RadarFlag;
}

export interface SkillRadarReport {
  minSample: number;
  deviationThreshold: number;
  rows: SkillRadarRow[];
  flagged: SkillRadarRow[];
}

/** 性格与怪癖统计轴。 */
export type PersonalityAxis = 'riskAppetite' | 'teamFocus' | 'castStyle' | 'quirk';

/** 报表 4b：性格/怪癖雷达行。 */
export interface PersonalityAxisRow {
  axis: PersonalityAxis;
  value: string;
  appearances: number;
  wins: number;
  winRate: number;
  deviationFromEven: number;
  avgDamageDealt: number;
  avgHealingDone: number;
  avgShieldAbsorbed: number;
  flag: RadarFlag;
}

export interface PersonalityRadarReport {
  minSample: number;
  deviationThreshold: number;
  rows: PersonalityAxisRow[];
  flagged: PersonalityAxisRow[];
}

/** 风洞报告元信息。 */
export interface WindTunnelReportMeta {
  matches: number;
  baseSeed: number;
  pillarsEnabled: boolean;
  statVariance: boolean;
  mirrorMatches: number;
  nonMirrorMatches: number;
  totalParticipantAppearances: number;
}

/** 风洞 4 份体检报表结构化总输出。 */
export interface WindTunnelReport {
  meta: WindTunnelReportMeta;
  archetypeMatrix: ArchetypeMatrixReport;
  duration: DurationReport;
  upset: UpsetReport;
  skillRadar: SkillRadarReport;
  personalityRadar: PersonalityRadarReport;
}

/** runWindTunnel 返回：解析后的配置 + 全部单场摘要记录。 */
export interface WindTunnelRunResult {
  config: ResolvedWindTunnelConfig;
  records: MatchRecord[];
}
