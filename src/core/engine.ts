import { BALANCE } from '../config/balance';
import { startCast, stepActionState } from './action';
import {
  activateSkill,
  buildDecisionContext,
  emitEvent,
  ensureUnitStat,
  findUnit,
  isUnitAlive,
  nextEntityId,
  recordDamageOutcome,
  settleUnitDeaths,
  stepGroundZones,
  stepPickups,
  stepProjectiles,
  stepSummonDecay,
  type BattleState,
} from './entities';
import {
  clampToArena,
  resolveSoftSeparation,
  stepVerticalPhysics,
} from './physics';
import { createMulberry32 } from './prng';
import {
  computeActualCdMs,
  computeEffectiveMaxHp,
  deriveStats,
  INITIAL_DR_STATE,
} from './stats';
import { stepHeartbeat, tickStatuses } from './status';
import type { StatusKind } from '../types/action';
import type { DamageResult } from '../types/combat';
import type {
  BattlePickupSetup,
  BattleUnit,
  BattleUnitSetup,
  DecisionProvider,
  Pickup,
  UnitCommand,
} from '../types/entities';
import type {
  BattleOutcome,
  BattleResult,
  BattleStats,
  BattleTeamSummary,
  BattleUnitSnapshot,
  BattleUnitStatSummary,
} from '../types/events';
import type { ArenaConfig } from '../types/spatial';

/** 固定步长（ms / 20Hz）。 */
export const TICK_MS = BALANCE.time.tickMs;

/** 单场硬上限 Tick 数（60s），严禁死循环。 */
export const MAX_TICKS = BALANCE.time.maxTicks;

/** 无头主循环入参。 */
export interface BattleConfig {
  seed: number;
  units: readonly BattleUnitSetup[];
  pickups?: readonly BattlePickupSetup[];
  /** 默认使用 BALANCE.arena（800x500 + 双石柱）。 */
  arena?: ArenaConfig;
  /** 可注入决策接口（Slice 4 仅用于测试脚本注入；不注入则全体空过）。 */
  decisionProvider?: DecisionProvider;
  /** 是否录制事件流（默认 false，千场风洞省内存）。 */
  recordEvents?: boolean;
}

interface BattleEndDecision {
  outcome: BattleOutcome;
  winnerTeamId: string | null;
}

/** 复制竞技场配置，避免仿真过程污染调用方传入对象。 */
function cloneArena(arena?: ArenaConfig): ArenaConfig {
  const src = arena ?? BALANCE.arena;
  return {
    width: src.width,
    height: src.height,
    pillars: src.pillars.map((pillar) => ({
      x: pillar.x,
      y: pillar.y,
      radius: pillar.radius,
    })),
    pillarsEnabled: src.pillarsEnabled,
    wallDamageMaxHpRatio: src.wallDamageMaxHpRatio,
    wallStunMs: src.wallStunMs,
  };
}

/** 由初始配置构造战场单位完整运行态（含边界/石柱钳位）。 */
function createBattleUnit(
  setup: BattleUnitSetup,
  tick: number,
  arena: ArenaConfig,
): BattleUnit {
  const derived = deriveStats(setup.five);
  const isSummon = setup.isSummon ?? false;
  const maxHp = Math.max(1, derived.maxHp);
  const maxEnergy = Math.max(0, setup.maxEnergy ?? BALANCE.action.defaultMaxEnergy);
  const rawHp = setup.hp ?? maxHp;
  const hp = Math.min(maxHp, Math.max(0, rawHp));
  const energy = Math.min(
    maxEnergy,
    Math.max(0, setup.energy ?? BALANCE.action.defaultInitialEnergy),
  );

  const unit: BattleUnit = {
    id: setup.id,
    teamId: setup.teamId,
    isSummon,
    ownerId: setup.ownerId ?? null,
    summonCap: setup.summonCap ?? BALANCE.summon.maxCount,
    moveDir: setup.moveDir
      ? { x: setup.moveDir.x, y: setup.moveDir.y }
      : { x: 0, y: 0 },
    skills: setup.skills,
    five: setup.five,
    spawnTick: tick,
    despawned: false,
    deathHandled: false,

    hp,
    maxHp,
    shield: Math.max(0, setup.shield ?? 0),
    trauma: Math.max(0, setup.trauma ?? 0),
    energy,
    pDef: Math.max(0, setup.pDef ?? 0),
    mDef: Math.max(0, setup.mDef ?? 0),
    shieldBreakMult: derived.shieldBreakMult,
    dodgeRate: derived.dodgeRate,
    critRate: derived.critRate,
    lifestealRate: Math.max(0, setup.lifestealRate ?? 0),
    thornsRate: Math.max(0, setup.thornsRate ?? 0),
    healShieldMult: derived.healShieldMult,
    blocking: false,
    invulnerable: false,

    actionState: hp <= 0 ? 'DEAD' : 'IDLE',
    currentCast: null,
    cooldowns: {},
    charges: {},
    gcdRemainingMs: 0,
    statuses: [],
    drState: INITIAL_DR_STATE,
    maxEnergy,
    derived,

    x: setup.x,
    y: setup.y,
    radius:
      setup.radius ??
      (isSummon
        ? BALANCE.spatial.summonRadius
        : BALANCE.spatial.heroRadius),
    mass: setup.mass ?? (isSummon ? BALANCE.summon.mass : derived.mass),
    z: setup.z ?? 0,
    vz: setup.vz ?? 0,
  };

  clampToArena(unit, arena);
  return unit;
}

/** 由初始配置构造拾取物实体。 */
function createPickup(setup: BattlePickupSetup, state: BattleState): Pickup {
  const maxLifetimeMs = Math.max(
    0,
    setup.maxLifetimeMs ?? BALANCE.pickup.maxLifetimeMs,
  );
  return {
    id: setup.id ?? nextEntityId(state, 'pickup'),
    kind: setup.kind,
    x: setup.x,
    y: setup.y,
    amount: Math.max(0, setup.amount),
    status: setup.status ?? null,
    remainingMs: maxLifetimeMs,
    maxLifetimeMs,
    createdTick: state.tick,
    collected: false,
    expired: false,
  };
}

/** 尝试启动一次施法：成功则发射 CAST_START，前摇为 0 时立刻结算 ACTIVE。 */
function attemptCast(
  state: BattleState,
  unit: BattleUnit,
  skillId: string,
  justStartedCast: Set<string>,
): void {
  const skill = unit.skills.find((entry) => entry.id === skillId);
  if (!skill) return;

  const result = startCast(unit, {
    skillId: skill.id,
    windupMs: skill.windupMs,
    recoveryMs: skill.recoveryMs,
    energyCost: skill.energyCost,
    cooldownMs: computeActualCdMs(skill.cooldownMs, unit.derived.haste),
    ignoresGcd: skill.ignoresGcd === true,
  });
  if (!result.started) return;

  const cast = unit.currentCast;
  emitEvent(state, {
    tick: state.tick,
    timeMs: state.timeMs,
    type: 'CAST_START',
    casterId: unit.id,
    skillId: skill.id,
    windupMs: cast?.windupRemainingMs ?? 0,
    cooldownMs: cast?.cooldownMs ?? 0,
    recoveryMs: cast?.recoveryRemainingMs ?? 0,
  });

  // 本 Tick 刚启动的施法不再参与本 Tick 的 stepActionState，
  // 使 200ms 前摇在 Tick 1~4 递减并在 Tick 4 踏入 ACTIVE。
  justStartedCast.add(unit.id);

  if (result.activated) {
    emitEvent(state, {
      tick: state.tick,
      timeMs: state.timeMs,
      type: 'CAST_ACTIVATE',
      casterId: unit.id,
      skillId: skill.id,
    });
    activateSkill(state, unit, skill);
  }
}

/** 消费决策钩子指令（移动意图与施法意图）。 */
function applyCommands(
  state: BattleState,
  commands: readonly UnitCommand[],
  justStartedCast: Set<string>,
): void {
  for (const command of commands) {
    const unit = findUnit(state, command.unitId);
    if (!unit || !isUnitAlive(unit)) continue;

    if (command.moveDir !== undefined) {
      const mx = Number.isFinite(command.moveDir.x) ? command.moveDir.x : 0;
      const my = Number.isFinite(command.moveDir.y) ? command.moveDir.y : 0;
      unit.moveDir = { x: mx, y: my };
    }

    if (command.castSkillId !== undefined) {
      attemptCast(state, unit, command.castSkillId, justStartedCast);
    }
  }
}

/** 步骤 4a：仅 IDLE / MOVE 且未被硬控/施法锁定的单位按 moveDir 匀速移动。 */
function applyMovement(state: BattleState): void {
  const dtSec = BALANCE.time.dtSec;
  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;
    if (unit.actionState !== 'IDLE' && unit.actionState !== 'MOVE') continue;

    const len = Math.hypot(unit.moveDir.x, unit.moveDir.y);
    if (len > 0) {
      const step = Math.max(0, unit.derived.moveSpeed) * dtSec;
      unit.x += (unit.moveDir.x / len) * step;
      unit.y += (unit.moveDir.y / len) * step;
      unit.actionState = 'MOVE';
    } else {
      unit.actionState = 'IDLE';
    }
  }
}

/** 步骤 4b：伪 Z 轴步进（落地精确归零）。 */
function applyVerticalPhysics(state: BattleState): void {
  const dtSec = BALANCE.time.dtSec;
  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;
    stepVerticalPhysics(unit, dtSec);
  }
}

/** 步骤 4c：两两圆碰撞质量加权软挤开（召唤物 mass=0.2 可被英雄轻松挤开）。 */
function applySoftSeparation(state: BattleState): void {
  const alive = state.units.filter(isUnitAlive);
  for (let i = 0; i < alive.length; i++) {
    const a = alive[i];
    if (!a) continue;
    for (let j = i + 1; j < alive.length; j++) {
      const b = alive[j];
      if (!b) continue;
      resolveSoftSeparation(a, b, state.arena);
    }
  }
}

/** 步骤 4d：常规移动/软挤开后的边界与石柱钳位。 */
function clampAllUnits(state: BattleState): void {
  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;
    clampToArena(unit, state.arena);
  }
}

/**
 * 步骤 6：500ms 心跳（tick > 0 && tick % 10 === 0）。
 * - 英雄：stepHeartbeat（自回血 / 自回能 / DoT / HoT），DoT 走统一伤害记录与死亡清算；
 * - 召唤物：直接扣 2.5% maxHp（不触发创伤/受击涨怒），归零销毁（生成当 Tick 不衰减）。
 */
function processHeartbeat(state: BattleState): void {
  const tick = state.tick;
  if (!(tick > 0 && tick % BALANCE.time.heartbeatTicks === 0)) return;

  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;

    if (unit.isSummon) {
      if (unit.spawnTick === tick) continue;
      stepSummonDecay(state, unit);
      continue;
    }

    const hotStatuses = unit.statuses.filter(
      (status) => status.kind === 'hot' && status.remainingMs > 0,
    );
    const hb = stepHeartbeat(unit, tick);
    if (!hb.triggered) continue;

    if (hb.hpRegen && hb.hpRegen.actualHeal > 0) {
      ensureUnitStat(state, unit).healingReceived += hb.hpRegen.actualHeal;
      emitEvent(state, {
        tick,
        timeMs: state.timeMs,
        type: 'HEAL',
        sourceId: null,
        targetId: unit.id,
        sourceKind: 'heartbeat',
        result: hb.hpRegen,
      });
    }

    for (const result of hb.dotResults) {
      const hpBeforeHit = unit.hp + result.actualHpLoss;
      recordDotDamage(state, unit, result, hpBeforeHit);
      if (!isUnitAlive(unit)) break;
    }

    if (!isUnitAlive(unit)) continue;

    for (let i = 0; i < hb.hotResults.length; i++) {
      const result = hb.hotResults[i];
      if (!result || result.actualHeal <= 0) continue;
      ensureUnitStat(state, unit).healingReceived += result.actualHeal;
      emitEvent(state, {
        tick,
        timeMs: state.timeMs,
        type: 'HEAL',
        sourceId: hotStatuses[i]?.sourceId ?? unit.id,
        targetId: unit.id,
        sourceKind: 'heartbeat',
        result,
      });
    }
  }
}

/** 记录心跳 DoT 伤害（统一走事件/统计/击杀召唤物清场入口）。 */
function recordDotDamage(
  state: BattleState,
  unit: BattleUnit,
  result: DamageResult,
  hpBeforeHit: number,
): void {
  recordDamageOutcome({
    state,
    target: unit,
    attackerUnitId: null,
    attackerTeamId: null,
    skillId: null,
    sourceKind: 'dot',
    isSecondary: true,
    result,
    hpBeforeHit,
    triggerSummonKill: false,
  });
}

/** 各阵营存活英雄数量（召唤物不计入胜负判定）。 */
function livingHeroTeams(state: BattleState): string[] {
  return state.teamIds.filter((teamId) =>
    state.units.some(
      (unit) =>
        !unit.isSummon && unit.teamId === teamId && isUnitAlive(unit),
    ),
  );
}

/** 胜利判定：至少一方全灭英雄则立刻结束。 */
function checkBattleEnd(state: BattleState): BattleEndDecision | null {
  if (state.teamIds.length <= 1) return null;
  const alive = livingHeroTeams(state);
  if (alive.length === state.teamIds.length) return null;
  if (alive.length >= 2) return null;
  if (alive.length === 1) {
    return { outcome: 'ELIMINATION', winnerTeamId: alive[0] ?? null };
  }
  return { outcome: 'ELIMINATION', winnerTeamId: adjudicateWinner(state) };
}

/** 统计阵营英雄总血量（剩余 / 最大）。 */
function computeTeamHeroHp(
  state: BattleState,
  teamId: string,
): { remaining: number; max: number } {
  let remaining = 0;
  let max = 0;
  for (const unit of state.units) {
    if (unit.isSummon || unit.teamId !== teamId) continue;
    max += Math.max(0, unit.maxHp);
    remaining += Math.max(0, unit.hp);
  }
  return { remaining, max };
}

/** 统计阵营总有效伤害（实际扣血量之和，含召唤物造成的伤害）。 */
function computeTeamTotalDamage(state: BattleState, teamId: string): number {
  let total = 0;
  for (const stat of Object.values(state.stats)) {
    if (stat.teamId === teamId) total += stat.damageDealt;
  }
  return total;
}

/**
 * 60s 硬超时确定性裁决：
 * 1. 剩余英雄总血量百分比高者胜；
 * 2. 平手则总有效伤害高者胜；
 * 3. 仍平手则阵营 ID 字典序较小者胜。
 */
function adjudicateWinner(state: BattleState): string | null {
  let best: string | null = null;
  let bestPct = Number.NEGATIVE_INFINITY;
  let bestDamage = Number.NEGATIVE_INFINITY;

  for (const teamId of state.teamIds) {
    const { remaining, max } = computeTeamHeroHp(state, teamId);
    const pct = max > 0 ? remaining / max : 0;
    const damage = computeTeamTotalDamage(state, teamId);

    if (
      best === null ||
      pct > bestPct ||
      (pct === bestPct && damage > bestDamage) ||
      (pct === bestPct && damage === bestDamage && teamId < best)
    ) {
      best = teamId;
      bestPct = pct;
      bestDamage = damage;
    }
  }

  return best;
}

/** 汇总对局统计（始终开启，不随 recordEvents 关闭）。 */
function buildStats(state: BattleState): BattleStats {
  const perUnit: Record<string, BattleUnitStatSummary> = {};
  let totalDamageDealt = 0;
  let totalHealingDone = 0;
  let totalShieldAbsorbed = 0;
  let totalKills = 0;

  for (const unit of state.units) {
    const acc = ensureUnitStat(state, unit);
    perUnit[unit.id] = {
      unitId: acc.unitId,
      teamId: acc.teamId,
      isSummon: acc.isSummon,
      damageDealt: acc.damageDealt,
      damageTaken: acc.damageTaken,
      healingDone: acc.healingDone,
      healingReceived: acc.healingReceived,
      shieldAbsorbed: acc.shieldAbsorbed,
      kills: acc.kills,
      deaths: acc.deaths,
    };
    totalDamageDealt += acc.damageDealt;
    totalHealingDone += acc.healingDone;
    totalShieldAbsorbed += acc.shieldAbsorbed;
    totalKills += acc.kills;
  }

  const perTeam: Record<string, BattleTeamSummary> = {};
  for (const teamId of state.teamIds) {
    let damageDealt = 0;
    let healingDone = 0;
    let kills = 0;
    for (const stat of Object.values(perUnit)) {
      if (stat.teamId !== teamId) continue;
      damageDealt += stat.damageDealt;
      healingDone += stat.healingDone;
      kills += stat.kills;
    }
    const { remaining, max } = computeTeamHeroHp(state, teamId);
    perTeam[teamId] = {
      teamId,
      damageDealt,
      healingDone,
      kills,
      remainingHeroHp: remaining,
      totalHeroMaxHp: max,
      remainingHeroHpPct: max > 0 ? remaining / max : 0,
    };
  }

  return {
    totalDamageDealt,
    totalHealingDone,
    totalShieldAbsorbed,
    totalKills,
    perUnit,
    perTeam,
  };
}

/** 构造终局单位快照。 */
function buildUnitSnapshot(unit: BattleUnit): BattleUnitSnapshot {
  return {
    id: unit.id,
    teamId: unit.teamId,
    isSummon: unit.isSummon,
    ownerId: unit.ownerId,
    hp: unit.hp,
    maxHp: unit.maxHp,
    effectiveMaxHp: computeEffectiveMaxHp(unit.maxHp, unit.trauma),
    shield: unit.shield,
    trauma: unit.trauma,
    energy: unit.energy,
    maxEnergy: unit.maxEnergy,
    actionState: unit.actionState,
    alive: isUnitAlive(unit),
    despawned: unit.despawned,
    x: unit.x,
    y: unit.y,
    z: unit.z,
    radius: unit.radius,
    mass: unit.mass,
    cooldowns: { ...unit.cooldowns },
    gcdRemainingMs: unit.gcdRemainingMs,
    statuses: unit.statuses.map((status) => ({
      id: status.id,
      kind: status.kind,
      remainingMs: status.remainingMs,
    })),
  };
}

/** 发射 BATTLE_END 事件并标记结束。 */
function finishBattle(
  state: BattleState,
  outcome: BattleOutcome,
  winnerTeamId: string | null,
  elapsedTicks: number,
): void {
  state.ended = true;
  emitEvent(state, {
    tick: state.tick,
    timeMs: state.timeMs,
    type: 'BATTLE_END',
    outcome,
    winnerTeamId,
    elapsedTicks,
    elapsedMs: elapsedTicks * TICK_MS,
  });
}

/**
 * 无头主循环：固定 50ms 步长（20Hz），硬上限 1200 ticks（60s）。
 *
 * 单 Tick 确定性执行顺序：
 * 决策钩子 → tickStatuses → stepActionState(含 ACTIVE 技能生效)
 * → 移动/伪Z轴/软挤开/钳位 → stepProjectiles/stepGroundZones/stepPickups
 * → 500ms 心跳(英雄+召唤物衰减) → 死亡清算(含本体亡清召唤)与胜负判定。
 */
export function runBattle(config: BattleConfig): BattleResult {
  const arena = cloneArena(config.arena);
  const recordEvents = config.recordEvents === true;
  const state: BattleState = {
    tick: 0,
    timeMs: 0,
    elapsedSec: 0,
    prng: createMulberry32(config.seed),
    arena,
    units: [],
    projectiles: [],
    zones: [],
    pickups: [],
    events: recordEvents ? [] : null,
    teamIds: [],
    nextEntitySeq: 0,
    stats: {},
    ended: false,
  };

  // 初始阵容
  for (const setup of config.units) {
    const unit = createBattleUnit(setup, 0, arena);
    state.units.push(unit);
    ensureUnitStat(state, unit);
    if (!state.teamIds.includes(unit.teamId)) {
      state.teamIds.push(unit.teamId);
    }
  }

  // 初始拾取物（Tick 0 发射 PICKUP_SPAWN）
  for (const setup of config.pickups ?? []) {
    const pickup = createPickup(setup, state);
    state.pickups.push(pickup);
    emitEvent(state, {
      tick: state.tick,
      timeMs: state.timeMs,
      type: 'PICKUP_SPAWN',
      pickupId: pickup.id,
      kind: pickup.kind,
      x: pickup.x,
      y: pickup.y,
      amount: pickup.amount,
      maxLifetimeMs: pickup.maxLifetimeMs,
    });
  }

  let outcome: BattleOutcome = 'TIMEOUT';
  let winnerTeamId: string | null = null;
  let elapsedTicks = 0;

  for (let tick = 0; tick < MAX_TICKS; tick++) {
    state.tick = tick;
    state.timeMs = tick * TICK_MS;
    state.elapsedSec = tick * BALANCE.time.dtSec;

    // 1. 决策钩子
    const justStartedCast = new Set<string>();
    if (config.decisionProvider) {
      const context = buildDecisionContext(state);
      const commands = config.decisionProvider.decide(context);
      applyCommands(state, commands, justStartedCast);
    }

    // 2. tickStatuses（记录到期事件）
    for (const unit of state.units) {
      if (!isUnitAlive(unit)) continue;
      const kindsById = new Map<string, StatusKind>();
      for (const status of unit.statuses) {
        kindsById.set(status.id, status.kind);
      }
      const statusResult = tickStatuses(unit, TICK_MS);
      for (const expiredId of statusResult.expiredIds) {
        emitEvent(state, {
          tick,
          timeMs: state.timeMs,
          type: 'STATUS_EXPIRE',
          targetId: unit.id,
          statusId: expiredId,
          kind: kindsById.get(expiredId) ?? null,
        });
      }
    }

    // 3. stepActionState（含 ACTIVE 判定帧技能生效）
    for (const unit of state.units) {
      if (!isUnitAlive(unit)) continue;
      if (justStartedCast.has(unit.id)) continue;
      const step = stepActionState(unit, TICK_MS);
      if (step.activated && step.activatedSkillId !== null) {
        const skill = unit.skills.find(
          (entry) => entry.id === step.activatedSkillId,
        );
        emitEvent(state, {
          tick,
          timeMs: state.timeMs,
          type: 'CAST_ACTIVATE',
          casterId: unit.id,
          skillId: step.activatedSkillId,
        });
        if (skill && isUnitAlive(unit)) {
          activateSkill(state, unit, skill);
        }
      }
    }

    // 4. 移动 / 伪 Z 轴 / 软挤开 / 钳位
    applyMovement(state);
    applyVerticalPhysics(state);
    applySoftSeparation(state);
    clampAllUnits(state);

    // 5. 战场实体步进
    stepProjectiles(state);
    stepGroundZones(state);
    stepPickups(state);

    // 6. 500ms 心跳（英雄 + 召唤物衰减）
    processHeartbeat(state);

    // 7. 死亡清算（含本体亡清召唤）与胜负判定
    settleUnitDeaths(state);

    const ended = checkBattleEnd(state);
    if (ended) {
      outcome = ended.outcome;
      winnerTeamId = ended.winnerTeamId;
      elapsedTicks = tick + 1;
      finishBattle(state, outcome, winnerTeamId, elapsedTicks);
      break;
    }

    if (tick === MAX_TICKS - 1) {
      outcome = 'TIMEOUT';
      winnerTeamId = adjudicateWinner(state);
      elapsedTicks = tick + 1;
      finishBattle(state, outcome, winnerTeamId, elapsedTicks);
      break;
    }
  }

  return {
    seed: config.seed,
    winnerTeamId,
    outcome,
    elapsedTicks,
    elapsedMs: elapsedTicks * TICK_MS,
    stats: buildStats(state),
    finalUnits: state.units.map(buildUnitSnapshot),
    events: state.events ?? [],
  };
}
