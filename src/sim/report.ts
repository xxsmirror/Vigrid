import { ARCHETYPE_IDS, ARCHETYPES } from '../config/archetypes';
import { BALANCE } from '../config/balance';
import { SKILL_POOL } from '../config/skills';
import {
  CAST_STYLES,
  QUIRK_IDS,
  RISK_APPETITES,
  TEAM_FOCUSES,
} from '../types/ai';
import type { ArchetypeId, PoolSkillDef } from '../types/skills';
import type {
  ArchetypeMatchupCell,
  ArchetypeMatrixReport,
  ArchetypeRow,
  DurationReport,
  HealthStatus,
  MatchParticipantRecord,
  MatchRecord,
  PersonalityAxis,
  PersonalityAxisRow,
  PersonalityRadarReport,
  RadarFlag,
  SkillRadarReport,
  SkillRadarRow,
  TargetStatus,
  UpsetReport,
  WindTunnelConfig,
  WindTunnelReport,
  WindTunnelReportMeta,
} from '../types/sim';
import { resolveWindTunnelConfig } from './runner';

/** 体检报表阈值与目标（docs/spec.md 第 6 节）。 */
export const REPORT_TARGETS = {
  /** 单职业总胜率健康区间 [44%, 56%]（含端点）。 */
  healthyWinRateMin: 0.44,
  healthyWinRateMax: 0.56,
  /** 极端克制阈值：>70% 或 <30%（严格比较）。 */
  extremeWinRateHigh: 0.7,
  extremeWinRateLow: 0.3,
  /** 核心对局时长均值目标 [18s, 35s]（含端点）。 */
  durationMinSec: 18,
  durationMaxSec: 35,
  /** 硬超时率目标 < 1%（严格小于）。 */
  hardTimeoutRateMax: 0.01,
  /** 盲盒爆冷率目标 [15%, 25%]（含端点）。 */
  upsetRateMin: 0.15,
  upsetRateMax: 0.25,
  /** 强弱分明对局判定：对阵胜率差 >= 10%。 */
  clearFavoriteDiffMin: 0.1,
  /** 雷达标红：样本数 >= 20 且偏离 50% 超过 ±12%（严格超过）。 */
  radarMinSample: 20,
  radarDeviationThreshold: 0.12,
} as const;

/** 浮点比较容差（整数比值端点保护）。 */
const EPSILON = 1e-9;

const SKILL_POOL_BY_ID = new Map<string, PoolSkillDef>(
  SKILL_POOL.map((skill) => [skill.id, skill]),
);

const PERSONALITY_AXIS_ORDER: readonly {
  axis: PersonalityAxis;
  values: readonly string[];
}[] = [
  { axis: 'riskAppetite', values: RISK_APPETITES },
  { axis: 'teamFocus', values: TEAM_FOCUSES },
  { axis: 'castStyle', values: CAST_STYLES },
  { axis: 'quirk', values: [...QUIRK_IDS, 'NONE'] },
];

/* ------------------------------------------------------------------ */
/* 基础数值工具                                                         */
/* ------------------------------------------------------------------ */

function safeRate(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  const rate = numerator / denominator;
  return Number.isFinite(rate) ? rate : 0;
}

function safeAverage(total: number, count: number): number {
  if (!Number.isFinite(total) || count <= 0) return 0;
  const avg = total / count;
  return Number.isFinite(avg) ? avg : 0;
}

function compareId(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

interface Accumulator {
  appearances: number;
  wins: number;
  damage: number;
  healing: number;
  shield: number;
}

function createAccumulator(): Accumulator {
  return { appearances: 0, wins: 0, damage: 0, healing: 0, shield: 0 };
}

function accumulate(acc: Accumulator, participant: MatchParticipantRecord, won: boolean): void {
  acc.appearances += 1;
  if (won) acc.wins += 1;
  acc.damage += participant.damageDealt;
  acc.healing += participant.healingDone;
  acc.shield += participant.shieldAbsorbed;
}

function classifyRadarFlag(appearances: number, winRate: number): RadarFlag {
  if (appearances < REPORT_TARGETS.radarMinSample) return 'INSUFFICIENT_SAMPLE';
  const deviation = winRate - 0.5;
  if (deviation > REPORT_TARGETS.radarDeviationThreshold + EPSILON) return 'OP';
  if (deviation < -REPORT_TARGETS.radarDeviationThreshold - EPSILON) return 'UP';
  return 'NORMAL';
}

function judgeTargetRange(rate: number, min: number, max: number, sampleCount: number): TargetStatus {
  if (sampleCount <= 0) return 'NO_DATA';
  if (rate >= min - EPSILON && rate <= max + EPSILON) return 'PASS';
  return 'FAIL';
}

/* ------------------------------------------------------------------ */
/* 元信息                                                               */
/* ------------------------------------------------------------------ */

function buildMeta(
  records: readonly MatchRecord[],
  config: WindTunnelConfig,
): WindTunnelReportMeta {
  const resolved = resolveWindTunnelConfig(config);
  let mirrorMatches = 0;
  for (const record of records) {
    if (record.mirror) mirrorMatches += 1;
  }
  return {
    matches: records.length,
    baseSeed: resolved.baseSeed,
    pillarsEnabled: resolved.pillarsEnabled,
    statVariance: resolved.statVariance,
    mirrorMatches,
    nonMirrorMatches: records.length - mirrorMatches,
    totalParticipantAppearances: records.length * 2,
  };
}

/* ------------------------------------------------------------------ */
/* 报表 1：5x5 职业胜率矩阵                                             */
/* ------------------------------------------------------------------ */

function buildArchetypeMatrix(
  records: readonly MatchRecord[],
): ArchetypeMatrixReport {
  const order = [...ARCHETYPE_IDS];
  const totals = new Map<
    ArchetypeId,
    { appearances: number; wins: number; losses: number; draws: number }
  >();
  for (const archetype of order) {
    totals.set(archetype, { appearances: 0, wins: 0, losses: 0, draws: 0 });
  }

  const cellAcc = new Map<string, { appearances: number; wins: number }>();
  const cellKey = (archetype: ArchetypeId, opponent: ArchetypeId): string =>
    `${archetype}|${opponent}`;
  const readCell = (
    archetype: ArchetypeId,
    opponent: ArchetypeId,
  ): { appearances: number; wins: number } => {
    const key = cellKey(archetype, opponent);
    let acc = cellAcc.get(key);
    if (!acc) {
      acc = { appearances: 0, wins: 0 };
      cellAcc.set(key, acc);
    }
    return acc;
  };

  for (const record of records) {
    const sides: Array<{ side: 'A' | 'B'; participant: MatchParticipantRecord }> = [
      { side: 'A', participant: record.sideA },
      { side: 'B', participant: record.sideB },
    ];
    for (const entry of sides) {
      const archetype = entry.participant.archetype;
      const opponent =
        entry.side === 'A' ? record.sideB.archetype : record.sideA.archetype;
      const total = totals.get(archetype);
      if (total) {
        total.appearances += 1;
        if (record.winnerSide === 'NONE') {
          total.draws += 1;
        } else if (record.winnerSide === entry.side) {
          total.wins += 1;
        } else {
          total.losses += 1;
        }
      }
      const cell = readCell(archetype, opponent);
      cell.appearances += 1;
      if (record.winnerSide === entry.side) cell.wins += 1;
    }
  }

  const unhealthyArchetypes: ArchetypeId[] = [];
  const extremeMatchups: ArchetypeMatchupCell[] = [];

  const rows: ArchetypeRow[] = order.map((archetype) => {
    const total = totals.get(archetype) ?? {
      appearances: 0,
      wins: 0,
      losses: 0,
      draws: 0,
    };
    const winRate = safeRate(total.wins, total.appearances);
    const deviationFromEven = total.appearances > 0 ? winRate - 0.5 : 0;

    let healthStatus: HealthStatus = 'NO_DATA';
    if (total.appearances > 0) {
      if (winRate < REPORT_TARGETS.healthyWinRateMin - EPSILON) {
        healthStatus = 'LOW';
      } else if (winRate > REPORT_TARGETS.healthyWinRateMax + EPSILON) {
        healthStatus = 'HIGH';
      } else {
        healthStatus = 'HEALTHY';
      }
      if (healthStatus !== 'HEALTHY') unhealthyArchetypes.push(archetype);
    }

    const cells: ArchetypeMatchupCell[] = order.map((opponent) => {
      const acc = readCell(archetype, opponent);
      const cellWinRate = safeRate(acc.wins, acc.appearances);
      let extremeKind: ArchetypeMatchupCell['extremeKind'] = null;
      if (acc.appearances > 0) {
        if (cellWinRate > REPORT_TARGETS.extremeWinRateHigh + EPSILON) {
          extremeKind = 'DOMINANT';
        } else if (cellWinRate < REPORT_TARGETS.extremeWinRateLow - EPSILON) {
          extremeKind = 'DOMINATED';
        }
      }
      const cell: ArchetypeMatchupCell = {
        archetype,
        opponent,
        appearances: acc.appearances,
        wins: acc.wins,
        winRate: cellWinRate,
        extreme: extremeKind !== null,
        extremeKind,
      };
      if (cell.extreme) extremeMatchups.push(cell);
      return cell;
    });

    return {
      archetype,
      appearances: total.appearances,
      wins: total.wins,
      losses: total.losses,
      draws: total.draws,
      netWins: total.wins - total.losses,
      winRate,
      deviationFromEven,
      healthStatus,
      cells,
    };
  });

  return {
    archetypeOrder: order,
    rows,
    healthyRange: [
      REPORT_TARGETS.healthyWinRateMin,
      REPORT_TARGETS.healthyWinRateMax,
    ],
    extremeHighThreshold: REPORT_TARGETS.extremeWinRateHigh,
    extremeLowThreshold: REPORT_TARGETS.extremeWinRateLow,
    unhealthyArchetypes,
    extremeMatchups,
  };
}

/* ------------------------------------------------------------------ */
/* 报表 2：对局时长分布                                                 */
/* ------------------------------------------------------------------ */

/** 最近秩百分位（确定性、无插值）。 */
function percentileNearestRank(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const rank = Math.ceil(p * n) - 1;
  const index = Math.min(n - 1, Math.max(0, rank));
  const value = sorted[index];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function buildDuration(records: readonly MatchRecord[]): DurationReport {
  const count = records.length;
  const sorted = records.map((record) => record.elapsedMs).sort((a, b) => a - b);

  let totalMs = 0;
  let suddenDeathCount = 0;
  let hardTimeoutCount = 0;
  for (const record of records) {
    totalMs += Number.isFinite(record.elapsedMs) ? record.elapsedMs : 0;
    if (record.suddenDeathTriggered) suddenDeathCount += 1;
    if (record.hardTimeout) hardTimeoutCount += 1;
  }

  const meanMs = safeAverage(totalMs, count);
  const p50Ms = percentileNearestRank(sorted, 0.5);
  const p90Ms = percentileNearestRank(sorted, 0.9);
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[sorted.length - 1] ?? 0;
  const suddenDeathRate = safeRate(suddenDeathCount, count);
  const hardTimeoutRate = safeRate(hardTimeoutCount, count);

  const meanSec = meanMs / 1000;
  const meanInTargetRange =
    count > 0 &&
    meanSec >= REPORT_TARGETS.durationMinSec - EPSILON &&
    meanSec <= REPORT_TARGETS.durationMaxSec + EPSILON;
  const timeoutUnderLimit =
    count > 0 && hardTimeoutRate < REPORT_TARGETS.hardTimeoutRateMax;

  let status: DurationReport['status'] = 'NO_DATA';
  if (count > 0) {
    status = meanInTargetRange && timeoutUnderLimit ? 'PASS' : 'FAIL';
  }

  return {
    count,
    meanMs,
    meanSec,
    p50Ms,
    p50Sec: p50Ms / 1000,
    p90Ms,
    p90Sec: p90Ms / 1000,
    minMs,
    minSec: minMs / 1000,
    maxMs,
    maxSec: maxMs / 1000,
    suddenDeathCount,
    suddenDeathRate,
    hardTimeoutCount,
    hardTimeoutRate,
    targetRangeSec: [REPORT_TARGETS.durationMinSec, REPORT_TARGETS.durationMaxSec],
    maxHardTimeoutRate: REPORT_TARGETS.hardTimeoutRateMax,
    meanInTargetRange,
    timeoutUnderLimit,
    status,
  };
}

/* ------------------------------------------------------------------ */
/* 报表 3：盲盒爆冷率                                                   */
/* ------------------------------------------------------------------ */

function buildUpset(
  records: readonly MatchRecord[],
  matrix: ArchetypeMatrixReport,
): UpsetReport {
  const rateLookup = new Map<string, number>();
  for (const row of matrix.rows) {
    for (const cell of row.cells) {
      rateLookup.set(`${row.archetype}|${cell.opponent}`, cell.winRate);
    }
  }

  let nonMirrorMatches = 0;
  let evenMatchups = 0;
  let eligibleMatches = 0;
  let upsets = 0;
  let clearFavoriteMatches = 0;
  let clearFavoriteUpsets = 0;

  for (const record of records) {
    if (record.mirror || record.archetypeA === record.archetypeB) continue;
    nonMirrorMatches += 1;

    const wrA = rateLookup.get(`${record.archetypeA}|${record.archetypeB}`) ?? 0;
    const wrB = rateLookup.get(`${record.archetypeB}|${record.archetypeA}`) ?? 0;

    let underdogSide: 'A' | 'B' | null = null;
    if (wrA < wrB - EPSILON) underdogSide = 'A';
    else if (wrB < wrA - EPSILON) underdogSide = 'B';
    else underdogSide = null;

    if (underdogSide === null) {
      evenMatchups += 1;
      continue;
    }

    eligibleMatches += 1;
    const underdogWon = record.winnerSide === underdogSide;
    if (underdogWon) upsets += 1;

    const rateDiff = Math.abs(wrA - wrB);
    if (rateDiff >= REPORT_TARGETS.clearFavoriteDiffMin - EPSILON) {
      clearFavoriteMatches += 1;
      if (underdogWon) clearFavoriteUpsets += 1;
    }
  }

  const upsetRate = safeRate(upsets, eligibleMatches);
  const clearFavoriteUpsetRate = safeRate(clearFavoriteUpsets, clearFavoriteMatches);

  return {
    nonMirrorMatches,
    evenMatchups,
    eligibleMatches,
    upsets,
    upsetRate,
    clearFavoriteDiffThreshold: REPORT_TARGETS.clearFavoriteDiffMin,
    clearFavoriteMatches,
    clearFavoriteUpsets,
    clearFavoriteUpsetRate,
    targetRange: [REPORT_TARGETS.upsetRateMin, REPORT_TARGETS.upsetRateMax],
    overallStatus: judgeTargetRange(
      upsetRate,
      REPORT_TARGETS.upsetRateMin,
      REPORT_TARGETS.upsetRateMax,
      eligibleMatches,
    ),
    clearFavoriteStatus: judgeTargetRange(
      clearFavoriteUpsetRate,
      REPORT_TARGETS.upsetRateMin,
      REPORT_TARGETS.upsetRateMax,
      clearFavoriteMatches,
    ),
  };
}

/* ------------------------------------------------------------------ */
/* 报表 4：超模/废品技能与性格雷达                                       */
/* ------------------------------------------------------------------ */

function buildSkillRadar(records: readonly MatchRecord[]): SkillRadarReport {
  const accMap = new Map<string, Accumulator>();

  for (const record of records) {
    const sides: Array<{ side: 'A' | 'B'; participant: MatchParticipantRecord }> = [
      { side: 'A', participant: record.sideA },
      { side: 'B', participant: record.sideB },
    ];
    for (const entry of sides) {
      const won = record.winnerSide === entry.side;
      for (const skillId of entry.participant.skillIds) {
        let acc = accMap.get(skillId);
        if (!acc) {
          acc = createAccumulator();
          accMap.set(skillId, acc);
        }
        accumulate(acc, entry.participant, won);
      }
    }
  }

  const skillIds = new Set<string>(SKILL_POOL.map((skill) => skill.id));
  for (const skillId of accMap.keys()) skillIds.add(skillId);

  const rows: SkillRadarRow[] = [...skillIds].sort(compareId).map((skillId) => {
    const meta = SKILL_POOL_BY_ID.get(skillId);
    const acc = accMap.get(skillId) ?? createAccumulator();
    const winRate = safeRate(acc.wins, acc.appearances);
    const deviationFromEven = acc.appearances > 0 ? winRate - 0.5 : 0;
    return {
      skillId,
      name: meta?.name ?? skillId,
      archetype: meta?.archetype ?? null,
      slot: meta?.slot ?? null,
      appearances: acc.appearances,
      wins: acc.wins,
      winRate,
      deviationFromEven,
      avgDamageDealt: safeAverage(acc.damage, acc.appearances),
      avgHealingDone: safeAverage(acc.healing, acc.appearances),
      avgShieldAbsorbed: safeAverage(acc.shield, acc.appearances),
      flag: classifyRadarFlag(acc.appearances, winRate),
    };
  });

  return {
    minSample: REPORT_TARGETS.radarMinSample,
    deviationThreshold: REPORT_TARGETS.radarDeviationThreshold,
    rows,
    flagged: rows.filter((row) => row.flag === 'OP' || row.flag === 'UP'),
  };
}

function buildPersonalityRadar(records: readonly MatchRecord[]): PersonalityRadarReport {
  const accMap = new Map<string, Accumulator>();
  const accKey = (axis: PersonalityAxis, value: string): string => `${axis}|${value}`;

  for (const record of records) {
    const sides: Array<{ side: 'A' | 'B'; participant: MatchParticipantRecord }> = [
      { side: 'A', participant: record.sideA },
      { side: 'B', participant: record.sideB },
    ];
    for (const entry of sides) {
      const won = record.winnerSide === entry.side;
      const profile = entry.participant.personality;
      const entries: Array<[PersonalityAxis, string]> = [
        ['riskAppetite', profile.riskAppetite],
        ['teamFocus', profile.teamFocus],
        ['castStyle', profile.castStyle],
        ['quirk', profile.quirk ?? 'NONE'],
      ];
      for (const [axis, value] of entries) {
        const key = accKey(axis, value);
        let acc = accMap.get(key);
        if (!acc) {
          acc = createAccumulator();
          accMap.set(key, acc);
        }
        accumulate(acc, entry.participant, won);
      }
    }
  }

  const rows: PersonalityAxisRow[] = [];
  for (const group of PERSONALITY_AXIS_ORDER) {
    for (const value of group.values) {
      const acc = accMap.get(accKey(group.axis, value)) ?? createAccumulator();
      const winRate = safeRate(acc.wins, acc.appearances);
      const deviationFromEven = acc.appearances > 0 ? winRate - 0.5 : 0;
      rows.push({
        axis: group.axis,
        value,
        appearances: acc.appearances,
        wins: acc.wins,
        winRate,
        deviationFromEven,
        avgDamageDealt: safeAverage(acc.damage, acc.appearances),
        avgHealingDone: safeAverage(acc.healing, acc.appearances),
        avgShieldAbsorbed: safeAverage(acc.shield, acc.appearances),
        flag: classifyRadarFlag(acc.appearances, winRate),
      });
    }
  }

  return {
    minSample: REPORT_TARGETS.radarMinSample,
    deviationThreshold: REPORT_TARGETS.radarDeviationThreshold,
    rows,
    flagged: rows.filter((row) => row.flag === 'OP' || row.flag === 'UP'),
  };
}

/* ------------------------------------------------------------------ */
/* 聚合入口                                                             */
/* ------------------------------------------------------------------ */

/**
 * 纯函数聚合器：将单场摘要记录聚合为 4 份体检报表。
 * 所有除法均有零分母保护，输出不含 NaN / Infinity。
 */
export function buildWindTunnelReport(
  records: readonly MatchRecord[],
  config: WindTunnelConfig = {},
): WindTunnelReport {
  const meta = buildMeta(records, config);
  const archetypeMatrix = buildArchetypeMatrix(records);
  const duration = buildDuration(records);
  const upset = buildUpset(records, archetypeMatrix);
  const skillRadar = buildSkillRadar(records);
  const personalityRadar = buildPersonalityRadar(records);

  return {
    meta,
    archetypeMatrix,
    duration,
    upset,
    skillRadar,
    personalityRadar,
  };
}

/* ------------------------------------------------------------------ */
/* Markdown 渲染                                                        */
/* ------------------------------------------------------------------ */

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function signedPct(rate: number): string {
  const value = rate * 100;
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}%`;
}

function sec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function num(value: number): string {
  return value.toFixed(1);
}

function healthText(status: HealthStatus): string {
  switch (status) {
    case 'LOW':
      return `偏低 (<${pct(REPORT_TARGETS.healthyWinRateMin)})`;
    case 'HIGH':
      return `偏高 (>${pct(REPORT_TARGETS.healthyWinRateMax)})`;
    case 'HEALTHY':
      return '健康';
    case 'NO_DATA':
      return '无数据';
  }
}

function flagText(flag: RadarFlag): string {
  switch (flag) {
    case 'OP':
      return 'OP';
    case 'UP':
      return 'UP';
    case 'NORMAL':
      return '-';
    case 'INSUFFICIENT_SAMPLE':
      return '样本不足';
  }
}

function axisText(axis: PersonalityAxis): string {
  switch (axis) {
    case 'riskAppetite':
      return '风险偏好';
    case 'teamFocus':
      return '团队视角';
    case 'castStyle':
      return '出手习惯';
    case 'quirk':
      return '怪癖';
  }
}

/** 将结构化体检报告渲染为精简 Markdown（4 份报表全文）。 */
export function formatReportMarkdown(report: WindTunnelReport): string {
  const lines: string[] = [];
  const { meta, archetypeMatrix, duration, upset, skillRadar, personalityRadar } = report;

  lines.push(`# Arena Wind Tunnel 体检报告（${meta.matches} 场）`, '');
  lines.push(`- 基础种子：\`${meta.baseSeed}\``);
  lines.push(
    `- 总场次：${meta.matches}（镜像 ${meta.mirrorMatches} / 非镜像 ${meta.nonMirrorMatches}）`,
  );
  lines.push(
    `- 石柱：${meta.pillarsEnabled ? '启用' : '关闭'} ｜ 五维零和波动：${meta.statVariance ? '开启' : '关闭'}`,
  );
  lines.push(`- 参赛英雄登场次数：${meta.totalParticipantAppearances}`, '');

  // 1. 5x5 职业胜率矩阵
  lines.push('## 1. 5x5 职业胜率矩阵', '');
  lines.push('### 1.1 职业总览', '');
  lines.push('| 职业 | 定位 | 登场 | 胜 | 负 | 平 | 净胜场 | 总胜率 | 偏离 50% | 健康状态 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const row of archetypeMatrix.rows) {
    lines.push(
      `| ${row.archetype} | ${ARCHETYPES[row.archetype].name} | ${row.appearances} | ${row.wins} | ${row.losses} | ${row.draws} | ${row.netWins >= 0 ? '+' : ''}${row.netWins} | ${pct(row.winRate)} | ${signedPct(row.deviationFromEven)} | ${healthText(row.healthStatus)} |`,
    );
  }
  lines.push('');
  lines.push(
    `健康区间：${pct(archetypeMatrix.healthyRange[0])} ~ ${pct(archetypeMatrix.healthyRange[1])}（含端点）`,
  );
  if (archetypeMatrix.unhealthyArchetypes.length > 0) {
    const detail = archetypeMatrix.unhealthyArchetypes
      .map((id) => {
        const row = archetypeMatrix.rows.find((entry) => entry.archetype === id);
        return row ? `${id} ${pct(row.winRate)}` : id;
      })
      .join('、');
    lines.push(`- 超出健康区间职业：${detail}`);
  } else {
    lines.push('- 超出健康区间职业：无');
  }
  lines.push('');

  lines.push('### 1.2 5x5 对阵胜率表（行职业对列职业综合胜率）', '');
  lines.push(`| 行 \\ 列 | ${archetypeMatrix.archetypeOrder.join(' | ')} |`);
  lines.push(`|---|${archetypeMatrix.archetypeOrder.map(() => '---').join('|')}|`);
  for (const row of archetypeMatrix.rows) {
    const cells = row.cells.map(
      (cell) => `${pct(cell.winRate)}${cell.extreme ? ' [极端]' : ''}`,
    );
    lines.push(`| **${row.archetype}** | ${cells.join(' | ')} |`);
  }
  lines.push('');
  lines.push(
    '> 说明：对阵胜率包含双方先后手/左右站位的全部遭遇战；镜像对局一场计 2 次登场，故镜像格恒为 50%。',
  );
  lines.push('');
  if (archetypeMatrix.extremeMatchups.length > 0) {
    lines.push(
      `极端克制（>${pct(archetypeMatrix.extremeHighThreshold)} 或 <${pct(archetypeMatrix.extremeLowThreshold)}）：`,
    );
    for (const cell of archetypeMatrix.extremeMatchups) {
      const kindText = cell.extremeKind === 'DOMINANT' ? '绝对克制' : '被绝对克制';
      lines.push(`- ${cell.archetype} vs ${cell.opponent}：${pct(cell.winRate)}（${kindText}）`);
    }
  } else {
    lines.push(
      `极端克制（>${pct(archetypeMatrix.extremeHighThreshold)} 或 <${pct(archetypeMatrix.extremeLowThreshold)}）：无`,
    );
  }
  lines.push('');

  // 2. 对局时长分布
  lines.push('## 2. 对局时长分布', '');
  lines.push('| 指标 | 数值 |');
  lines.push('|---|---|');
  lines.push(`| 均值 | ${sec(duration.meanMs)} |`);
  lines.push(`| P50 | ${sec(duration.p50Ms)} |`);
  lines.push(`| P90 | ${sec(duration.p90Ms)} |`);
  lines.push(`| 最短 | ${sec(duration.minMs)} |`);
  lines.push(`| 最长 | ${sec(duration.maxMs)} |`);
  lines.push(
    `| 触发死斗（>${BALANCE.suddenDeath.startSec}s） | ${duration.suddenDeathCount} 场（${pct(duration.suddenDeathRate)}） |`,
  );
  lines.push(
    `| 硬超时（${BALANCE.time.maxBattleMs / 1000}s） | ${duration.hardTimeoutCount} 场（${pct(duration.hardTimeoutRate)}） |`,
  );
  lines.push('');
  lines.push(
    `- 均值目标区间 [${duration.targetRangeSec[0].toFixed(1)}s, ${duration.targetRangeSec[1].toFixed(1)}s]：${sec(duration.meanMs)} -> ${duration.meanInTargetRange ? '达标' : '未达标'}`,
  );
  lines.push(
    `- 硬超时率目标 <${pct(duration.maxHardTimeoutRate)}：${pct(duration.hardTimeoutRate)} -> ${duration.timeoutUnderLimit ? '达标' : '未达标'}`,
  );
  lines.push(`- 综合判定：**${duration.status}**`, '');

  // 3. 盲盒爆冷率
  lines.push('## 3. 盲盒爆冷率', '');
  lines.push('| 口径 | 翻盘 / 有效对局 | 爆冷率 | 目标区间 | 判定 |');
  lines.push('|---|---|---|---|---|');
  lines.push(
    `| 全量非镜像（先验劣势方翻盘） | ${upset.upsets} / ${upset.eligibleMatches} | ${pct(upset.upsetRate)} | ${pct(upset.targetRange[0])} ~ ${pct(upset.targetRange[1])} | ${upset.overallStatus} |`,
  );
  lines.push(
    `| 强弱分明（对阵胜率差 ≥ ${pct(upset.clearFavoriteDiffThreshold)}） | ${upset.clearFavoriteUpsets} / ${upset.clearFavoriteMatches} | ${pct(upset.clearFavoriteUpsetRate)} | ${pct(upset.targetRange[0])} ~ ${pct(upset.targetRange[1])} | ${upset.clearFavoriteStatus} |`,
  );
  lines.push('');
  lines.push(
    `> 口径：非镜像对局共 ${upset.nonMirrorMatches} 场，其中对阵双方先验胜率完全相同（无劣势方）的 ${upset.evenMatchups} 场不计入；先验劣势方指该对阵综合胜率较低（< 50%）的一方，其获胜即记为爆冷。对阵胜率差 = 强侧胜率 − 弱侧胜率。`,
  );
  lines.push('');

  // 4. 超模/废品技能与性格雷达
  lines.push('## 4. 超模/废品技能与性格雷达', '');
  lines.push(
    '> 口径：风洞强制 recordEvents=false；场均伤害/治疗/护盾为携带该技能（或该性格取值）的英雄在登场对局中的 BattleStats.perUnit 均值（不含召唤物）。',
  );
  lines.push(
    `> 标红规则：样本数 ≥ ${skillRadar.minSample} 且登场胜率偏离 50% 超过 ±${pct(skillRadar.deviationThreshold)}，判为 OP（超模）或 UP（废品）。`,
  );
  lines.push('');

  const opSkills = skillRadar.flagged.filter((row) => row.flag === 'OP');
  const upSkills = skillRadar.flagged.filter((row) => row.flag === 'UP');
  const opPersonality = personalityRadar.flagged.filter((row) => row.flag === 'OP');
  const upPersonality = personalityRadar.flagged.filter((row) => row.flag === 'UP');

  lines.push('### 4.1 异常标红汇总', '');
  lines.push(
    `- 超模技能（OP）：${opSkills.length > 0 ? opSkills.map((row) => `${row.skillId} ${pct(row.winRate)}`).join('、') : '无'}`,
  );
  lines.push(
    `- 废品技能（UP）：${upSkills.length > 0 ? upSkills.map((row) => `${row.skillId} ${pct(row.winRate)}`).join('、') : '无'}`,
  );
  lines.push(
    `- 超模性格/怪癖（OP）：${opPersonality.length > 0 ? opPersonality.map((row) => `${row.axis}=${row.value} ${pct(row.winRate)}`).join('、') : '无'}`,
  );
  lines.push(
    `- 废品性格/怪癖（UP）：${upPersonality.length > 0 ? upPersonality.map((row) => `${row.axis}=${row.value} ${pct(row.winRate)}`).join('、') : '无'}`,
  );
  lines.push('');

  lines.push(`### 4.2 技能雷达（${skillRadar.rows.length} 项）`, '');
  lines.push(
    '> 补充口径：「相对本职业偏差」= 该技能登场胜率 − 所属职业总胜率（见报表 1.1），用于区分「职业强弱」与「单技能强弱」。',
  );
  const archetypeWinRate = new Map<string, number>();
  for (const row of archetypeMatrix.rows) {
    archetypeWinRate.set(row.archetype, row.winRate);
  }
  lines.push(
    '| 技能 ID | 名称 | 职业 | 槽位 | 登场 | 胜 | 胜率 | 偏离 50% | 相对本职业偏差 | 场均伤害 | 场均治疗 | 场均护盾 | 标记 |',
  );
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const row of skillRadar.rows) {
    const relativeDeviation =
      row.archetype === null
        ? '-'
        : signedPct(row.winRate - (archetypeWinRate.get(row.archetype) ?? 0.5));
    lines.push(
      `| ${row.skillId} | ${row.name} | ${row.archetype ?? '-'} | ${row.slot ?? '-'} | ${row.appearances} | ${row.wins} | ${pct(row.winRate)} | ${signedPct(row.deviationFromEven)} | ${relativeDeviation} | ${num(row.avgDamageDealt)} | ${num(row.avgHealingDone)} | ${num(row.avgShieldAbsorbed)} | ${flagText(row.flag)} |`,
    );
  }
  lines.push('');

  lines.push('### 4.3 性格与怪癖雷达', '');
  lines.push('| 轴 | 取值 | 登场 | 胜 | 胜率 | 偏离 50% | 场均伤害 | 场均治疗 | 场均护盾 | 标记 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const row of personalityRadar.rows) {
    lines.push(
      `| ${axisText(row.axis)} | ${row.value} | ${row.appearances} | ${row.wins} | ${pct(row.winRate)} | ${signedPct(row.deviationFromEven)} | ${num(row.avgDamageDealt)} | ${num(row.avgHealingDone)} | ${num(row.avgShieldAbsorbed)} | ${flagText(row.flag)} |`,
    );
  }
  lines.push('');

  return lines.join('\n');
}
