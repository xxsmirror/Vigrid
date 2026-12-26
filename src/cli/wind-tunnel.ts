/// <reference types="node" />
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ARCHETYPES, ARCHETYPE_IDS } from '../config/archetypes';
import { BALANCE } from '../config/balance';
import { createUtilityAi } from '../core/ai';
import { runBattle } from '../core/engine';
import { createMulberry32 } from '../core/prng';
import { generateHeroBuild } from '../core/roster';
import type { HeroBuildWithPersonality, PersonalityProfile } from '../types/ai';
import type { BattleEvent, BattleStats } from '../types/events';
import type { ArchetypeId, PoolSkillDef } from '../types/skills';
import type { WindTunnelReport } from '../types/sim';
import {
  buildWindTunnelReport,
  formatReportMarkdown,
  REPORT_TARGETS,
} from '../sim/report';
import {
  DEFAULT_WIND_TUNNEL_BASE_SEED,
  DEFAULT_WIND_TUNNEL_MATCHES,
  mixSeed,
  runWindTunnel,
} from '../sim/runner';

const DEFAULT_OUT = 'reports/baseline.md';
const DEFAULT_JSON = 'reports/baseline.json';
const REPLAY_Y = 250;
const REPLAY_SIDE_A_X = 140;
const REPLAY_SIDE_B_X = 660;

const EVENT_TYPE_ORDER: readonly BattleEvent['type'][] = [
  'CAST_START',
  'CAST_ACTIVATE',
  'CAST_INTERRUPT',
  'DAMAGE',
  'HEAL',
  'WALL_SLAM',
  'STATUS_APPLY',
  'STATUS_EXPIRE',
  'PROJECTILE_SPAWN',
  'PROJECTILE_HIT',
  'ZONE_SPAWN',
  'ZONE_TICK',
  'SUMMON_SPAWN',
  'SUMMON_DESPAWN',
  'SUMMON_OVERFLOW',
  'SUMMON_DECAY',
  'PICKUP_SPAWN',
  'PICKUP_COLLECT',
  'UNIT_DEATH',
  'BATTLE_END',
];

interface CliOptions {
  replay: boolean;
  matches: number;
  seed: number;
  out: string | null;
  json: string | null;
  archetypeA: ArchetypeId;
  archetypeB: ArchetypeId;
  pillarsEnabled: boolean;
  statVariance: boolean;
}

/* ------------------------------------------------------------------ */
/* 参数解析（严格校验，不接受未知参数）                                  */
/* ------------------------------------------------------------------ */

function parseIntegerArg(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error(`参数 ${name} 需要整数，收到：${raw}`);
  }
  return value;
}

function parseBooleanArg(name: string, raw: string): boolean {
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new Error(`参数 ${name} 需要 true/false，收到：${raw}`);
}

function parseArchetypeArg(name: string, raw: string): ArchetypeId {
  const upper = raw.toUpperCase();
  if ((ARCHETYPE_IDS as readonly string[]).includes(upper)) {
    return upper as ArchetypeId;
  }
  throw new Error(
    `参数 ${name} 未知职业：${raw}（可选：${ARCHETYPE_IDS.join(', ')}）`,
  );
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    replay: false,
    matches: DEFAULT_WIND_TUNNEL_MATCHES,
    seed: DEFAULT_WIND_TUNNEL_BASE_SEED,
    out: DEFAULT_OUT,
    json: DEFAULT_JSON,
    archetypeA: 'WARRIOR',
    archetypeB: 'MAGE',
    pillarsEnabled: true,
    statVariance: false,
  };

  for (const arg of argv) {
    if (arg === '--replay') {
      options.replay = true;
      continue;
    }
    if (arg === '--no-out') {
      options.out = null;
      continue;
    }
    if (arg === '--no-json') {
      options.json = null;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new Error(`无法识别的参数：${arg}`);
    }
    const eq = arg.indexOf('=');
    if (eq < 0) {
      throw new Error(`参数缺少取值（应为 --key=value 形式）：${arg}`);
    }
    const key = arg.slice(2, eq);
    const raw = arg.slice(eq + 1);
    switch (key) {
      case 'matches':
        options.matches = parseIntegerArg('--matches', raw);
        break;
      case 'seed':
        options.seed = parseIntegerArg('--seed', raw);
        break;
      case 'out':
        options.out = raw === '' || raw === 'none' ? null : raw;
        break;
      case 'json':
        options.json = raw === '' || raw === 'none' ? null : raw;
        break;
      case 'a':
        options.archetypeA = parseArchetypeArg('--a', raw);
        break;
      case 'b':
        options.archetypeB = parseArchetypeArg('--b', raw);
        break;
      case 'pillars':
        options.pillarsEnabled = parseBooleanArg('--pillars', raw);
        break;
      case 'variance':
        options.statVariance = parseBooleanArg('--variance', raw);
        break;
      default:
        throw new Error(`未知参数：--${key}`);
    }
  }

  return options;
}

/* ------------------------------------------------------------------ */
/* 输出工具                                                             */
/* ------------------------------------------------------------------ */

function writeTextFile(targetPath: string, content: string): string {
  const absolute = resolve(process.cwd(), targetPath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
  return absolute;
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function sec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatSkills(skills: readonly PoolSkillDef[]): string {
  return skills.map((skill) => `${skill.id}(${skill.name})`).join('、');
}

function formatPersonality(personality: PersonalityProfile): string {
  return `${personality.riskAppetite} / ${personality.teamFocus} / ${personality.castStyle} / quirk=${personality.quirk ?? 'NONE'}`;
}

/* ------------------------------------------------------------------ */
/* 批量风洞：终端摘要                                                    */
/* ------------------------------------------------------------------ */

function printBatchSummary(
  report: WindTunnelReport,
  elapsedMs: number,
  outPath: string | null,
  jsonPath: string | null,
): void {
  const { meta, archetypeMatrix, duration, upset, skillRadar, personalityRadar } = report;
  const seconds = elapsedMs / 1000;

  console.log('=== Arena Wind Tunnel 千场体检摘要 ===');
  console.log(
    `场次 ${meta.matches} | 种子 \`${meta.baseSeed}\` | 镜像 ${meta.mirrorMatches} / 非镜像 ${meta.nonMirrorMatches} | 石柱 ${meta.pillarsEnabled ? '开' : '关'} | 五维波动 ${meta.statVariance ? '开' : '关'}`,
  );
  console.log(`耗时：${elapsedMs.toFixed(1)}ms（${seconds.toFixed(2)}s）`);
  console.log('');

  console.log('[1] 5x5 职业胜率矩阵');
  for (const row of archetypeMatrix.rows) {
    const net = row.netWins >= 0 ? `+${row.netWins}` : `${row.netWins}`;
    console.log(
      `  ${row.archetype.padEnd(12)} ${pct(row.winRate).padStart(6)}  净胜场 ${net.padStart(4)}  状态 ${row.healthStatus}`,
    );
  }
  const unhealthy = archetypeMatrix.unhealthyArchetypes;
  console.log(
    `  超出健康区间 [${pct(archetypeMatrix.healthyRange[0])}, ${pct(archetypeMatrix.healthyRange[1])}]：${unhealthy.length > 0 ? unhealthy.join(', ') : '无'}`,
  );
  const extremes = archetypeMatrix.extremeMatchups.filter(
    (cell) => cell.extremeKind === 'DOMINANT',
  );
  console.log(
    `  极端克制（>${pct(archetypeMatrix.extremeHighThreshold)}）：${extremes.length > 0 ? extremes.map((cell) => `${cell.archetype} vs ${cell.opponent} ${pct(cell.winRate)}`).join('；') : '无'}`,
  );
  console.log('');

  console.log('[2] 对局时长分布');
  console.log(
    `  均值 ${sec(duration.meanMs)} | P50 ${sec(duration.p50Ms)} | P90 ${sec(duration.p90Ms)} | 最短 ${sec(duration.minMs)} | 最长 ${sec(duration.maxMs)}`,
  );
  console.log(
    `  死斗(>${BALANCE.suddenDeath.startSec}s) ${pct(duration.suddenDeathRate)} | 硬超时 ${pct(duration.hardTimeoutRate)} | 目标 [${REPORT_TARGETS.durationMinSec}s, ${REPORT_TARGETS.durationMaxSec}s] & <${pct(REPORT_TARGETS.hardTimeoutRateMax)} | 判定 ${duration.status}`,
  );
  console.log('');

  console.log('[3] 盲盒爆冷率');
  console.log(
    `  全量非镜像：${pct(upset.upsetRate)}（${upset.upsets}/${upset.eligibleMatches}）| 强弱分明：${pct(upset.clearFavoriteUpsetRate)}（${upset.clearFavoriteUpsets}/${upset.clearFavoriteMatches}）`,
  );
  console.log(
    `  目标 [${pct(upset.targetRange[0])}, ${pct(upset.targetRange[1])}] | 判定 ${upset.overallStatus}（强弱分明 ${upset.clearFavoriteStatus}）`,
  );
  console.log('');

  console.log('[4] 超模/废品技能与性格雷达');
  const opSkills = skillRadar.flagged.filter((row) => row.flag === 'OP');
  const upSkills = skillRadar.flagged.filter((row) => row.flag === 'UP');
  const opPersonality = personalityRadar.flagged.filter((row) => row.flag === 'OP');
  const upPersonality = personalityRadar.flagged.filter((row) => row.flag === 'UP');
  console.log(
    `  超模技能 OP（${opSkills.length}）：${opSkills.length > 0 ? opSkills.map((row) => `${row.skillId} ${pct(row.winRate)}`).join('；') : '无'}`,
  );
  console.log(
    `  废品技能 UP（${upSkills.length}）：${upSkills.length > 0 ? upSkills.map((row) => `${row.skillId} ${pct(row.winRate)}`).join('；') : '无'}`,
  );
  console.log(
    `  超模性格/怪癖 OP（${opPersonality.length}）：${opPersonality.length > 0 ? opPersonality.map((row) => `${row.axis}=${row.value} ${pct(row.winRate)}`).join('；') : '无'}`,
  );
  console.log(
    `  废品性格/怪癖 UP（${upPersonality.length}）：${upPersonality.length > 0 ? upPersonality.map((row) => `${row.axis}=${row.value} ${pct(row.winRate)}`).join('；') : '无'}`,
  );
  console.log('');

  if (outPath) console.log(`Markdown 报告已写入：${outPath}`);
  if (jsonPath) console.log(`JSON 报告已写入：${jsonPath}`);
  if (!outPath && !jsonPath) console.log('未指定报告落盘（--no-out / --no-json）。');
}

/* ------------------------------------------------------------------ */
/* 单场回放                                                             */
/* ------------------------------------------------------------------ */

function printHeroSide(
  title: string,
  build: HeroBuildWithPersonality,
  stats: BattleStats,
): void {
  const personality = build.personality;
  console.log(`${title}：${build.archetype}（${ARCHETYPES[build.archetype].name}）`);
  console.log(`  站位：(${Math.round(build.setup.x)}, ${Math.round(build.setup.y)})`);
  console.log(
    `  性格：${personality ? formatPersonality(personality) : '(缺省)'}`,
  );
  console.log(`  技能：${formatSkills(build.skills)}`);
  const unit = stats.perUnit[build.setup.id];
  if (!unit) {
    console.log('  统计：无记录');
    return;
  }
  console.log(
    `  统计：伤害 ${unit.damageDealt} | 承伤 ${unit.damageTaken} | 治疗 ${unit.healingDone} | 护盾吸收 ${unit.shieldAbsorbed} | 击杀 ${unit.kills} | 阵亡 ${unit.deaths}`,
  );
}

function describeKeyEvent(event: BattleEvent): string | null {
  switch (event.type) {
    case 'CAST_INTERRUPT':
      return `[tick ${event.tick} / ${event.timeMs}ms] 打断 ${event.casterId} 的 ${event.skillId}（能量惩罚 ${event.energyPenalty}，冷却惩罚 ${event.cooldownPenaltyMs}ms）`;
    case 'WALL_SLAM': {
      const impact =
        event.impact.kind === 'pillar'
          ? `石柱#${event.impact.pillarIndex ?? '-'}`
          : '边界';
      return `[tick ${event.tick} / ${event.timeMs}ms] 撞墙 ${event.targetId}（${impact}）伤害 ${event.damage.actualHpLoss}，眩晕 ${event.stunAppliedMs}ms`;
    }
    case 'UNIT_DEATH':
      return `[tick ${event.tick} / ${event.timeMs}ms] 阵亡 ${event.unitId}（${event.teamId}${event.isSummon ? ' 召唤物' : ''}）killer=${event.killerId ?? '-'} skill=${event.skillId ?? '-'}`;
    case 'BATTLE_END':
      return `[tick ${event.tick} / ${event.timeMs}ms] 终局 ${event.outcome}，winner=${event.winnerTeamId ?? '-'}，elapsed=${event.elapsedMs}ms`;
    default:
      return null;
  }
}

function runReplay(options: CliOptions): void {
  const seed = Math.trunc(options.seed) >>> 0;
  const buildSeedA = mixSeed(seed, 1);
  const buildSeedB = mixSeed(seed, 2);
  const unitIdA = `${options.archetypeA.toLowerCase()}-a`;
  const unitIdB = `${options.archetypeB.toLowerCase()}-b`;

  const buildA = generateHeroBuild(options.archetypeA, createMulberry32(buildSeedA), {
    unitId: unitIdA,
    teamId: 'team-a',
    x: REPLAY_SIDE_A_X,
    y: REPLAY_Y,
    personality: true,
  });
  const buildB = generateHeroBuild(options.archetypeB, createMulberry32(buildSeedB), {
    unitId: unitIdB,
    teamId: 'team-b',
    x: REPLAY_SIDE_B_X,
    y: REPLAY_Y,
    personality: true,
  });
  if (!buildA.personality || !buildB.personality) {
    throw new Error('单场回放构筑未附带性格');
  }

  const profiles: Record<string, PersonalityProfile> = {
    [unitIdA]: buildA.personality,
    [unitIdB]: buildB.personality,
  };
  const arena = options.pillarsEnabled
    ? undefined
    : {
        ...BALANCE.arena,
        pillars: BALANCE.arena.pillars.map((pillar) => ({ ...pillar })),
        pillarsEnabled: false,
      };

  const result = runBattle({
    seed,
    units: [buildA.setup, buildB.setup],
    ...(arena !== undefined ? { arena } : {}),
    decisionProvider: createUtilityAi(profiles),
    recordEvents: true,
  });

  console.log('=== Arena Wind Tunnel 单场回放 ===');
  console.log(
    `seed=${seed} | 对战 ${options.archetypeA} vs ${options.archetypeB} | 石柱 ${options.pillarsEnabled ? '开' : '关'}`,
  );
  const winner = result.winnerTeamId ?? 'NONE';
  console.log(
    `结果：${winner} 胜 ｜ ${result.outcome} ｜ ${result.elapsedTicks} ticks / ${result.elapsedMs}ms（${sec(result.elapsedMs)}）`,
  );
  console.log('');

  printHeroSide('A 方', buildA, result.stats);
  printHeroSide('B 方', buildB, result.stats);
  console.log('');

  const counts: Record<string, number> = {};
  for (const event of result.events) {
    counts[event.type] = (counts[event.type] ?? 0) + 1;
  }
  console.log(`事件统计（共 ${result.events.length} 条）：`);
  for (const type of EVENT_TYPE_ORDER) {
    const count = counts[type] ?? 0;
    if (count > 0) console.log(`  ${type}: ${count}`);
  }
  console.log('');

  const timeline: string[] = [];
  for (const event of result.events) {
    const line = describeKeyEvent(event);
    if (line !== null) timeline.push(line);
  }
  console.log(`关键时间线（${timeline.length} 条）：`);
  for (const line of timeline) console.log(`  ${line}`);
}

/* ------------------------------------------------------------------ */
/* 入口                                                                 */
/* ------------------------------------------------------------------ */

function main(): void {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.replay) {
      runReplay(options);
      return;
    }

    const startNs = process.hrtime.bigint();
    const run = runWindTunnel({
      matches: options.matches,
      baseSeed: options.seed,
      pillarsEnabled: options.pillarsEnabled,
      statVariance: options.statVariance,
    });
    const report = buildWindTunnelReport(run.records, run.config);
    const markdown = formatReportMarkdown(report);
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;

    const outPath = options.out ? writeTextFile(options.out, markdown) : null;
    const jsonPath = options.json
      ? writeTextFile(options.json, `${JSON.stringify(report, null, 2)}\n`)
      : null;

    printBatchSummary(report, elapsedMs, outPath, jsonPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[wind-tunnel] 错误：${message}`);
    process.exitCode = 1;
  }
}

main();
