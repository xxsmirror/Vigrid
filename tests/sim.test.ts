import { describe, expect, it } from 'vitest';
import { ARCHETYPE_IDS } from '../src/config/archetypes';
import { SKILL_POOL } from '../src/config/skills';
import {
  buildArchetypePairings,
  DEFAULT_WIND_TUNNEL_BASE_SEED,
  DEFAULT_WIND_TUNNEL_MATCHES,
  MAX_WIND_TUNNEL_MATCHES,
  mixSeed,
  resolveWindTunnelConfig,
  runWindTunnel,
} from '../src/sim/runner';
import {
  buildWindTunnelReport,
  formatReportMarkdown,
  REPORT_TARGETS,
} from '../src/sim/report';
import { DEFAULT_PERSONALITY } from '../src/types/ai';
import type { PersonalityProfile } from '../src/types/ai';
import type { BattleOutcome } from '../src/types/events';
import type { ArchetypeId } from '../src/types/skills';
import type {
  MatchParticipantRecord,
  MatchRecord,
  MatchWinnerSide,
  WindTunnelReport,
} from '../src/types/sim';

/* ------------------------------------------------------------------ */
/* 测试辅助                                                             */
/* ------------------------------------------------------------------ */

interface MakeRecordInput {
  index?: number;
  archetypeA?: ArchetypeId;
  archetypeB?: ArchetypeId;
  winnerSide?: MatchWinnerSide;
  outcome?: BattleOutcome;
  elapsedMs?: number;
  suddenDeathTriggered?: boolean;
  hardTimeout?: boolean;
  skillIdsA?: readonly string[];
  skillIdsB?: readonly string[];
  personalityA?: PersonalityProfile;
  personalityB?: PersonalityProfile;
  damageDealtA?: number;
  damageDealtB?: number;
}

function makeRecord(input: MakeRecordInput = {}): MatchRecord {
  const archetypeA = input.archetypeA ?? 'WARRIOR';
  const archetypeB = input.archetypeB ?? 'ASSASSIN';
  const elapsedMs = input.elapsedMs ?? 20000;
  const outcome = input.outcome ?? 'ELIMINATION';
  const suddenDeathTriggered = input.suddenDeathTriggered ?? elapsedMs > 25000;
  const hardTimeout = input.hardTimeout ?? outcome === 'TIMEOUT';

  const sideA: MatchParticipantRecord = {
    archetype: archetypeA,
    unitId: `${archetypeA.toLowerCase()}-a`,
    teamId: 'team-a',
    skillIds: input.skillIdsA ?? [],
    personality: input.personalityA ?? DEFAULT_PERSONALITY,
    damageDealt: input.damageDealtA ?? 100,
    damageTaken: 50,
    healingDone: 10,
    shieldAbsorbed: 5,
    kills: 1,
    deaths: 0,
  };
  const sideB: MatchParticipantRecord = {
    archetype: archetypeB,
    unitId: `${archetypeB.toLowerCase()}-b`,
    teamId: 'team-b',
    skillIds: input.skillIdsB ?? [],
    personality: input.personalityB ?? DEFAULT_PERSONALITY,
    damageDealt: input.damageDealtB ?? 100,
    damageTaken: 50,
    healingDone: 10,
    shieldAbsorbed: 5,
    kills: 0,
    deaths: 1,
  };

  return {
    index: input.index ?? 0,
    seed: 1,
    pairingIndex: 0,
    archetypeA,
    archetypeB,
    mirror: archetypeA === archetypeB,
    lane: 0,
    winnerSide: input.winnerSide ?? 'A',
    outcome,
    elapsedTicks: Math.round(elapsedMs / 50),
    elapsedMs,
    suddenDeathTriggered,
    hardTimeout,
    sideA,
    sideB,
  };
}

function collectNonFinite(value: unknown, path: string, out: string[]): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) out.push(`${path}=${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectNonFinite(item, `${path}[${index}]`, out));
    return;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      collectNonFinite(record[key], `${path}.${key}`, out);
    }
  }
}

function expectAllFinite(value: unknown): void {
  const bad: string[] = [];
  collectNonFinite(value, 'report', bad);
  expect(bad).toEqual([]);
}

function assertReportShape(report: WindTunnelReport): void {
  // 元信息
  expect(report.meta.matches).toBeGreaterThanOrEqual(0);
  expect(report.meta.mirrorMatches + report.meta.nonMirrorMatches).toBe(
    report.meta.matches,
  );
  expect(report.meta.totalParticipantAppearances).toBe(report.meta.matches * 2);

  // 报表 1：5x5 矩阵
  const matrix = report.archetypeMatrix;
  expect(matrix.archetypeOrder).toEqual([...ARCHETYPE_IDS]);
  expect(matrix.rows).toHaveLength(ARCHETYPE_IDS.length);
  for (const row of matrix.rows) {
    expect(row.cells).toHaveLength(ARCHETYPE_IDS.length);
    expect(row.cells.map((cell) => cell.opponent)).toEqual([...ARCHETYPE_IDS]);
    expect(row.wins + row.losses + row.draws).toBe(row.appearances);
    expect(row.netWins).toBe(row.wins - row.losses);
    expect(row.winRate).toBeGreaterThanOrEqual(0);
    expect(row.winRate).toBeLessThanOrEqual(1);
    for (const cell of row.cells) {
      expect(cell.wins).toBeLessThanOrEqual(cell.appearances);
      expect(cell.winRate).toBeGreaterThanOrEqual(0);
      expect(cell.winRate).toBeLessThanOrEqual(1);
      expect(cell.extreme).toBe(cell.extremeKind !== null);
      if (cell.extremeKind === 'DOMINANT') {
        expect(cell.winRate).toBeGreaterThan(REPORT_TARGETS.extremeWinRateHigh);
      }
      if (cell.extremeKind === 'DOMINATED') {
        expect(cell.winRate).toBeLessThan(REPORT_TARGETS.extremeWinRateLow);
      }
    }
  }
  expect(matrix.healthyRange).toEqual([
    REPORT_TARGETS.healthyWinRateMin,
    REPORT_TARGETS.healthyWinRateMax,
  ]);

  // 报表 2：时长
  const duration = report.duration;
  expect(duration.count).toBe(report.meta.matches);
  expect(duration.minMs).toBeLessThanOrEqual(duration.p50Ms);
  expect(duration.p50Ms).toBeLessThanOrEqual(duration.p90Ms);
  expect(duration.p90Ms).toBeLessThanOrEqual(duration.maxMs);
  expect(duration.suddenDeathRate).toBeGreaterThanOrEqual(0);
  expect(duration.suddenDeathRate).toBeLessThanOrEqual(1);
  expect(duration.hardTimeoutRate).toBeGreaterThanOrEqual(0);
  expect(duration.hardTimeoutRate).toBeLessThanOrEqual(1);

  // 报表 3：爆冷
  const upset = report.upset;
  expect(upset.nonMirrorMatches).toBe(report.meta.nonMirrorMatches);
  expect(upset.evenMatchups + upset.eligibleMatches).toBe(upset.nonMirrorMatches);
  expect(upset.upsets).toBeLessThanOrEqual(upset.eligibleMatches);
  expect(upset.clearFavoriteUpsets).toBeLessThanOrEqual(upset.clearFavoriteMatches);
  expect(upset.clearFavoriteMatches).toBeLessThanOrEqual(upset.eligibleMatches);
  expect(upset.targetRange).toEqual([
    REPORT_TARGETS.upsetRateMin,
    REPORT_TARGETS.upsetRateMax,
  ]);

  // 报表 4：技能与性格雷达
  expect(report.skillRadar.minSample).toBe(REPORT_TARGETS.radarMinSample);
  expect(report.skillRadar.deviationThreshold).toBe(
    REPORT_TARGETS.radarDeviationThreshold,
  );
  expect(report.skillRadar.rows.length).toBeGreaterThanOrEqual(SKILL_POOL.length);
  expect(
    report.skillRadar.flagged.every((row) => row.flag === 'OP' || row.flag === 'UP'),
  ).toBe(true);
  for (const row of report.skillRadar.rows) {
    expect(row.wins).toBeLessThanOrEqual(row.appearances);
    if (row.appearances < REPORT_TARGETS.radarMinSample) {
      expect(row.flag).toBe('INSUFFICIENT_SAMPLE');
    }
  }
  expect(report.personalityRadar.rows).toHaveLength(13);
  expect(
    report.personalityRadar.flagged.every(
      (row) => row.flag === 'OP' || row.flag === 'UP',
    ),
  ).toBe(true);
  for (const axis of ['riskAppetite', 'teamFocus', 'castStyle', 'quirk'] as const) {
    const total = report.personalityRadar.rows
      .filter((row) => row.axis === axis)
      .reduce((sum, row) => sum + row.appearances, 0);
    expect(total).toBe(report.meta.totalParticipantAppearances);
  }
}

/* ------------------------------------------------------------------ */
/* 配置解析与配对表                                                     */
/* ------------------------------------------------------------------ */

describe('wind tunnel config & pairing', () => {
  it('解析默认配置：1000 场 / 20260101 / 石柱开 / 无五维波动', () => {
    const resolved = resolveWindTunnelConfig();
    expect(resolved).toEqual({
      matches: DEFAULT_WIND_TUNNEL_MATCHES,
      baseSeed: DEFAULT_WIND_TUNNEL_BASE_SEED,
      pillarsEnabled: true,
      statVariance: false,
    });
    expect(DEFAULT_WIND_TUNNEL_MATCHES).toBe(1000);
    expect(DEFAULT_WIND_TUNNEL_BASE_SEED).toBe(20260101);
  });

  it('消毒非法配置：钳位场次、截断为 uint32 种子、非法值回退默认', () => {
    expect(resolveWindTunnelConfig({ matches: 0 }).matches).toBe(1);
    expect(resolveWindTunnelConfig({ matches: -5 }).matches).toBe(1);
    expect(resolveWindTunnelConfig({ matches: 3.9 }).matches).toBe(3);
    expect(resolveWindTunnelConfig({ matches: 999999 }).matches).toBe(
      MAX_WIND_TUNNEL_MATCHES,
    );
    expect(resolveWindTunnelConfig({ matches: Number.NaN }).matches).toBe(
      DEFAULT_WIND_TUNNEL_MATCHES,
    );
    expect(resolveWindTunnelConfig({ matches: Number.POSITIVE_INFINITY }).matches).toBe(
      DEFAULT_WIND_TUNNEL_MATCHES,
    );
    expect(resolveWindTunnelConfig({ baseSeed: -1 }).baseSeed).toBe(0xffffffff);
    expect(resolveWindTunnelConfig({ baseSeed: 123.9 }).baseSeed).toBe(123);
    expect(resolveWindTunnelConfig({ baseSeed: Number.NaN }).baseSeed).toBe(
      DEFAULT_WIND_TUNNEL_BASE_SEED,
    );
    expect(
      resolveWindTunnelConfig({ pillarsEnabled: false, statVariance: true }),
    ).toEqual({
      matches: DEFAULT_WIND_TUNNEL_MATCHES,
      baseSeed: DEFAULT_WIND_TUNNEL_BASE_SEED,
      pillarsEnabled: false,
      statVariance: true,
    });
  });

  it('mixSeed 确定且落在 uint32，salt 不同则种子不同', () => {
    const a = mixSeed(20260101, 1);
    const b = mixSeed(20260101, 1);
    const c = mixSeed(20260101, 2);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    for (const seed of [a, c, mixSeed(0, 0), mixSeed(0xffffffff, 999)]) {
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(0xffffffff);
    }
  });

  it('5x5 有序配对表共 25 组，含 5 组镜像', () => {
    const pairings = buildArchetypePairings();
    expect(pairings).toHaveLength(25);
    const keys = new Set(pairings.map(([a, b]) => `${a}|${b}`));
    expect(keys.size).toBe(25);
    for (const a of ARCHETYPE_IDS) {
      for (const b of ARCHETYPE_IDS) {
        expect(keys.has(`${a}|${b}`)).toBe(true);
      }
    }
    expect(pairings.filter(([a, b]) => a === b)).toHaveLength(5);
  });
});

/* ------------------------------------------------------------------ */
/* 调度器：确定性 + 配对均衡 + 记录完整性                               */
/* ------------------------------------------------------------------ */

describe('runWindTunnel', () => {
  it(
    '同 baseSeed 跑两次 50 场风洞产出完全一致的记录与 WindTunnelReport',
    () => {
      const config = { matches: 50, baseSeed: 777 };
      const first = runWindTunnel(config);
      const second = runWindTunnel(config);

      expect(first.config).toEqual({
        matches: 50,
        baseSeed: 777,
        pillarsEnabled: true,
        statVariance: false,
      });
      expect(first.records).toHaveLength(50);
      expect(second.records).toEqual(first.records);

      const firstReport = buildWindTunnelReport(first.records, first.config);
      const secondReport = buildWindTunnelReport(second.records, second.config);
      expect(secondReport).toEqual(firstReport);
      expect(formatReportMarkdown(secondReport)).toBe(
        formatReportMarkdown(firstReport),
      );

      const other = runWindTunnel({ matches: 50, baseSeed: 778 });
      expect(other.records[0]?.seed).not.toBe(first.records[0]?.seed);
    },
    20000,
  );

  it(
    '50 场风洞均衡覆盖 25 种对阵（每种 2 场），站道交替、双方构筑合法',
    () => {
      const { records } = runWindTunnel({ matches: 50, baseSeed: 20260101 });
      expect(records).toHaveLength(50);

      const pairingCounts = new Map<number, number>();
      let mirrorCount = 0;
      const skillIdsByArchetype = new Map<string, Set<string>>();
      for (const skill of SKILL_POOL) {
        let set = skillIdsByArchetype.get(skill.archetype);
        if (!set) {
          set = new Set<string>();
          skillIdsByArchetype.set(skill.archetype, set);
        }
        set.add(skill.id);
      }

      records.forEach((record, index) => {
        expect(record.index).toBe(index);
        expect(record.pairingIndex).toBe(index % 25);
        expect(record.lane).toBe(index % 2 === 0 ? 0 : 1);
        expect(record.mirror).toBe(record.archetypeA === record.archetypeB);
        if (record.mirror) mirrorCount += 1;
        pairingCounts.set(
          record.pairingIndex,
          (pairingCounts.get(record.pairingIndex) ?? 0) + 1,
        );

        expect(record.sideA.archetype).toBe(record.archetypeA);
        expect(record.sideB.archetype).toBe(record.archetypeB);
        expect(record.sideA.teamId).toBe('team-a');
        expect(record.sideB.teamId).toBe('team-b');
        expect(record.sideA.unitId).not.toBe(record.sideB.unitId);
        expect(record.elapsedMs).toBeGreaterThan(0);
        expect(record.suddenDeathTriggered).toBe(record.elapsedMs > 25000);
        expect(record.hardTimeout).toBe(record.outcome === 'TIMEOUT');

        for (const side of [record.sideA, record.sideB]) {
          expect(side.skillIds).toHaveLength(6);
          expect(new Set(side.skillIds).size).toBe(6);
          const pool = skillIdsByArchetype.get(side.archetype);
          expect(pool).toBeDefined();
          for (const skillId of side.skillIds) {
            expect(pool?.has(skillId)).toBe(true);
          }
          expect(side.personality).toBeDefined();
          expect(side.damageDealt).toBeGreaterThanOrEqual(0);
          expect(side.damageTaken).toBeGreaterThanOrEqual(0);
          expect(side.healingDone).toBeGreaterThanOrEqual(0);
          expect(side.shieldAbsorbed).toBeGreaterThanOrEqual(0);
        }
      });

      expect(pairingCounts.size).toBe(25);
      for (let pairingIndex = 0; pairingIndex < 25; pairingIndex++) {
        expect(pairingCounts.get(pairingIndex)).toBe(2);
      }
      expect(mirrorCount).toBe(10);
    },
    20000,
  );

  it(
    '50 场风洞 4 份报表字段完整、零 NaN/Infinity，Markdown 冒烟通过',
    () => {
      const run = runWindTunnel({ matches: 50, baseSeed: 20260101 });
      const report = buildWindTunnelReport(run.records, run.config);

      assertReportShape(report);
      expectAllFinite(report);

      // 50 场均衡轮转下每个职业总登场 20 次（10 场作为 A + 10 场作为 B）。
      const matrix = report.archetypeMatrix;
      const totalAppearances = matrix.rows.reduce(
        (sum, row) => sum + row.appearances,
        0,
      );
      expect(totalAppearances).toBe(100);
      for (const row of matrix.rows) {
        expect(row.appearances).toBe(20);
        const cellSum = row.cells.reduce((sum, cell) => sum + cell.appearances, 0);
        expect(cellSum).toBe(row.appearances);
        expect(row.healthStatus).not.toBe('NO_DATA');
      }
      // 镜像格胜率恒为 50%（无平局前提下）。
      const hasDraw = run.records.some((record) => record.winnerSide === 'NONE');
      if (!hasDraw) {
        for (let i = 0; i < ARCHETYPE_IDS.length; i++) {
          const archetype = ARCHETYPE_IDS[i];
          const row = matrix.rows[i];
          const mirrorCell = row?.cells.find((cell) => cell.opponent === archetype);
          expect(mirrorCell?.appearances).toBe(4);
          expect(mirrorCell?.winRate).toBeCloseTo(0.5, 10);
        }
      }

      const markdown = formatReportMarkdown(report);
      expect(markdown).toContain('## 1. 5x5 职业胜率矩阵');
      expect(markdown).toContain('## 2. 对局时长分布');
      expect(markdown).toContain('## 3. 盲盒爆冷率');
      expect(markdown).toContain('## 4. 超模/废品技能与性格雷达');
      expect(markdown).not.toContain('NaN');
      expect(markdown).not.toContain('Infinity');
      for (const archetype of ARCHETYPE_IDS) {
        expect(markdown).toContain(archetype);
      }
    },
    20000,
  );

  it('statVariance / pillarsEnabled 透传到报告元信息', () => {
    const run = runWindTunnel({
      matches: 25,
      baseSeed: 42,
      pillarsEnabled: false,
      statVariance: false,
    });
    const report = buildWindTunnelReport(run.records, run.config);
    expect(report.meta).toMatchObject({
      matches: 25,
      baseSeed: 42,
      pillarsEnabled: false,
      statVariance: false,
      mirrorMatches: 5,
      nonMirrorMatches: 20,
      totalParticipantAppearances: 50,
    });
    expectAllFinite(report);
  });
});

/* ------------------------------------------------------------------ */
/* 聚合器：空数据与合成记录阈值                                         */
/* ------------------------------------------------------------------ */

describe('buildWindTunnelReport', () => {
  it('空记录不产生 NaN，判定全部 NO_DATA，Markdown 仍可渲染', () => {
    const report = buildWindTunnelReport([]);
    expect(report.meta.matches).toBe(0);
    expect(report.duration.status).toBe('NO_DATA');
    expect(report.duration.meanMs).toBe(0);
    expect(report.upset.overallStatus).toBe('NO_DATA');
    expect(report.upset.clearFavoriteStatus).toBe('NO_DATA');
    for (const row of report.archetypeMatrix.rows) {
      expect(row.healthStatus).toBe('NO_DATA');
      expect(row.winRate).toBe(0);
    }
    for (const row of report.skillRadar.rows) {
      expect(row.flag).toBe('INSUFFICIENT_SAMPLE');
      expect(row.winRate).toBe(0);
      expect(row.deviationFromEven).toBe(0);
    }
    expect(report.skillRadar.flagged).toEqual([]);
    expect(report.personalityRadar.flagged).toEqual([]);
    expectAllFinite(report);

    const markdown = formatReportMarkdown(report);
    expect(markdown).toContain('## 1. 5x5 职业胜率矩阵');
    expect(markdown).not.toContain('NaN');
  });

  it('矩阵：极端克制 >70% / <30% 与健康区间 [44%, 56%] 判定', () => {
    const records: MatchRecord[] = [];
    for (let i = 0; i < 20; i++) {
      records.push(makeRecord({ index: i, archetypeA: 'WARRIOR', archetypeB: 'ASSASSIN' }));
    }
    const report = buildWindTunnelReport(records);
    const warrior = report.archetypeMatrix.rows.find((row) => row.archetype === 'WARRIOR');
    const assassin = report.archetypeMatrix.rows.find(
      (row) => row.archetype === 'ASSASSIN',
    );
    expect(warrior?.winRate).toBe(1);
    expect(warrior?.healthStatus).toBe('HIGH');
    expect(warrior?.netWins).toBe(20);
    expect(warrior?.deviationFromEven).toBeCloseTo(0.5, 10);
    expect(assassin?.winRate).toBe(0);
    expect(assassin?.healthStatus).toBe('LOW');
    expect(assassin?.netWins).toBe(-20);
    expect(report.archetypeMatrix.unhealthyArchetypes).toEqual([
      'WARRIOR',
      'ASSASSIN',
    ]);

    const cell = warrior?.cells.find((entry) => entry.opponent === 'ASSASSIN');
    const reverse = assassin?.cells.find((entry) => entry.opponent === 'WARRIOR');
    expect(cell?.extremeKind).toBe('DOMINANT');
    expect(reverse?.extremeKind).toBe('DOMINATED');
    expect(report.archetypeMatrix.extremeMatchups).toHaveLength(2);

    // 镜像 50% 判为健康，且不触发极端克制。
    const mirrorRecords: MatchRecord[] = [];
    for (let i = 0; i < 10; i++) {
      mirrorRecords.push(
        makeRecord({
          index: i,
          archetypeA: 'MAGE',
          archetypeB: 'MAGE',
          winnerSide: i % 2 === 0 ? 'A' : 'B',
        }),
      );
    }
    const mirrorReport = buildWindTunnelReport(mirrorRecords);
    const mage = mirrorReport.archetypeMatrix.rows.find((row) => row.archetype === 'MAGE');
    expect(mage?.winRate).toBeCloseTo(0.5, 10);
    expect(mage?.healthStatus).toBe('HEALTHY');
    const mirrorCell = mage?.cells.find((entry) => entry.opponent === 'MAGE');
    expect(mirrorCell?.appearances).toBe(20);
    expect(mirrorCell?.winRate).toBeCloseTo(0.5, 10);
    expect(mirrorCell?.extreme).toBe(false);
    expect(mirrorReport.archetypeMatrix.extremeMatchups).toEqual([]);
  });

  it('时长：均值、P50/P90、死斗与硬超时占比及判定', () => {
    const passRecords = Array.from({ length: 20 }, (_, i) =>
      makeRecord({ index: i, elapsedMs: 20000 }),
    );
    const pass = buildWindTunnelReport(passRecords).duration;
    expect(pass.meanSec).toBe(20);
    expect(pass.p50Sec).toBe(20);
    expect(pass.p90Sec).toBe(20);
    expect(pass.minSec).toBe(20);
    expect(pass.maxSec).toBe(20);
    expect(pass.suddenDeathCount).toBe(0);
    expect(pass.hardTimeoutRate).toBe(0);
    expect(pass.meanInTargetRange).toBe(true);
    expect(pass.timeoutUnderLimit).toBe(true);
    expect(pass.status).toBe('PASS');

    const sortedDurations = [10000, 20000, 30000, 40000, 50000];
    const distributionRecords = sortedDurations.map((elapsedMs, i) =>
      makeRecord({ index: i, elapsedMs }),
    );
    const distribution = buildWindTunnelReport(distributionRecords).duration;
    expect(distribution.meanMs).toBe(30000);
    expect(distribution.p50Ms).toBe(30000);
    expect(distribution.p90Ms).toBe(50000);
    expect(distribution.minMs).toBe(10000);
    expect(distribution.maxMs).toBe(50000);
    expect(distribution.suddenDeathCount).toBe(3);
    expect(distribution.suddenDeathRate).toBeCloseTo(0.6, 10);
    expect(distribution.status).toBe('PASS');

    // 1/20 硬超时 = 5%，超过 <1% 上限 -> FAIL
    const timeoutRecords = Array.from({ length: 20 }, (_, i) =>
      makeRecord({
        index: i,
        elapsedMs: i === 0 ? 60000 : 20000,
        outcome: i === 0 ? 'TIMEOUT' : 'ELIMINATION',
      }),
    );
    const timeout = buildWindTunnelReport(timeoutRecords).duration;
    expect(timeout.hardTimeoutCount).toBe(1);
    expect(timeout.hardTimeoutRate).toBeCloseTo(0.05, 10);
    expect(timeout.suddenDeathCount).toBe(1);
    expect(timeout.timeoutUnderLimit).toBe(false);
    expect(timeout.status).toBe('FAIL');

    // 均值超出 [18s, 35s] -> FAIL
    const slowRecords = Array.from({ length: 20 }, (_, i) =>
      makeRecord({ index: i, elapsedMs: 40000 }),
    );
    const slow = buildWindTunnelReport(slowRecords).duration;
    expect(slow.meanInTargetRange).toBe(false);
    expect(slow.timeoutUnderLimit).toBe(true);
    expect(slow.status).toBe('FAIL');
  });

  it('爆冷率：先验劣势方翻盘统计与强弱分明口径判定', () => {
    // 15/20 WARRIOR 胜 MAGE -> WARRIOR 75% / MAGE 25%，劣势方 MAGE 翻盘 5 次 = 25%（目标上界 PASS）
    const boundaryRecords: MatchRecord[] = Array.from({ length: 20 }, (_, i) =>
      makeRecord({
        index: i,
        archetypeA: 'WARRIOR',
        archetypeB: 'MAGE',
        winnerSide: i < 15 ? 'A' : 'B',
      }),
    );
    const boundary = buildWindTunnelReport(boundaryRecords).upset;
    expect(boundary.nonMirrorMatches).toBe(20);
    expect(boundary.evenMatchups).toBe(0);
    expect(boundary.eligibleMatches).toBe(20);
    expect(boundary.upsets).toBe(5);
    expect(boundary.upsetRate).toBeCloseTo(0.25, 10);
    expect(boundary.clearFavoriteMatches).toBe(20);
    expect(boundary.clearFavoriteUpsets).toBe(5);
    expect(boundary.clearFavoriteUpsetRate).toBeCloseTo(0.25, 10);
    expect(boundary.overallStatus).toBe('PASS');
    expect(boundary.clearFavoriteStatus).toBe('PASS');

    // 强侧全胜 -> 爆冷率 0% FAIL
    const sweepRecords: MatchRecord[] = Array.from({ length: 20 }, (_, i) =>
      makeRecord({
        index: i,
        archetypeA: 'WARRIOR',
        archetypeB: 'MAGE',
        winnerSide: 'A',
      }),
    );
    const sweep = buildWindTunnelReport(sweepRecords).upset;
    expect(sweep.upsets).toBe(0);
    expect(sweep.upsetRate).toBe(0);
    expect(sweep.overallStatus).toBe('FAIL');
    expect(sweep.clearFavoriteStatus).toBe('FAIL');

    // 镜像不参与爆冷统计
    const mirrorRecords: MatchRecord[] = Array.from({ length: 4 }, (_, i) =>
      makeRecord({
        index: i,
        archetypeA: 'MAGE',
        archetypeB: 'MAGE',
        winnerSide: i % 2 === 0 ? 'A' : 'B',
      }),
    );
    const mirrorUpset = buildWindTunnelReport(mirrorRecords).upset;
    expect(mirrorUpset.nonMirrorMatches).toBe(0);
    expect(mirrorUpset.eligibleMatches).toBe(0);
    expect(mirrorUpset.overallStatus).toBe('NO_DATA');
    expect(mirrorUpset.clearFavoriteStatus).toBe('NO_DATA');
  });

  it('雷达：样本 >= 20 且偏离 50% 严格超过 ±12% 才标红 OP/UP', () => {
    const opProfile: PersonalityProfile = {
      riskAppetite: 'BERSERKER',
      teamFocus: 'FINISHER',
      castStyle: 'BURST_DUMP',
      quirk: 'BLOODLUST',
    };
    const records: MatchRecord[] = [];
    for (let i = 0; i < 20; i++) {
      records.push(
        makeRecord({
          index: i,
          archetypeA: 'WARRIOR',
          archetypeB: 'MAGE',
          winnerSide: i < 17 ? 'A' : 'B',
          skillIdsA: i < 19 ? ['OP_SKILL', 'LOW_SAMPLE'] : ['OP_SKILL'],
          skillIdsB: ['UP_SKILL'],
          personalityA: opProfile,
          damageDealtA: 120,
        }),
      );
    }
    const report = buildWindTunnelReport(records);
    const findSkill = (skillId: string) =>
      report.skillRadar.rows.find((row) => row.skillId === skillId);

    const opSkill = findSkill('OP_SKILL');
    expect(opSkill?.appearances).toBe(20);
    expect(opSkill?.wins).toBe(17);
    expect(opSkill?.winRate).toBeCloseTo(0.85, 10);
    expect(opSkill?.deviationFromEven).toBeCloseTo(0.35, 10);
    expect(opSkill?.flag).toBe('OP');
    expect(opSkill?.avgDamageDealt).toBe(120);
    expect(opSkill?.avgHealingDone).toBe(10);
    expect(opSkill?.avgShieldAbsorbed).toBe(5);
    expect(opSkill?.name).toBe('OP_SKILL');
    expect(opSkill?.archetype).toBeNull();

    const upSkill = findSkill('UP_SKILL');
    expect(upSkill?.appearances).toBe(20);
    expect(upSkill?.wins).toBe(3);
    expect(upSkill?.deviationFromEven).toBeCloseTo(-0.35, 10);
    expect(upSkill?.flag).toBe('UP');

    // 19 次登场即使 89.5% 也因样本不足不标红
    const lowSample = findSkill('LOW_SAMPLE');
    expect(lowSample?.appearances).toBe(19);
    expect(lowSample?.wins).toBe(17);
    expect(lowSample?.flag).toBe('INSUFFICIENT_SAMPLE');

    expect(report.skillRadar.flagged.map((row) => row.skillId).sort()).toEqual([
      'OP_SKILL',
      'UP_SKILL',
    ]);

    // 性格轴：opProfile 在 A 侧 20 次出场 17 胜 = 85% -> OP；其余默认性格 50% -> NORMAL
    const berserker = report.personalityRadar.rows.find(
      (row) => row.axis === 'riskAppetite' && row.value === 'BERSERKER',
    );
    expect(berserker?.appearances).toBe(20);
    expect(berserker?.flag).toBe('OP');
    // BERSERKER 仅出现在 A 侧 20 次，场均伤害即 A 侧 120。
    expect(berserker?.avgDamageDealt).toBe(120);
    const steady = report.personalityRadar.rows.find(
      (row) => row.axis === 'riskAppetite' && row.value === 'STEADY',
    );
    // 默认性格仅在 B 侧登场 20 次且仅胜 3 场（15%）-> UP。
    expect(steady?.appearances).toBe(20);
    expect(steady?.winRate).toBeCloseTo(0.15, 10);
    expect(steady?.flag).toBe('UP');
    const burstDump = report.personalityRadar.rows.find(
      (row) => row.axis === 'castStyle' && row.value === 'BURST_DUMP',
    );
    // 两侧均为 BURST_DUMP：20 次 17 胜 + 20 次 3 胜 = 40 次 20 胜（50%）-> NORMAL。
    expect(burstDump?.appearances).toBe(40);
    expect(burstDump?.winRate).toBeCloseTo(0.5, 10);
    expect(burstDump?.flag).toBe('NORMAL');
    const noQuirk = report.personalityRadar.rows.find(
      (row) => row.axis === 'quirk' && row.value === 'NONE',
    );
    expect(noQuirk?.appearances).toBe(20);
    expect(noQuirk?.flag).toBe('UP');
    expect(
      report.personalityRadar.flagged.map((row) => `${row.axis}=${row.value}`),
    ).toEqual([
      'riskAppetite=BERSERKER',
      'riskAppetite=STEADY',
      'teamFocus=PROTECTOR',
      'teamFocus=FINISHER',
      'quirk=BLOODLUST',
      'quirk=NONE',
    ]);
  });

  it('雷达：偏离恰好 12% 不标红（严格超过阈值）', () => {
    // 50 次登场 31 胜 = 62%，偏离恰好 +12% -> NORMAL；32 胜 = 64% -> OP
    const edgeRecords: MatchRecord[] = [];
    for (let i = 0; i < 50; i++) {
      edgeRecords.push(
        makeRecord({
          index: i,
          archetypeA: 'WARRIOR',
          archetypeB: 'MAGE',
          winnerSide: i < 31 ? 'A' : 'B',
          skillIdsA: ['EDGE_SKILL'],
        }),
      );
    }
    const edge = buildWindTunnelReport(edgeRecords).skillRadar.rows.find(
      (row) => row.skillId === 'EDGE_SKILL',
    );
    expect(edge?.appearances).toBe(50);
    expect(edge?.wins).toBe(31);
    expect(edge?.winRate).toBeCloseTo(0.62, 10);
    expect(edge?.flag).toBe('NORMAL');

    const opRecords: MatchRecord[] = [];
    for (let i = 0; i < 50; i++) {
      opRecords.push(
        makeRecord({
          index: i,
          archetypeA: 'WARRIOR',
          archetypeB: 'MAGE',
          winnerSide: i < 32 ? 'A' : 'B',
          skillIdsA: ['EDGE_SKILL'],
        }),
      );
    }
    const opEdge = buildWindTunnelReport(opRecords).skillRadar.rows.find(
      (row) => row.skillId === 'EDGE_SKILL',
    );
    expect(opEdge?.winRate).toBeCloseTo(0.64, 10);
    expect(opEdge?.flag).toBe('OP');
  });
});
