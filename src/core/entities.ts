import { BALANCE } from '../config/balance';
import { applyStatus, applyHardControl, cleanseDebuffs } from './status';
import { resolveDamage, resolveHeal } from './damage';
import {
  AIRBORNE_PASS_Z,
  applyKnockback,
  clampToArena,
} from './physics';
import { deriveStats, INITIAL_DR_STATE, computeSuddenDeath, roundTo50 } from './stats';
import type { StatusInput, HardControlResult, StatusKind } from '../types/action';
import type {
  CombatantSlice,
  DamageResult,
  DerivedStats,
  Prng,
} from '../types/combat';
import type {
  BattleUnit,
  DecisionContext,
  GroundZone,
  Pickup,
  PickupKind,
  Projectile,
  SkillDamageConfig,
  SkillDef,
  SkillHardControlConfig,
  SkillEffect,
  SummonSpec,
} from '../types/entities';
import type {
  BattleEvent,
  DamageSourceKind,
  HealSourceKind,
  SummonDespawnReason,
} from '../types/events';
import type { ArenaConfig, Vec2 } from '../types/spatial';

/** 单个单位的可变统计累加器（最终由 engine 汇总为 BattleStats）。 */
export interface UnitStatAccumulator {
  unitId: string;
  teamId: string;
  isSummon: boolean;
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  healingReceived: number;
  shieldAbsorbed: number;
  kills: number;
  deaths: number;
}

/** 无头主循环共享的可变仿真状态。 */
export interface BattleState {
  tick: number;
  timeMs: number;
  elapsedSec: number;
  prng: Prng;
  arena: ArenaConfig;
  units: BattleUnit[];
  projectiles: Projectile[];
  zones: GroundZone[];
  pickups: Pickup[];
  /** null 表示关闭事件录制（千场风洞省内存）。 */
  events: BattleEvent[] | null;
  /** 所有参战阵营 ID（按初始出现顺序）。 */
  teamIds: string[];
  nextEntitySeq: number;
  stats: Record<string, UnitStatAccumulator>;
  ended: boolean;
}

/** 固定 0.5 PRNG：用于无随机的二次溅射伤害（方差 = 1.0，普通命中）。 */
const FIXED_HALF_PRNG: Prng = { next: () => 0.5 };

/** 合成攻击者：无暴击、破盾倍率 1（护盾 1:1 吸收）、无吸血/反伤。 */
const SYNTHETIC_ATTACKER: CombatantSlice = {
  hp: 1,
  maxHp: 1,
  shield: 0,
  trauma: 0,
  energy: 0,
  pDef: 0,
  mDef: 0,
  shieldBreakMult: 1,
  dodgeRate: 0,
  critRate: 0,
  lifestealRate: 0,
  thornsRate: 0,
  healShieldMult: 1,
  blocking: false,
  invulnerable: false,
};

/** 是否仍在场存活（未被驱逐/未死亡且 hp > 0）。 */
export function isUnitAlive(unit: BattleUnit): boolean {
  return !unit.despawned && unit.hp > 0 && unit.actionState !== 'DEAD';
}

/**
 * 应用开局常驻质变被动（由单位首次入账初始化时调用，标记 passiveApplied 保证仅一次）。
 * 支持召唤上限 / 吸血 / 反伤 / 暴击 / 急速 / 治疗护盾倍率 / 攻击力 / 移速加成。
 */
export function applyInitialPassives(unit: BattleUnit): void {
  if (unit.passiveApplied) return;
  unit.passiveApplied = true;

  for (const skill of unit.skills) {
    if (skill.effect.kind !== 'passive') continue;
    const passive = skill.effect;
    if (passive.summonCapBonus !== undefined) {
      unit.summonCap = Math.max(0, unit.summonCap + passive.summonCapBonus);
    }
    if (passive.lifestealRateBonus !== undefined) {
      unit.lifestealRate = Math.max(0, unit.lifestealRate + passive.lifestealRateBonus);
    }
    if (passive.thornsRateBonus !== undefined) {
      unit.thornsRate = Math.max(0, unit.thornsRate + passive.thornsRateBonus);
    }
    if (passive.critRateBonus !== undefined) {
      const agiCfg = BALANCE.stats.agi;
      unit.critRate = Math.min(
        agiCfg.critRateMax,
        Math.max(agiCfg.critRateMin, unit.critRate + passive.critRateBonus),
      );
    }
    if (passive.hasteBonus !== undefined) {
      unit.derived.haste = Math.max(0, unit.derived.haste + passive.hasteBonus);
    }
    if (passive.healShieldMultBonus !== undefined) {
      unit.derived.healShieldMult = Math.max(
        0,
        unit.derived.healShieldMult + passive.healShieldMultBonus,
      );
    }
    if (passive.physAtkBonus !== undefined) {
      unit.derived.physAtk = Math.max(0, unit.derived.physAtk + passive.physAtkBonus);
    }
    if (passive.magicAtkBonus !== undefined) {
      unit.derived.magicAtk = Math.max(0, unit.derived.magicAtk + passive.magicAtkBonus);
    }
    if (passive.moveSpeedBonus !== undefined) {
      unit.derived.moveSpeed = Math.max(
        0,
        unit.derived.moveSpeed + passive.moveSpeedBonus,
      );
    }
  }
}

/** 发射事件（录制关闭时静默忽略）。 */
export function emitEvent(state: BattleState, event: BattleEvent): void {
  if (state.events) state.events.push(event);
}

/** 生成确定性实体 id。 */
export function nextEntityId(state: BattleState, prefix: string): string {
  state.nextEntitySeq += 1;
  return `${prefix}-${state.nextEntitySeq}`;
}

/** 按 id 查找单位。 */
export function findUnit(state: BattleState, unitId: string): BattleUnit | undefined {
  return state.units.find((unit) => unit.id === unitId);
}

/** 确保单位统计槽存在并返回。 */
export function ensureUnitStat(
  state: BattleState,
  unit: BattleUnit,
): UnitStatAccumulator {
  // runBattle 初始化对每个初始单位调用本函数：在此顺带应用一次开局常驻被动。
  applyInitialPassives(unit);
  let stat = state.stats[unit.id];
  if (!stat) {
    stat = {
      unitId: unit.id,
      teamId: unit.teamId,
      isSummon: unit.isSummon,
      damageDealt: 0,
      damageTaken: 0,
      healingDone: 0,
      healingReceived: 0,
      shieldAbsorbed: 0,
      kills: 0,
      deaths: 0,
    };
    state.stats[unit.id] = stat;
  }
  return stat;
}

/** 构造只读事件时间戳基础字段。 */
function eventBase(state: BattleState): { tick: number; timeMs: number } {
  return { tick: state.tick, timeMs: state.timeMs };
}

function distanceBetween(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 为状态输入补齐 sourceId（不覆盖显式值）。 */
function withSource(status: StatusInput, sourceId: string | null): StatusInput {
  if (sourceId === null || status.sourceId !== undefined) return status;
  return { ...status, sourceId } as StatusInput;
}

/** 施加状态并发射 STATUS_APPLY 事件。 */
function applyStatusWithEvent(
  state: BattleState,
  target: BattleUnit,
  input: StatusInput,
  sourceId: string | null,
  casterBuffDurationMult: number,
): void {
  const statusInput = withSource(input, sourceId);
  const status = applyStatus(target, statusInput, {
    casterBuffDurationMult,
  });
  emitEvent(state, {
    ...eventBase(state),
    type: 'STATUS_APPLY',
    targetId: target.id,
    sourceId: statusInput.sourceId ?? sourceId,
    statusId: status.id,
    kind: status.kind,
    durationMs: status.durationMs,
  });
}

/** 发射硬控结算附带的事件（打断 / 霸体 / 眩晕）。 */
function emitHardControlEvents(
  state: BattleState,
  target: BattleUnit,
  hc: HardControlResult,
  sourceId: string | null,
): void {
  if (hc.interrupt && hc.interrupt.interrupted && hc.interrupt.skillId !== null) {
    emitEvent(state, {
      ...eventBase(state),
      type: 'CAST_INTERRUPT',
      casterId: target.id,
      skillId: hc.interrupt.skillId,
      energyPenalty: hc.interrupt.energyPenalty,
      cooldownPenaltyMs: hc.interrupt.cooldownPenaltyMs,
    });
  }

  if (hc.triggeredImmunity) {
    emitEvent(state, {
      ...eventBase(state),
      type: 'STATUS_APPLY',
      targetId: target.id,
      sourceId,
      statusId: 'unstoppable',
      kind: 'unstoppable',
      durationMs: BALANCE.dr.immunityDurationMs,
    });
  }

  if (hc.applied) {
    emitEvent(state, {
      ...eventBase(state),
      type: 'STATUS_APPLY',
      targetId: target.id,
      sourceId,
      statusId: 'stun',
      kind: 'stun',
      durationMs: hc.appliedDurationMs,
    });
  }
}

/** 统计记入伤害结果（有效伤害 = actualHpLoss；护盾吸收 = shieldLoss）。 */
function creditDamageStats(
  state: BattleState,
  attackerUnitId: string | null,
  target: BattleUnit,
  result: DamageResult,
): void {
  const targetStat = ensureUnitStat(state, target);
  targetStat.damageTaken += result.actualHpLoss;
  targetStat.shieldAbsorbed += result.shieldLoss;

  if (attackerUnitId !== null) {
    const attacker = findUnit(state, attackerUnitId);
    if (attacker) {
      const attackerStat = ensureUnitStat(state, attacker);
      attackerStat.damageDealt += result.actualHpLoss;
    }
  }
}

/** 标记召唤物离场（不发射 UNIT_DEATH，仅 SUMMON_DESPAWN）。 */
function despawnSummon(
  state: BattleState,
  summon: BattleUnit,
  reason: SummonDespawnReason,
): void {
  if (summon.despawned) return;
  summon.despawned = true;
  summon.hp = 0;
  summon.actionState = 'DEAD';
  summon.currentCast = null;
  emitEvent(state, {
    ...eventBase(state),
    type: 'SUMMON_DESPAWN',
    summonId: summon.id,
    ownerId: summon.ownerId ?? '',
    reason,
  });
}

/**
 * 召唤主阵亡清场：销毁名下全部存活召唤物并发 SUMMON_DESPAWN。
 */
export function despawnSummonsOfOwner(
  state: BattleState,
  ownerId: string,
  reason: SummonDespawnReason = 'OWNER_DEAD',
): void {
  for (const unit of state.units) {
    if (!unit.isSummon || unit.ownerId !== ownerId) continue;
    if (unit.despawned || unit.hp <= 0) continue;
    despawnSummon(state, unit, reason);
  }
}

/** 单位死亡统一处理：置终态、发 UNIT_DEATH、处理召唤物清场与死亡统计。 */
function markUnitDead(
  state: BattleState,
  unit: BattleUnit,
  killerId: string | null,
  skillId: string | null,
  despawnReason: SummonDespawnReason,
): void {
  if (unit.deathHandled) return;
  unit.deathHandled = true;
  unit.hp = 0;
  unit.actionState = 'DEAD';
  unit.currentCast = null;

  const stat = ensureUnitStat(state, unit);
  stat.deaths += 1;

  if (killerId !== null) {
    const killer = findUnit(state, killerId);
    if (killer) {
      const killerStat = ensureUnitStat(state, killer);
      killerStat.kills += 1;
    }
  }

  emitEvent(state, {
    ...eventBase(state),
    type: 'UNIT_DEATH',
    unitId: unit.id,
    teamId: unit.teamId,
    isSummon: unit.isSummon,
    ownerId: unit.ownerId,
    killerId,
    skillId,
  });

  if (unit.isSummon) {
    despawnSummon(state, unit, despawnReason);
  } else {
    despawnSummonsOfOwner(state, unit.id, 'OWNER_DEAD');
  }
}

/**
 * 死亡清算：将所有 hp <= 0 但尚未处理死亡的在场单位置为终态
 * （发射 UNIT_DEATH，英雄阵亡时清理名下全部召唤物）。
 */
export function settleUnitDeaths(state: BattleState): void {
  for (const unit of state.units) {
    if (unit.despawned || unit.deathHandled) continue;
    if (unit.hp <= 0) {
      markUnitDead(state, unit, null, null, 'DECAY');
    }
  }
}

/** 记录一次已结算伤害：发射事件、累计统计，并在击杀时触发死亡/召唤物溢出。 */
export interface RecordDamageInput {
  state: BattleState;
  target: BattleUnit;
  attackerUnitId: string | null;
  attackerTeamId: string | null;
  skillId: string | null;
  sourceKind: DamageSourceKind;
  isSecondary: boolean;
  result: DamageResult;
  /** 本次伤害命中前的目标生命值（用于召唤物溢出 = postMitDmg - hpBeforeHit）。 */
  hpBeforeHit: number;
  /** 是否允许触发召唤物击杀溢出/返 CD（仅主伤害）。 */
  triggerSummonKill: boolean;
}

export function recordDamageOutcome(input: RecordDamageInput): void {
  const {
    state,
    target,
    attackerUnitId,
    attackerTeamId,
    skillId,
    sourceKind,
    isSecondary,
    result,
    hpBeforeHit,
    triggerSummonKill,
  } = input;

  emitEvent(state, {
    ...eventBase(state),
    type: 'DAMAGE',
    sourceId: attackerUnitId,
    sourceTeamId: attackerTeamId,
    skillId,
    sourceKind,
    isSecondary,
    targetId: target.id,
    result,
  });

  creditDamageStats(state, attackerUnitId, target, result);

  if (!result.killed && target.hp > 0) return;

  markUnitDead(state, target, attackerUnitId, skillId, 'KILLED');

  if (target.isSummon && triggerSummonKill && attackerUnitId !== null) {
    handleSummonKilled({
      state,
      victim: target,
      killerUnitId: attackerUnitId,
      skillId,
      hpBeforeHit,
      postMitDmg: result.postMitDmg,
    });
  }
}

/** 通用伤害结算入口：调用 7 步管线后交由 recordDamageOutcome 统一处理。 */
interface ApplyDamageParams {
  state: BattleState;
  attacker: CombatantSlice;
  attackerUnitId: string | null;
  attackerTeamId: string | null;
  skillId: string | null;
  sourceKind: DamageSourceKind;
  target: BattleUnit;
  baseDmg: number;
  scalingStat: number;
  ratio: number;
  school: SkillDamageConfig['school'];
  dodgeable: boolean;
  isSecondary?: boolean;
  triggerSummonKill?: boolean;
  prngOverride?: Prng;
}

function applyDamageToTarget(params: ApplyDamageParams): DamageResult {
  const {
    state,
    attacker,
    attackerUnitId,
    attackerTeamId,
    skillId,
    sourceKind,
    target,
    isSecondary = false,
    triggerSummonKill = false,
    prngOverride,
  } = params;

  const hpBeforeHit = target.hp;
  const result = resolveDamage({
    attacker,
    target,
    prng: prngOverride ?? state.prng,
    baseDmg: params.baseDmg,
    scalingStat: params.scalingStat,
    ratio: params.ratio,
    school: params.school,
    dodgeable: params.dodgeable,
    elapsedSec: state.elapsedSec,
    isSecondary,
  });

  recordDamageOutcome({
    state,
    target,
    attackerUnitId,
    attackerTeamId,
    skillId,
    sourceKind,
    isSecondary,
    result,
    hpBeforeHit,
    triggerSummonKill,
  });

  return result;
}

/** 解析技能伤害配置中的 scalingStat 取值。 */
function resolveScalingStat(caster: BattleUnit, damage: SkillDamageConfig): number {
  if (damage.scaling === 'physAtk') return caster.derived.physAtk;
  if (damage.scaling === 'magicAtk') return caster.derived.magicAtk;
  return 0;
}

/** 斩杀倍率：目标当前血量百分比严格低于阈值时返回放大倍率，否则 1。 */
function resolveExecuteMultiplier(
  damage: SkillDamageConfig,
  target: BattleUnit,
): number {
  const execute = damage.execute;
  if (!execute) return 1;
  const threshold = Math.min(1, Math.max(0, execute.thresholdPct));
  const multiplier = Math.max(0, execute.multiplier);
  const ratio = target.hp / Math.max(1, target.maxHp);
  return ratio < threshold ? multiplier : 1;
}

/** 用技能伤害配置对目标结算一次主伤害（含可选残血斩杀加成）。 */
function applySkillDamage(
  state: BattleState,
  caster: BattleUnit,
  target: BattleUnit,
  skillId: string,
  sourceKind: DamageSourceKind,
  damage: SkillDamageConfig,
): DamageResult {
  const executeMult = resolveExecuteMultiplier(damage, target);
  return applyDamageToTarget({
    state,
    attacker: caster,
    attackerUnitId: caster.id,
    attackerTeamId: caster.teamId,
    skillId,
    sourceKind,
    target,
    baseDmg: damage.baseDmg * executeMult,
    scalingStat: resolveScalingStat(caster, damage) * executeMult,
    ratio: damage.ratio,
    school: damage.school,
    dodgeable: damage.dodgeable,
    isSecondary: false,
    triggerSummonKill: true,
  });
}

/** 对目标施加技能硬控（走 statusResist 与连控 DR）并发射事件。 */
function applySkillHardControl(
  state: BattleState,
  caster: BattleUnit,
  target: BattleUnit,
  skillId: string | null,
  hardControl: SkillHardControlConfig,
): void {
  const hc = applyHardControl(target, {
    nowMs: state.timeMs,
    baseDurationMs: hardControl.durationMs,
  });
  emitHardControlEvents(state, target, hc, caster.id);
  void skillId;
}

/** 对目标施加一组技能状态。 */
function applySkillStatuses(
  state: BattleState,
  caster: BattleUnit | null,
  target: BattleUnit,
  statuses: readonly StatusInput[],
): void {
  const sourceId = caster?.id ?? null;
  const buffMult = caster ? caster.derived.buffDurationMult : 1;
  const healMult = caster ? caster.derived.healShieldMult : 1;
  for (const status of statuses) {
    // HoT 施加瞬间按施法者 healShieldMult 预乘快照，心跳内不再重复乘倍率。
    const resolved: StatusInput =
      status.kind === 'hot'
        ? {
            ...status,
            healPerHeartbeat: Math.round(
              Math.max(0, status.healPerHeartbeat) * healMult,
            ),
          }
        : status;
    applyStatusWithEvent(state, target, resolved, sourceId, buffMult);
  }
}

/** 单个命中目标的结算包（伤害/击退/硬控/状态）。 */
interface HitEffectBundle {
  damage?: SkillDamageConfig;
  knockback?: { distance: number };
  hardControl?: SkillHardControlConfig;
  statuses?: readonly StatusInput[];
}

/** 统一按“伤害 → 击退 → 硬控 → 状态”顺序结算单个命中目标。 */
function applyHitEffects(
  state: BattleState,
  caster: BattleUnit,
  target: BattleUnit,
  skillId: string,
  effects: HitEffectBundle,
): void {
  if (!isUnitAlive(target)) return;
  if (effects.damage) {
    applySkillDamage(state, caster, target, skillId, 'skill', effects.damage);
  }
  if (!isUnitAlive(target)) return;
  if (effects.knockback) {
    performKnockback(state, caster, target, skillId, effects.knockback.distance);
  }
  if (!isUnitAlive(target)) return;
  if (effects.hardControl) {
    applySkillHardControl(state, caster, target, skillId, effects.hardControl);
  }
  if (isUnitAlive(target) && effects.statuses && effects.statuses.length > 0) {
    applySkillStatuses(state, caster, target, effects.statuses);
  }
}

/** 按距离升序（平手按 id 字典序）筛选施法者范围内敌方。 */
function collectEnemiesInRange(
  state: BattleState,
  caster: BattleUnit,
  range: number,
): BattleUnit[] {
  return state.units
    .filter(
      (unit) =>
        isUnitAlive(unit) &&
        unit.teamId !== caster.teamId &&
        distanceBetween(caster, unit) <= range,
    )
    .sort((a, b) => {
      const da = distanceBetween(caster, a);
      const db = distanceBetween(caster, b);
      if (da !== db) return da - db;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/** 寻找朝向目标的方向；坐标完全重合时退回施法者朝向/默认 +x。 */
function directionTo(from: BattleUnit, to: BattleUnit): Vec2 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len > 0) return { x: dx / len, y: dy / len };
  const moveLen = Math.hypot(from.moveDir.x, from.moveDir.y);
  if (moveLen > 0) {
    return { x: from.moveDir.x / moveLen, y: from.moveDir.y / moveLen };
  }
  return { x: 1, y: 0 };
}

/** 最近敌方单位（按距离升序，平手按 id 字典序）。 */
function findNearestEnemy(
  state: BattleState,
  caster: BattleUnit,
  maxRange = Number.POSITIVE_INFINITY,
): BattleUnit | null {
  let best: BattleUnit | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;
    if (unit.teamId === caster.teamId) continue;
    const dist = distanceBetween(caster, unit);
    if (dist > maxRange) continue;
    if (
      best === null ||
      dist < bestDist ||
      (dist === bestDist && unit.id < best.id)
    ) {
      best = unit;
      bestDist = dist;
    }
  }
  return best;
}

/** 自身或最低血量百分比友方（含自身，平手按 id 字典序）。 */
function resolveAllyTarget(
  state: BattleState,
  caster: BattleUnit,
  mode: 'self' | 'lowest-ally',
): BattleUnit | null {
  if (mode === 'self') return isUnitAlive(caster) ? caster : null;

  let best: BattleUnit | null = null;
  let bestPct = Number.POSITIVE_INFINITY;
  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;
    if (unit.teamId !== caster.teamId) continue;
    const maxHp = Math.max(1, unit.maxHp);
    const pct = unit.hp / maxHp;
    if (
      best === null ||
      pct < bestPct ||
      (pct === bestPct && unit.id < best.id)
    ) {
      best = unit;
      bestPct = pct;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* 召唤物系统                                                          */
/* ------------------------------------------------------------------ */

/** 召唤物内置近战普攻：0 耗能、短 CD，伤害吃召唤主 magicAtk 适度系数。 */
interface SummonBasicSkillDef extends SkillDef {
  readonly slot: 'BASIC';
  readonly intents: readonly ['SUSTAIN'];
}

const SUMMON_BASIC_SKILL: SummonBasicSkillDef = {
  id: 'summon_basic_strike',
  slot: 'BASIC',
  intents: ['SUSTAIN'],
  windupMs: 0,
  recoveryMs: 100,
  energyCost: 0,
  cooldownMs: 1000,
  effect: {
    kind: 'melee',
    range: 55,
    damage: {
      baseDmg: 18,
      scaling: 'magicAtk',
      ratio: 0.26,
      school: 'physical',
      dodgeable: true,
    },
  },
};

/** 构造一只召唤物运行态单位（极低质量 0.2、半径 12px）。 */
function buildSummonUnit(
  state: BattleState,
  owner: BattleUnit,
  spec: SummonSpec,
  id: string,
  x: number,
  y: number,
): BattleUnit {
  const summonRadius = BALANCE.spatial.summonRadius;
  const summonMass = BALANCE.summon.mass;
  const baseDerived = deriveStats({ con: 0, str: 0, agi: 0, int: 0, spi: 0 });
  const maxHp = Math.max(1, spec.maxHp);

  const derived: DerivedStats = {
    ...baseDerived,
    maxHp,
    mass: summonMass,
    hpRegenPerSec: 0,
    energyRegenPerSec: 0,
    moveSpeed: spec.moveSpeed ?? 0,
    // 召唤物普攻按召唤主当前魔攻结算（适度系数写在技能 ratio 中）。
    magicAtk: Math.max(0, owner.derived.magicAtk),
  };

  const summon: BattleUnit = {
    id,
    teamId: owner.teamId,
    isSummon: true,
    ownerId: owner.id,
    summonCap: BALANCE.summon.maxCount,
    moveDir: { x: 0, y: 0 },
    skills: [SUMMON_BASIC_SKILL],
    spawnTick: state.tick,
    despawned: false,
    deathHandled: false,

    hp: maxHp,
    maxHp,
    shield: 0,
    trauma: 0,
    energy: 0,
    pDef: spec.pDef ?? 0,
    mDef: spec.mDef ?? 0,
    shieldBreakMult: 1,
    dodgeRate: 0,
    critRate: 0,
    lifestealRate: 0,
    thornsRate: 0,
    healShieldMult: 1,
    blocking: false,
    invulnerable: false,

    actionState: 'IDLE',
    currentCast: null,
    cooldowns: {},
    charges: {},
    gcdRemainingMs: 0,
    statuses: [],
    drState: INITIAL_DR_STATE,
    maxEnergy: 0,
    derived,

    x,
    y,
    radius: summonRadius,
    mass: summonMass,
    z: 0,
    vz: 0,
  };

  clampToArena(summon, state.arena);
  return summon;
}

/** 召唤一只召唤物：处理人口上限 FIFO 驱逐、事件发射与统计初始化。 */
export interface SpawnSummonParams {
  state: BattleState;
  owner: BattleUnit;
  spec: SummonSpec;
  x: number;
  y: number;
}

export function spawnSummon(params: SpawnSummonParams): BattleUnit {
  const { state, owner, spec } = params;
  const cap = Math.max(1, owner.summonCap);

  const summonId = nextEntityId(state, 'summon');

  // FIFO：按 units 顺序（即召唤先后）驱逐最早召唤的存活召唤物
  for (;;) {
    const aliveSummons = state.units.filter(
      (unit) => unit.isSummon && unit.ownerId === owner.id && isUnitAlive(unit),
    );
    if (aliveSummons.length < cap) break;
    const earliest = aliveSummons[0];
    if (!earliest) break;
    despawnSummon(state, earliest, 'CAP_EVICTED');
  }

  const summon = buildSummonUnit(state, owner, spec, summonId, params.x, params.y);
  state.units.push(summon);
  ensureUnitStat(state, summon);

  emitEvent(state, {
    ...eventBase(state),
    type: 'SUMMON_SPAWN',
    summonId: summon.id,
    ownerId: owner.id,
    teamId: owner.teamId,
    x: summon.x,
    y: summon.y,
    hp: summon.hp,
    maxHp: summon.maxHp,
    cap,
  });

  return summon;
}

/** 500ms 心跳：召唤物直接扣 2.5% maxHp（不触发创伤/受击涨怒），归零销毁。 */
export function stepSummonDecay(state: BattleState, summon: BattleUnit): void {
  if (!summon.isSummon || !isUnitAlive(summon)) return;

  const loss = Math.round(summon.maxHp * BALANCE.summon.heartbeatHpLossRatio);
  const nextHp = Math.max(0, summon.hp - loss);
  const actualLoss = summon.hp - nextHp;
  summon.hp = nextHp;

  emitEvent(state, {
    ...eventBase(state),
    type: 'SUMMON_DECAY',
    summonId: summon.id,
    ownerId: summon.ownerId ?? '',
    amount: actualLoss,
    hpAfter: nextHp,
  });

  if (nextHp <= 0) {
    markUnitDead(state, summon, null, null, 'DECAY');
  }
}

/** 寻找召唤物溢出伤害的目标：150px 内敌方优先召唤主，其次最近敌方。 */
function findSummonOverflowTarget(
  state: BattleState,
  victim: BattleUnit,
  killerTeamId: string,
): BattleUnit | null {
  const radius = BALANCE.summon.overflowRadius;

  // 优先召唤主（只要在 150px 内且为击杀者敌方）
  if (victim.ownerId !== null) {
    const owner = findUnit(state, victim.ownerId);
    if (
      owner &&
      isUnitAlive(owner) &&
      owner.teamId !== killerTeamId &&
      distanceBetween(owner, victim) <= radius
    ) {
      return owner;
    }
  }

  let best: BattleUnit | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const unit of state.units) {
    if (unit.id === victim.id) continue;
    if (!isUnitAlive(unit)) continue;
    if (unit.teamId === killerTeamId) continue;
    const dist = distanceBetween(unit, victim);
    if (dist > radius) continue;
    if (
      best === null ||
      dist < bestDist ||
      (dist === bestDist && unit.id < best.id)
    ) {
      best = unit;
      bestDist = dist;
    }
  }
  return best;
}

/** 击杀召唤物溢出与返 CD。 */
export interface SummonKilledInput {
  state: BattleState;
  victim: BattleUnit;
  killerUnitId: string | null;
  skillId: string | null;
  hpBeforeHit: number;
  postMitDmg: number;
}

export function handleSummonKilled(input: SummonKilledInput): void {
  const { state, victim, killerUnitId, skillId, hpBeforeHit, postMitDmg } = input;
  const overflow = postMitDmg - hpBeforeHit;
  if (!(overflow > 0)) return;
  if (killerUnitId === null) return;

  const killer = findUnit(state, killerUnitId);
  if (!killer) return;

  // 1. 溢出伤害作为 isSecondary: true 真实伤害溅射（固定 0.5 PRNG，无随机）
  const splashTarget = findSummonOverflowTarget(state, victim, killer.teamId);
  emitEvent(state, {
    ...eventBase(state),
    type: 'SUMMON_OVERFLOW',
    summonId: victim.id,
    ownerId: victim.ownerId,
    killerId: killer.id,
    killerTeamId: killer.teamId,
    skillId,
    overflow,
    splashTargetId: splashTarget?.id ?? null,
  });
  if (splashTarget) {
    applyDamageToTarget({
      state,
      attacker: SYNTHETIC_ATTACKER,
      attackerUnitId: killer.id,
      attackerTeamId: killer.teamId,
      skillId,
      sourceKind: 'splash',
      target: splashTarget,
      baseDmg: overflow,
      scalingStat: 0,
      ratio: 0,
      school: 'true',
      dodgeable: false,
      isSecondary: true,
      triggerSummonKill: false,
      prngOverride: FIXED_HALF_PRNG,
    });
  }

  // 2. 立即返还击杀者该技能剩余冷却的 30%（对齐 50ms）
  if (skillId !== null) {
    const remaining = killer.cooldowns[skillId] ?? 0;
    if (remaining > 0) {
      const refund = Math.max(
        0,
        roundTo50(remaining * BALANCE.summon.killCdRefundRatio),
      );
      killer.cooldowns[skillId] = Math.max(0, roundTo50(remaining - refund));
    }
  }
}

/* ------------------------------------------------------------------ */
/* 弹道                                                                */
/* ------------------------------------------------------------------ */

function segmentCircleHitTime(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  radius: number,
): number | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const fx = x0 - cx;
  const fy = y0 - cy;
  const r = Math.max(0, radius);
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;

  const a = dx * dx + dy * dy;
  if (a <= 0) return null;
  const b = 2 * (fx * dx + fy * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);
  if (t1 >= 0 && t1 <= 1) return t1;
  if (t2 >= 0 && t2 <= 1) return t2;
  return null;
}

function segmentHitsPillar(
  arena: ArenaConfig,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  projectileRadius: number,
): boolean {
  if (!arena.pillarsEnabled) return false;
  for (const pillar of arena.pillars) {
    if (
      segmentCircleHitTime(
        x0,
        y0,
        x1,
        y1,
        pillar.x,
        pillar.y,
        pillar.radius + projectileRadius,
      ) !== null
    ) {
      return true;
    }
  }
  return false;
}

/** 弹道步进：匀速直线飞行、边界/石柱销毁、命中结算与穿透。 */
export function stepProjectiles(state: BattleState): void {
  const dtSec = BALANCE.time.dtSec;
  const arena = state.arena;

  for (const projectile of state.projectiles) {
    if (!projectile.alive) continue;
    if (projectile.createdTick === state.tick) continue;

    const fromX = projectile.x;
    const fromY = projectile.y;
    const stepLen = projectile.speed * dtSec;
    const toX = fromX + projectile.dir.x * stepLen;
    const toY = fromY + projectile.dir.y * stepLen;

    // 触碰竞技场边界销毁（含弹道半径）
    if (
      toX - projectile.radius < 0 ||
      toX + projectile.radius > arena.width ||
      toY - projectile.radius < 0 ||
      toY + projectile.radius > arena.height
    ) {
      projectile.alive = false;
      continue;
    }

    // 触碰启用中的石柱销毁（不穿墙）
    if (segmentHitsPillar(arena, fromX, fromY, toX, toY, projectile.radius)) {
      projectile.alive = false;
      continue;
    }

    const hits: Array<{ unit: BattleUnit; t: number }> = [];
    for (const unit of state.units) {
      if (!isUnitAlive(unit)) continue;
      if (unit.teamId === projectile.teamId) continue;
      if (projectile.hitIds.includes(unit.id)) continue;
      if (unit.z >= AIRBORNE_PASS_Z) continue;
      const t = segmentCircleHitTime(
        fromX,
        fromY,
        toX,
        toY,
        unit.x,
        unit.y,
        unit.radius + projectile.radius,
      );
      if (t !== null) hits.push({ unit, t });
    }

    hits.sort((a, b) => {
      if (a.t !== b.t) return a.t - b.t;
      return a.unit.id < b.unit.id ? -1 : a.unit.id > b.unit.id ? 1 : 0;
    });

    const owner = findUnit(state, projectile.ownerId) ?? null;
    let destroyed = false;

    for (const hit of hits) {
      if (!projectile.alive || destroyed) break;
      if (!isUnitAlive(hit.unit)) continue;
      if (projectile.hitIds.includes(hit.unit.id)) continue;

      const impactX = fromX + (toX - fromX) * hit.t;
      const impactY = fromY + (toY - fromY) * hit.t;

      if (projectile.damage && owner) {
        applySkillDamage(
          state,
          owner,
          hit.unit,
          projectile.skillId,
          'projectile',
          projectile.damage,
        );
      }
      if (owner && isUnitAlive(hit.unit) && projectile.hardControl) {
        applySkillHardControl(
          state,
          owner,
          hit.unit,
          projectile.skillId,
          projectile.hardControl,
        );
      }
      if (owner && isUnitAlive(hit.unit) && projectile.statuses.length > 0) {
        applySkillStatuses(state, owner, hit.unit, projectile.statuses);
      }

      projectile.hitIds.push(hit.unit.id);
      const killed = !isUnitAlive(hit.unit);

      if (projectile.pierceCount > 0) {
        projectile.pierceCount -= 1;
      } else {
        projectile.alive = false;
        destroyed = true;
      }

      emitEvent(state, {
        ...eventBase(state),
        type: 'PROJECTILE_HIT',
        projectileId: projectile.id,
        ownerId: projectile.ownerId,
        skillId: projectile.skillId,
        targetId: hit.unit.id,
        x: impactX,
        y: impactY,
        remainingPierce: projectile.pierceCount,
        killed,
      });
    }

    if (projectile.alive) {
      projectile.x = toX;
      projectile.y = toY;
      projectile.traveled += stepLen;
      if (projectile.traveled >= projectile.maxDistance) {
        projectile.alive = false;
      }
    }
  }

  state.projectiles = state.projectiles.filter((p) => p.alive);
}

/* ------------------------------------------------------------------ */
/* 地面区域                                                            */
/* ------------------------------------------------------------------ */

function applyZoneHeal(
  state: BattleState,
  owner: BattleUnit,
  target: BattleUnit,
  rawHeal: number,
): void {
  const sudden = computeSuddenDeath(state.elapsedSec);
  const result = resolveHeal({
    target,
    rawHeal,
    healShieldMult: owner.derived.healShieldMult,
    suddenDeathHealMult: sudden.suddenDeathHealMult,
  });
  const ownerStat = ensureUnitStat(state, owner);
  const targetStat = ensureUnitStat(state, target);
  ownerStat.healingDone += result.actualHeal;
  targetStat.healingReceived += result.actualHeal;

  emitEvent(state, {
    ...eventBase(state),
    type: 'HEAL',
    sourceId: owner.id,
    targetId: target.id,
    sourceKind: 'zone',
    result,
  });
}

function applyZoneTick(
  state: BattleState,
  zone: GroundZone,
): string[] {
  const owner = findUnit(state, zone.ownerId) ?? null;
  const affectedIds: string[] = [];

  for (const unit of state.units) {
    if (!isUnitAlive(unit)) continue;
    const matchesSide =
      zone.targetSide === 'enemy'
        ? unit.teamId !== zone.teamId
        : unit.teamId === zone.teamId;
    if (!matchesSide) continue;
    if (distanceBetween(zone, unit) > zone.radius) continue;

    affectedIds.push(unit.id);

    if (zone.damage && owner) {
      applySkillDamage(state, owner, unit, zone.skillId, 'zone', zone.damage);
    }
    if (
      zone.healAmount !== null &&
      zone.healAmount > 0 &&
      owner &&
      isUnitAlive(unit)
    ) {
      applyZoneHeal(state, owner, unit, zone.healAmount);
    }
    if (owner && isUnitAlive(unit) && zone.hardControl) {
      applySkillHardControl(state, owner, unit, zone.skillId, zone.hardControl);
    }
    if (owner && isUnitAlive(unit) && zone.statuses.length > 0) {
      applySkillStatuses(state, owner, unit, zone.statuses);
    }
  }

  return affectedIds;
}

/** 地面区域步进：按 tickIntervalMs 周期生效，到期销毁。 */
export function stepGroundZones(state: BattleState): void {
  const dt = BALANCE.time.tickMs;

  for (const zone of state.zones) {
    if (!zone.alive) continue;
    if (zone.createdTick === state.tick) continue;

    zone.remainingMs -= dt;
    zone.tickTimerMs -= dt;

    if (zone.tickTimerMs <= 0) {
      const affectedIds = applyZoneTick(state, zone);
      emitEvent(state, {
        ...eventBase(state),
        type: 'ZONE_TICK',
        zoneId: zone.id,
        ownerId: zone.ownerId,
        skillId: zone.skillId,
        x: zone.x,
        y: zone.y,
        radius: zone.radius,
        affectedIds,
      });

      zone.tickTimerMs += Math.max(dt, zone.tickIntervalMs);
      if (zone.tickTimerMs <= 0) {
        zone.tickTimerMs = Math.max(dt, zone.tickIntervalMs);
      }
    }

    if (zone.remainingMs <= 0) {
      zone.alive = false;
    }
  }

  state.zones = state.zones.filter((zone) => zone.alive);
}

/* ------------------------------------------------------------------ */
/* 拾取物                                                              */
/* ------------------------------------------------------------------ */

function collectPickup(state: BattleState, pickup: Pickup, unit: BattleUnit): void {
  pickup.collected = true;
  let hpAfter = unit.hp;
  let energyAfter = unit.energy;

  if (pickup.kind === 'heal') {
    const sudden = computeSuddenDeath(state.elapsedSec);
    const result = resolveHeal({
      target: unit,
      rawHeal: pickup.amount,
      healShieldMult: 1,
      suddenDeathHealMult: sudden.suddenDeathHealMult,
    });
    hpAfter = unit.hp;
    const targetStat = ensureUnitStat(state, unit);
    targetStat.healingReceived += result.actualHeal;
  } else if (pickup.kind === 'energy') {
    const before = Math.max(0, unit.energy);
    unit.energy = Math.min(unit.maxEnergy, before + Math.max(0, pickup.amount));
    energyAfter = unit.energy;
  } else if (pickup.status) {
    applyStatusWithEvent(state, unit, pickup.status, null, 1);
    energyAfter = unit.energy;
  }

  emitEvent(state, {
    ...eventBase(state),
    type: 'PICKUP_COLLECT',
    pickupId: pickup.id,
    unitId: unit.id,
    teamId: unit.teamId,
    kind: pickup.kind,
    amount: pickup.amount,
    hpAfter,
    energyAfter,
  });
}

/** 拾取物步进：仅存活英雄可拾取，超时自动消失。 */
export function stepPickups(state: BattleState): void {
  const dt = BALANCE.time.tickMs;

  for (const pickup of state.pickups) {
    if (pickup.collected || pickup.expired) continue;
    if (pickup.createdTick === state.tick) continue;

    pickup.remainingMs -= dt;
    if (pickup.remainingMs <= 0) {
      pickup.expired = true;
      continue;
    }

    for (const unit of state.units) {
      if (!isUnitAlive(unit) || unit.isSummon) continue;
      if (distanceBetween(unit, pickup) > BALANCE.pickup.radius) continue;
      collectPickup(state, pickup, unit);
      break;
    }
  }

  state.pickups = state.pickups.filter(
    (pickup) => !pickup.collected && !pickup.expired,
  );
}

/* ------------------------------------------------------------------ */
/* 技能激活（ACTIVE 判定帧效果）                                        */
/* ------------------------------------------------------------------ */

function resolveZoneCenter(
  state: BattleState,
  caster: BattleUnit,
  effect: Extract<SkillEffect, { kind: 'zone' }>,
): Vec2 {
  let baseX = caster.x;
  let baseY = caster.y;
  if (effect.center === 'nearest-enemy') {
    const target = findNearestEnemy(state, caster);
    if (target) {
      baseX = target.x;
      baseY = target.y;
    }
  }
  return {
    x: baseX + (effect.offset?.x ?? 0),
    y: baseY + (effect.offset?.y ?? 0),
  };
}

function determineProjectileDirection(state: BattleState, caster: BattleUnit): Vec2 {
  const target = findNearestEnemy(state, caster);
  if (target) return directionTo(caster, target);
  const moveLen = Math.hypot(caster.moveDir.x, caster.moveDir.y);
  if (moveLen > 0) {
    return { x: caster.moveDir.x / moveLen, y: caster.moveDir.y / moveLen };
  }
  return { x: 1, y: 0 };
}

/** 击退并触发撞墙结算（撞墙伤害已由物理层落盘，此处补事件/眩晕/死亡）。 */
function performKnockback(
  state: BattleState,
  source: BattleUnit,
  target: BattleUnit,
  skillId: string,
  baseDistance: number,
): void {
  const hpBefore = target.hp;
  const direction = directionTo(source, target);
  const result = applyKnockback({
    entity: target,
    target,
    direction,
    baseKb: baseDistance,
    arena: state.arena,
    elapsedSec: state.elapsedSec,
    nowMs: state.timeMs,
    drState: target.drState,
    statusResist: target.derived.statusResist,
  });

  if (!result.wallSlam || !result.wallSlamResult) return;

  const slam = result.wallSlamResult;
  const hardControl = applyHardControl(target, {
    nowMs: state.timeMs,
    baseDurationMs: state.arena.wallStunMs,
  });

  creditDamageStats(state, source.id, target, slam.damage);

  emitEvent(state, {
    ...eventBase(state),
    type: 'WALL_SLAM',
    sourceId: source.id,
    sourceTeamId: source.teamId,
    skillId,
    targetId: target.id,
    impact: slam.impact,
    damage: slam.damage,
    cc: slam.cc,
    stunAppliedMs: hardControl.appliedDurationMs,
  });

  emitHardControlEvents(state, target, hardControl, source.id);

  if (target.hp <= 0) {
    markUnitDead(state, target, source.id, skillId, 'KILLED');
    if (target.isSummon) {
      handleSummonKilled({
        state,
        victim: target,
        killerUnitId: source.id,
        skillId,
        hpBeforeHit: hpBefore,
        postMitDmg: slam.damage.postMitDmg,
      });
    }
  }
}

/** 位移技能：计算落点（终点统一 clampToArena，防穿墙/穿柱）并结算落地范围命中。 */
function activateDashSkill(
  state: BattleState,
  caster: BattleUnit,
  skillId: string,
  effect: Extract<SkillEffect, { kind: 'dash' }>,
): void {
  const target = findNearestEnemy(state, caster);

  if (effect.mode === 'BACKSTEP') {
    let dir: Vec2;
    if (target) {
      const to = directionTo(caster, target);
      dir = { x: -to.x, y: -to.y };
    } else {
      const moveLen = Math.hypot(caster.moveDir.x, caster.moveDir.y);
      dir =
        moveLen > 0
          ? { x: -caster.moveDir.x / moveLen, y: -caster.moveDir.y / moveLen }
          : { x: -1, y: 0 };
    }
    const distance = Math.max(0, effect.distance ?? 0);
    caster.x += dir.x * distance;
    caster.y += dir.y * distance;
    clampToArena(caster, state.arena);
  } else {
    const maxDistance = Math.max(0, effect.distance ?? 240);
    const stopDistance = Math.max(0, effect.stopDistance ?? 60);
    let dir: Vec2;
    let travel: number;
    if (target) {
      dir = directionTo(caster, target);
      const gap = Math.max(0, distanceBetween(caster, target) - stopDistance);
      travel = Math.min(gap, maxDistance);
    } else {
      const moveLen = Math.hypot(caster.moveDir.x, caster.moveDir.y);
      dir =
        moveLen > 0
          ? { x: caster.moveDir.x / moveLen, y: caster.moveDir.y / moveLen }
          : { x: 1, y: 0 };
      travel = maxDistance;
    }
    caster.x += dir.x * travel;
    caster.y += dir.y * travel;

    if (effect.mode === 'LEAP_TO_TARGET') {
      const leapZ = Math.max(0, effect.leapZ ?? 50);
      const leapVz = Math.max(0, effect.leapVz ?? 320);
      caster.z = Math.max(caster.z, leapZ);
      caster.vz = Math.max(caster.vz, leapVz);
    }
    clampToArena(caster, state.arena);
  }

  if (effect.selfStatuses && effect.selfStatuses.length > 0) {
    applySkillStatuses(state, caster, caster, effect.selfStatuses);
  }

  const range = Math.max(0, effect.range ?? 0);
  if (range <= 0) return;

  const targets = collectEnemiesInRange(state, caster, range);
  for (const hit of targets) {
    applyHitEffects(state, caster, hit, skillId, {
      damage: effect.damage,
      knockback: effect.knockback,
      hardControl: effect.hardControl,
      statuses: effect.statuses,
    });
  }
}

/** 净化技能：调用 Slice 3 cleanseDebuffs 并为被移除状态发 STATUS_EXPIRE。 */
function activateCleanseSkill(
  state: BattleState,
  caster: BattleUnit,
  effect: Extract<SkillEffect, { kind: 'cleanse' }>,
): void {
  const target = resolveAllyTarget(state, caster, effect.target);
  if (!target) return;

  const kinds = new Map<string, StatusKind>();
  for (const status of target.statuses) {
    kinds.set(status.id, status.kind);
  }

  const result = cleanseDebuffs(target);
  for (const removedId of result.removedIds) {
    emitEvent(state, {
      ...eventBase(state),
      type: 'STATUS_EXPIRE',
      targetId: target.id,
      statusId: removedId,
      kind: kinds.get(removedId) ?? null,
    });
  }
}

/**
 * 在 ACTIVE 判定帧结算技能效果（近战/弹道/区域/治疗/护盾/召唤/状态/位移/净化/被动）。
 */
export function activateSkill(
  state: BattleState,
  caster: BattleUnit,
  skill: SkillDef,
): void {
  const effect = skill.effect;

  switch (effect.kind) {
    case 'melee': {
      const targets = collectEnemiesInRange(state, caster, effect.range);
      for (const target of targets) {
        applyHitEffects(state, caster, target, skill.id, {
          damage: effect.damage,
          knockback: effect.knockback,
          hardControl: effect.hardControl,
          statuses: effect.statuses,
        });
      }
      return;
    }

    case 'projectile': {
      const dir = determineProjectileDirection(state, caster);
      const projectile: Projectile = {
        id: nextEntityId(state, 'projectile'),
        ownerId: caster.id,
        teamId: caster.teamId,
        skillId: skill.id,
        x: caster.x,
        y: caster.y,
        dir,
        speed: Math.max(0, effect.speed * caster.derived.projSpeedScale),
        radius: Math.max(0, effect.radius),
        maxDistance: Math.max(0, effect.maxDistance),
        traveled: 0,
        pierceCount: Math.max(0, effect.pierceCount ?? 0),
        hitIds: [],
        alive: true,
        createdTick: state.tick,
        damage: effect.damage,
        hardControl: effect.hardControl ?? null,
        statuses: effect.statuses ?? [],
      };
      state.projectiles.push(projectile);
      emitEvent(state, {
        ...eventBase(state),
        type: 'PROJECTILE_SPAWN',
        projectileId: projectile.id,
        ownerId: projectile.ownerId,
        teamId: projectile.teamId,
        skillId: projectile.skillId,
        x: projectile.x,
        y: projectile.y,
        dirX: projectile.dir.x,
        dirY: projectile.dir.y,
        speed: projectile.speed,
        radius: projectile.radius,
        maxDistance: projectile.maxDistance,
        pierceCount: projectile.pierceCount,
      });
      return;
    }

    case 'zone': {
      const center = resolveZoneCenter(state, caster, effect);
      const tickIntervalMs = Math.max(
        BALANCE.time.tickMs,
        roundTo50(effect.tickIntervalMs),
      );
      const durationMs = Math.max(0, roundTo50(effect.durationMs));
      const zone: GroundZone = {
        id: nextEntityId(state, 'zone'),
        ownerId: caster.id,
        teamId: caster.teamId,
        skillId: skill.id,
        x: center.x,
        y: center.y,
        radius: Math.max(0, effect.radius * caster.derived.aoeScale),
        remainingMs: durationMs,
        durationMs,
        tickIntervalMs,
        tickTimerMs: tickIntervalMs,
        targetSide: effect.targetSide,
        damage: effect.damage ?? null,
        healAmount: effect.heal ?? null,
        hardControl: effect.hardControl ?? null,
        statuses: effect.statuses ?? [],
        alive: true,
        createdTick: state.tick,
      };
      state.zones.push(zone);
      emitEvent(state, {
        ...eventBase(state),
        type: 'ZONE_SPAWN',
        zoneId: zone.id,
        ownerId: zone.ownerId,
        teamId: zone.teamId,
        skillId: zone.skillId,
        x: zone.x,
        y: zone.y,
        radius: zone.radius,
        durationMs: zone.durationMs,
        tickIntervalMs: zone.tickIntervalMs,
        targetSide: zone.targetSide,
      });
      return;
    }

    case 'heal': {
      const target = resolveAllyTarget(state, caster, effect.target);
      if (!target) return;
      const sudden = computeSuddenDeath(state.elapsedSec);
      const result = resolveHeal({
        target,
        rawHeal: effect.amount,
        healShieldMult: caster.derived.healShieldMult,
        suddenDeathHealMult: sudden.suddenDeathHealMult,
      });
      ensureUnitStat(state, caster).healingDone += result.actualHeal;
      ensureUnitStat(state, target).healingReceived += result.actualHeal;
      emitEvent(state, {
        ...eventBase(state),
        type: 'HEAL',
        sourceId: caster.id,
        targetId: target.id,
        sourceKind: 'skill',
        result,
      });
      return;
    }

    case 'shield': {
      const target = resolveAllyTarget(state, caster, effect.target);
      if (!target) return;
      const sudden = computeSuddenDeath(state.elapsedSec);
      const shieldAmount = Math.round(
        Math.max(0, effect.amount) *
          caster.derived.healShieldMult *
          sudden.suddenDeathHealMult,
      );
      applyStatusWithEvent(
        state,
        target,
        {
          kind: 'shield',
          id: 'shield',
          durationMs: effect.durationMs,
          shieldAmount,
        },
        caster.id,
        caster.derived.buffDurationMult,
      );
      return;
    }

    case 'summon': {
      const count = Math.max(1, Math.floor(effect.count ?? 1));
      const baseOffset = effect.spawnOffset ?? BALANCE.summon.defaultSpawnOffset;
      for (let i = 0; i < count; i++) {
        const x = caster.x + baseOffset.x + i * BALANCE.summon.spawnSpacing;
        const y = caster.y + baseOffset.y;
        spawnSummon({
          state,
          owner: caster,
          spec: effect.summon,
          x,
          y,
        });
      }
      return;
    }

    case 'status': {
      if (effect.target === 'self') {
        applySkillStatuses(state, caster, caster, effect.statuses);
        return;
      }
      if (effect.target === 'lowest-ally') {
        const ally = resolveAllyTarget(state, caster, 'lowest-ally');
        if (ally) {
          applySkillStatuses(state, caster, ally, effect.statuses);
        }
        return;
      }
      const range = effect.range ?? Number.POSITIVE_INFINITY;
      const target = findNearestEnemy(state, caster, range);
      if (target) {
        applySkillStatuses(state, caster, target, effect.statuses);
      }
      return;
    }

    case 'dash': {
      activateDashSkill(state, caster, skill.id, effect);
      return;
    }

    case 'cleanse': {
      activateCleanseSkill(state, caster, effect);
      return;
    }

    case 'passive': {
      // 常驻被动已在初始化入账时应用（applyInitialPassives），主动释放时无额外效果。
      return;
    }
  }
}

/** 供外部（如测试脚本）构造只读决策上下文的辅助函数。 */
export function buildDecisionContext(state: BattleState): DecisionContext {
  return {
    tick: state.tick,
    timeMs: state.timeMs,
    units: state.units,
    projectiles: state.projectiles,
    zones: state.zones,
    pickups: state.pickups,
    arena: state.arena,
  };
}

/** 供 engine 使用的事件来源类型（避免重复定义魔术字符串）。 */
export type { DamageSourceKind, HealSourceKind, PickupKind };
