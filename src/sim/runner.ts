import { ARCHETYPE_IDS } from '../config/archetypes';
import { BALANCE } from '../config/balance';
import { createUtilityAi } from '../core/ai';
import { runBattle } from '../core/engine';
import { createMulberry32 } from '../core/prng';
import { generateHeroBuild } from '../core/roster';
import type { PersonalityProfile } from '../types/ai';
import type { BattleUnitSetup } from '../types/entities';
import type { BattleStats, BattleUnitStatSummary } from '../types/events';
import type { ArchetypeId } from '../types/skills';
import type { ArenaConfig } from '../types/spatial';
import type {
  MatchParticipantRecord,
  MatchRecord,
  MatchWinnerSide,
  ResolvedWindTunnelConfig,
  WindTunnelConfig,
  WindTunnelRunResult,
} from '../types/sim';

/** 默认总对局数（1000 场 = 5x5 每种对阵各 40 场）。 */
export const DEFAULT_WIND_TUNNEL_MATCHES = 1000;

/** 默认基础种子。 */
export const DEFAULT_WIND_TUNNEL_BASE_SEED = 20260101;

/** 单次风洞硬上限（防爆内存与误传超大场次）。 */
export const MAX_WIND_TUNNEL_MATCHES = 10000;

/** 对称站位：A 方左侧 / B 方右侧，纵道按场次交替。 */
const SIDE_A_X = 140;
const SIDE_B_X = 660;
const LANE_Y: readonly [number, number] = [150, 250];

/** 空统计兜底（单位缺省统计时归零，避免 NaN）。 */
const EMPTY_UNIT_STAT: BattleUnitStatSummary = {
  unitId: '',
  teamId: '',
  isSummon: false,
  damageDealt: 0,
  damageTaken: 0,
  healingDone: 0,
  healingReceived: 0,
  shieldAbsorbed: 0,
  kills: 0,
  deaths: 0,
};

/**
 * 32 位确定性种子混合（无随机源、无时间源）。
 * 用 base 与 salt 派生互不相关的子种子，保证同 baseSeed 全量复现。
 */
export function mixSeed(base: number, salt: number): number {
  let h = (base >>> 0) ^ Math.imul(salt + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** 解析并消毒风洞配置（非法场次/种子回退默认，场次钳位至 [1, MAX]。）。 */
export function resolveWindTunnelConfig(
  config: WindTunnelConfig = {},
): ResolvedWindTunnelConfig {
  const rawMatches = config.matches;
  let matches = DEFAULT_WIND_TUNNEL_MATCHES;
  if (typeof rawMatches === 'number' && Number.isFinite(rawMatches)) {
    matches = Math.min(
      MAX_WIND_TUNNEL_MATCHES,
      Math.max(1, Math.floor(rawMatches)),
    );
  }

  const rawSeed = config.baseSeed;
  let baseSeed = DEFAULT_WIND_TUNNEL_BASE_SEED;
  if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    baseSeed = Math.trunc(rawSeed) >>> 0;
  }

  return {
    matches,
    baseSeed,
    pillarsEnabled: config.pillarsEnabled ?? true,
    statVariance: config.statVariance ?? false,
  };
}

/** 生成均衡轮转的 5x5 有序职业对阵表（共 25 组，含镜像）。 */
export function buildArchetypePairings(): Array<readonly [ArchetypeId, ArchetypeId]> {
  const pairings: Array<readonly [ArchetypeId, ArchetypeId]> = [];
  for (const archA of ARCHETYPE_IDS) {
    for (const archB of ARCHETYPE_IDS) {
      pairings.push([archA, archB]);
    }
  }
  return pairings;
}

/** 按配置覆盖石柱开关（其余竞技场参数沿用 BALANCE.arena）。 */
function buildArena(pillarsEnabled: boolean): ArenaConfig {
  return {
    width: BALANCE.arena.width,
    height: BALANCE.arena.height,
    pillars: BALANCE.arena.pillars.map((pillar) => ({
      x: pillar.x,
      y: pillar.y,
      radius: pillar.radius,
    })),
    pillarsEnabled,
    wallDamageMaxHpRatio: BALANCE.arena.wallDamageMaxHpRatio,
    wallStunMs: BALANCE.arena.wallStunMs,
  };
}

/** 读取英雄自身 perUnit 统计（缺省归零）。 */
function readUnitStats(stats: BattleStats, unitId: string): BattleUnitStatSummary {
  const found = stats.perUnit[unitId];
  return found ?? EMPTY_UNIT_STAT;
}

interface HeroBuildResult {
  archetype: ArchetypeId;
  setup: BattleUnitSetup;
  skillIds: string[];
  personality: PersonalityProfile;
}

/** 生成确定性英雄构筑（必带性格），并校验性格存在。 */
function buildHero(
  archetype: ArchetypeId,
  buildSeed: number,
  params: {
    unitId: string;
    teamId: string;
    x: number;
    y: number;
    statVariance: boolean;
  },
): HeroBuildResult {
  const build = generateHeroBuild(archetype, createMulberry32(buildSeed), {
    unitId: params.unitId,
    teamId: params.teamId,
    x: params.x,
    y: params.y,
    personality: true,
    variance: params.statVariance,
  });
  const personality = build.personality;
  if (!personality) {
    throw new Error(`风洞构筑未附带性格：${archetype}/${params.unitId}`);
  }
  return {
    archetype,
    setup: build.setup,
    skillIds: build.skills.map((skill) => skill.id),
    personality,
  };
}

/** 将构筑摘要与 perUnit 统计合并为单侧记录。 */
function toParticipant(
  hero: HeroBuildResult,
  stats: BattleStats,
): MatchParticipantRecord {
  const unit = readUnitStats(stats, hero.setup.id);
  return {
    archetype: hero.archetype,
    unitId: hero.setup.id,
    teamId: hero.setup.teamId,
    skillIds: hero.skillIds,
    personality: hero.personality,
    damageDealt: unit.damageDealt,
    damageTaken: unit.damageTaken,
    healingDone: unit.healingDone,
    shieldAbsorbed: unit.shieldAbsorbed,
    kills: unit.kills,
    deaths: unit.deaths,
  };
}

/**
 * 确定性批量风洞调度器（纯内存、无 I/O、无随机源、无时间源）。
 * - 按 5x5 有序职业对阵轮转均衡分配场次（1000 场 = 每种对阵各 40 场）；
 * - 每场由 baseSeed 确定性派生子种子，调用 generateHeroBuild(..., { personality: true }) 生成双方 6 技能与性格；
 * - 站位左右对称（x=140 / 660），纵道按场次交替（y=150 / 250）；
 * - 强制 recordEvents=false 防止千场事件日志撑爆内存，仅采集胜负/耗时/死斗/超时标志/构筑摘要/BattleStats。
 */
export function runWindTunnel(config: WindTunnelConfig = {}): WindTunnelRunResult {
  const resolved = resolveWindTunnelConfig(config);
  const pairings = buildArchetypePairings();
  const arena = buildArena(resolved.pillarsEnabled);
  const suddenDeathStartMs = BALANCE.suddenDeath.startSec * 1000;
  const records: MatchRecord[] = [];

  for (let index = 0; index < resolved.matches; index++) {
    const pairingIndex = index % pairings.length;
    const pairing = pairings[pairingIndex];
    if (!pairing) {
      throw new Error(`风洞轮转表缺少配对序号 ${pairingIndex}`);
    }
    const [archA, archB] = pairing;

    const battleSeed = mixSeed(resolved.baseSeed, index * 4 + 1);
    const buildSeedA = mixSeed(resolved.baseSeed, index * 4 + 2);
    const buildSeedB = mixSeed(resolved.baseSeed, index * 4 + 3);

    const lane: 0 | 1 = index % 2 === 0 ? 0 : 1;
    const y = LANE_Y[lane] ?? LANE_Y[0];
    const unitIdA = `${archA.toLowerCase()}-a`;
    const unitIdB = `${archB.toLowerCase()}-b`;

    // 构筑与对战共用同一份确定性输入；runBattle 内部会复制 arena 与单位配置。
    const heroA = buildHero(archA, buildSeedA, {
      unitId: unitIdA,
      teamId: 'team-a',
      x: SIDE_A_X,
      y,
      statVariance: resolved.statVariance,
    });
    const heroB = buildHero(archB, buildSeedB, {
      unitId: unitIdB,
      teamId: 'team-b',
      x: SIDE_B_X,
      y,
      statVariance: resolved.statVariance,
    });

    const profiles: Record<string, PersonalityProfile> = {
      [heroA.setup.id]: heroA.personality,
      [heroB.setup.id]: heroB.personality,
    };
    const decisionProvider = createUtilityAi(profiles);

    const result = runBattle({
      seed: battleSeed,
      units: [heroA.setup, heroB.setup],
      arena,
      decisionProvider,
      recordEvents: false,
    });

    const sideA = toParticipant(heroA, result.stats);
    const sideB = toParticipant(heroB, result.stats);
    const winnerSide: MatchWinnerSide =
      result.winnerTeamId === 'team-a'
        ? 'A'
        : result.winnerTeamId === 'team-b'
          ? 'B'
          : 'NONE';

    records.push({
      index,
      seed: battleSeed,
      pairingIndex,
      archetypeA: archA,
      archetypeB: archB,
      mirror: archA === archB,
      lane,
      winnerSide,
      outcome: result.outcome,
      elapsedTicks: result.elapsedTicks,
      elapsedMs: result.elapsedMs,
      suddenDeathTriggered: result.elapsedMs > suddenDeathStartMs,
      hardTimeout: result.outcome === 'TIMEOUT',
      sideA,
      sideB,
    });
  }

  return { config: resolved, records };
}
