import { BALANCE } from '../config/balance';
import { DEFAULT_PERSONALITY } from '../types/ai';
import type {
  PersonalityProfile,
  PersonalityProfileLookup,
  UtilityAiOptions,
} from '../types/ai';
import type {
  BattleUnit,
  DecisionContext,
  DecisionProvider,
  SkillDef,
  UnitCommand,
} from '../types/entities';
import type { ArenaConfig, PillarConfig, Vec2 } from '../types/spatial';
import { SKILL_INTENTS } from '../types/skills';
import type { SkillIntent } from '../types/skills';
import { clamp, computeEffectiveMaxHp } from './stats';

/* ------------------------------------------------------------------ */
/* Utility AI 权重常量（Slice 6）                                       */
/* 说明：本期按文件边界暂集中于此，后续可整体迁入 src/config/balance.ts。  */
/* 全部数值为确定性常量，不含随机数与时间读取。                            */
/* ------------------------------------------------------------------ */

const AI_WEIGHTS = {
  /** 多意图组合：最高分意图全额，其余意图按该系数加权求和。 */
  secondaryIntentWeight: 0.25,

  /** 低血 / 中血阈值（hp / maxHp）。 */
  lowHpThreshold: 0.4,
  midHpThreshold: 0.7,

  /** 敌方读条视为“大读条”的前摇阈值（ms）。 */
  bigWindupMs: 300,

  /** 治疗类效果修正：满血几乎为空放；缺失越多收益越高。 */
  fullHpHealFactor: 0.05,
  healMissingBase: 0.55,
  healMissingScale: 1.5,

  /** 护盾类效果修正：目标已有护盾时大幅降权。 */
  shieldExistingFactor: 0.3,
  shieldMissingScale: 0.4,

  /** 位移类意图修正：GAP_CLOSE 远距更值钱、KITE 近距更值钱。 */
  gapCloseNearDistance: 120,
  gapCloseFarMult: 1.35,
  gapCloseNearMult: 0.75,
  kiteThreatDistance: 150,
  kiteCloseMult: 1.5,
  kiteFarMult: 0.85,

  /** 贴脸威胁判定距离（PROTECTOR 技能加成）。 */
  closeThreatDistance: 160,

  /** 斩杀意图 / 斩杀阈值修正。 */
  executeLowMult: 1.7,
  executeHighMult: 0.85,
  executeDefaultThreshold: 0.3,

  /** TeamFocus：FINISHER 加权低血目标。 */
  finisherFocusScale: 1.2,
  finisherLowTargetThreshold: 0.5,
  finisherExecuteMult: 1.3,
  finisherBurstLowHpMult: 1.1,

  /** TeamFocus：GIANT_SLAYER 加权高血上限 / 高威胁目标。 */
  giantSlayerMaxHpRef: 1200,
  giantSlayerScale: 0.2,
  giantSlayerFocusScale: 1.5,

  /** TeamFocus：PROTECTOR 加权贴脸近战威胁。 */
  protectorFocusBase: 0.8,
  protectorFocusRange: 180,
  protectorFocusMult: 1.15,

  /** 怪癖 WALL_BANGER：目标靠近边界或石柱时击退技加成。 */
  wallBangerRange: 80,
  wallBangerMult: 1.6,

  /** 怪癖 BLOODLUST：40% 血以下额外激进分。 */
  bloodlustAggroBonus: 12,
  bloodlustHealMult: 0.85,
  bloodlustAggroMult: 1.15,

  /** 怪癖 SPELL_WEAVER：偏好高耗能法术、少打基础普攻。 */
  spellWeaverMult: 1.25,
  spellWeaverBasicMult: 0.9,
  spellWeaverMinEnergyCost: 15,
  spellWeaverBasicMaxCost: 10,

  /** CastStyle REACTIVE：敌方读条时大幅提升打断/护盾/风筝。 */
  reactiveWindupCcBigMult: 6,
  reactiveWindupCcSmallMult: 3.2,
  reactiveWindupShieldBigMult: 2.2,
  reactiveWindupShieldSmallMult: 1.7,
  reactiveWindupKiteBigMult: 2,
  reactiveWindupKiteSmallMult: 1.5,
  reactiveIdleCcMult: 0.55,
  reactiveNoWindupCcMult: 0.45,

  /** CastStyle BURST_DUMP：偏向 CD 转好即倾泻。 */
  burstDumpBurstMult: 1.25,
  burstDumpSustainMult: 0.95,
  burstDumpExecuteMult: 1.1,

  /** 召唤意图：空闲人口越多越值得召唤。 */
  summonSlotBase: 0.55,
  summonSlotScale: 0.5,
  summonSlotMaxMult: 1.8,

  /** 索敌权重：距离接近度衰减与最小搜索半径。 */
  targetProximityFalloff: 200,
  targetMinReach: 150,

  /** 区域技能（落于最近敌人）的合理施法距离。 */
  zoneCastRange: 340,

  /** 移动：近战理想距离与停步缓冲。 */
  meleeIdealRange: 55,
  meleeApproachBuffer: 15,
  meleeStopMargin: 5,

  /** 移动：远程理想射程带（reach * factor 后钳位）。 */
  rangedMinIdeal: 160,
  rangedMaxIdeal: 300,
  rangedIdealFactor: 0.55,
  rangedApproachBuffer: 35,
  rangedRetreatBuffer: 55,
  rangedRetreatLookahead: 120,

  /** 移动：性格与怪癖对理想距离/撤退缓冲的修正。 */
  cautiousIdealMult: 1.2,
  cautiousLowIdealMult: 1.15,
  cautiousRetreatBuffer: 75,
  berserkerIdealMult: 0.85,
  berserkerLowIdealMult: 0.75,
  overCautiousIdealMult: 1.12,
  overCautiousRetreatBuffer: 20,
  bloodlustIdealMult: 0.85,
  suddenDeathIdealMult: 0.75,

  /** 召唤物内置 AI：接敌距离与可施放位移上限。 */
  summonEngageRange: 35,
  dashCastRange: 420,

  /** 绕柱转向：相对石柱物理半径额外保留的安全余量（px）。 */
  pillarClearanceMargin: 14,
} as const;

/** 各意图的基础效用分。 */
const INTENT_BASE_SCORE: Record<SkillIntent, number> = {
  BURST: 46,
  SUSTAIN: 40,
  CC: 42,
  GAP_CLOSE: 38,
  KITE: 34,
  SHIELD: 36,
  HEAL: 38,
  CLEANSE: 30,
  SUMMON: 42,
  EXECUTE: 44,
};

type IntentMultiplierTable = Partial<Record<SkillIntent, number>>;

/** 低血（hp/maxHp < 0.4）风险偏好意图倍率。 */
const RISK_LOW_HP_MULT: Record<'BERSERKER' | 'CAUTIOUS' | 'STEADY', IntentMultiplierTable> = {
  BERSERKER: {
    BURST: 1.75,
    GAP_CLOSE: 1.6,
    EXECUTE: 1.85,
    SUSTAIN: 1.1,
    CC: 1.25,
    KITE: 0.2,
    SHIELD: 0.5,
    HEAL: 0.5,
    CLEANSE: 0.7,
    SUMMON: 0.8,
  },
  CAUTIOUS: {
    HEAL: 3.2,
    SHIELD: 2.6,
    KITE: 2.2,
    CLEANSE: 1.9,
    CC: 1.2,
    SUMMON: 0.7,
    BURST: 0.65,
    GAP_CLOSE: 0.55,
    EXECUTE: 0.7,
    SUSTAIN: 0.8,
  },
  STEADY: {
    HEAL: 1.5,
    SHIELD: 1.5,
    KITE: 1.25,
    BURST: 1.1,
    SUMMON: 0.85,
  },
};

/** 中血（0.4 <= hp/maxHp < 0.7）风险偏好意图倍率。 */
const RISK_MID_HP_MULT: Record<'BERSERKER' | 'CAUTIOUS' | 'STEADY', IntentMultiplierTable> = {
  BERSERKER: {
    BURST: 1.15,
    GAP_CLOSE: 1.1,
    EXECUTE: 1.1,
  },
  CAUTIOUS: {
    HEAL: 1.4,
    SHIELD: 1.4,
    KITE: 1.2,
    CLEANSE: 1.2,
  },
  STEADY: {},
};

/** 怪癖 OVERCAUTIOUS 的通用意图倍率。 */
const OVERCAUTIOUS_MULT: IntentMultiplierTable = {
  HEAL: 1.35,
  SHIELD: 1.35,
  KITE: 1.35,
  CLEANSE: 1.2,
  BURST: 0.9,
  EXECUTE: 0.9,
  GAP_CLOSE: 0.9,
};

/** 激进意图集合（BLOODLUST 低血额外加分）。 */
const AGGRO_INTENTS: readonly SkillIntent[] = [
  'BURST',
  'SUSTAIN',
  'CC',
  'GAP_CLOSE',
  'EXECUTE',
];

const INTENT_SET: ReadonlySet<string> = new Set<string>(SKILL_INTENTS);
const TANGENT_EPS = 1e-6;
const BLOCK_EPS = 0.5;

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function normalize(vec: Vec2): Vec2 {
  const len = Math.hypot(vec.x, vec.y);
  if (!Number.isFinite(len) || len <= 1e-9) return { x: 0, y: 0 };
  return { x: vec.x / len, y: vec.y / len };
}

function isAlive(unit: BattleUnit): boolean {
  return !unit.despawned && unit.hp > 0 && unit.actionState !== 'DEAD';
}

function canActNow(unit: BattleUnit): boolean {
  return unit.actionState === 'IDLE' || unit.actionState === 'MOVE';
}

function hasStunDebuff(unit: BattleUnit): boolean {
  return unit.statuses.some(
    (status) => status.kind === 'stun' && status.remainingMs > 0,
  );
}

function hasCleanseableDebuff(unit: BattleUnit): boolean {
  return unit.statuses.some(
    (status) =>
      status.remainingMs > 0 && (status.cleanseable || status.kind === 'stun'),
  );
}

function missingHpRatio(target: BattleUnit): number {
  const effMax = computeEffectiveMaxHp(target.maxHp, target.trauma);
  if (effMax <= 0) return 0;
  return clamp((effMax - target.hp) / effMax, 0, 1);
}

function isHealTypeSkill(skill: SkillDef): boolean {
  const effect = skill.effect;
  if (effect.kind === 'heal') return true;
  if (effect.kind === 'zone' && effect.targetSide === 'ally') return true;
  if (
    effect.kind === 'status' &&
    effect.target !== 'enemy' &&
    effect.statuses.length > 0
  ) {
    return effect.statuses.every((status) => status.kind === 'hot');
  }
  return false;
}

function isShieldTypeSkill(skill: SkillDef): boolean {
  const effect = skill.effect;
  if (effect.kind === 'shield') return true;
  if (effect.kind === 'status') {
    return effect.statuses.some((status) => status.kind === 'shield');
  }
  return false;
}

function skillHasKnockback(skill: SkillDef): boolean {
  const effect = skill.effect;
  if (effect.kind === 'melee' || effect.kind === 'dash') {
    return (effect.knockback?.distance ?? 0) > 0;
  }
  return false;
}

function executeThresholdOf(skill: SkillDef): number | null {
  const effect = skill.effect;
  if (
    effect.kind === 'melee' ||
    effect.kind === 'projectile' ||
    effect.kind === 'zone' ||
    effect.kind === 'dash'
  ) {
    return effect.damage?.execute?.thresholdPct ?? null;
  }
  return null;
}

function isNearWallOrPillar(target: BattleUnit, arena: ArenaConfig): boolean {
  const range = AI_WEIGHTS.wallBangerRange;
  if (target.x <= target.radius + range) return true;
  if (target.x >= arena.width - target.radius - range) return true;
  if (target.y <= target.radius + range) return true;
  if (target.y >= arena.height - target.radius - range) return true;
  if (arena.pillarsEnabled) {
    for (const pillar of arena.pillars) {
      if (distance(target, pillar) <= pillar.radius + target.radius + range) {
        return true;
      }
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 技能意图读取（PoolSkillDef.intents + 按效果兜底推断）                 */
/* ------------------------------------------------------------------ */

function inferIntents(skill: SkillDef): readonly SkillIntent[] {
  const effect = skill.effect;
  switch (effect.kind) {
    case 'melee':
      return ['SUSTAIN'];
    case 'projectile':
      return ['SUSTAIN'];
    case 'zone':
      return effect.targetSide === 'ally' ? ['HEAL'] : ['BURST'];
    case 'heal':
      return ['HEAL'];
    case 'shield':
      return ['SHIELD'];
    case 'summon':
      return ['SUMMON'];
    case 'status':
      return effect.target === 'enemy' ? ['SUSTAIN'] : ['SUSTAIN'];
    case 'dash':
      return effect.mode === 'BACKSTEP' ? ['KITE'] : ['GAP_CLOSE'];
    case 'cleanse':
      return ['CLEANSE'];
    case 'passive':
      return [];
  }
}

function readIntents(skill: SkillDef): readonly SkillIntent[] {
  const raw = (skill as unknown as { intents?: unknown }).intents;
  if (Array.isArray(raw)) {
    const parsed: SkillIntent[] = [];
    for (const entry of raw) {
      if (typeof entry === 'string' && INTENT_SET.has(entry)) {
        parsed.push(entry as SkillIntent);
      }
    }
    if (parsed.length > 0) return parsed;
  }
  return inferIntents(skill);
}

/* ------------------------------------------------------------------ */
/* 射程与形态判定                                                        */
/* ------------------------------------------------------------------ */

function skillReachOf(skill: SkillDef): number {
  const effect = skill.effect;
  switch (effect.kind) {
    case 'melee':
      return effect.range;
    case 'projectile':
      return effect.maxDistance;
    case 'zone':
      return effect.center === 'self' ? effect.radius : AI_WEIGHTS.zoneCastRange;
    case 'status':
      return effect.target === 'enemy' ? (effect.range ?? 420) : 0;
    case 'dash':
      return effect.mode === 'BACKSTEP' ? 0 : (effect.distance ?? 240);
    default:
      return 0;
  }
}

interface ReachProfile {
  readonly isMelee: boolean;
  readonly attackReach: number;
  readonly rangedReach: number;
}

function classifyUnitReach(unit: BattleUnit): ReachProfile {
  let meleeMax = 0;
  let rangedMax = 0;
  let hasMelee = false;
  let hasLongRange = false;

  for (const skill of unit.skills) {
    const effect = skill.effect;
    if (effect.kind === 'passive') continue;
    if (effect.kind === 'melee') {
      hasMelee = true;
      meleeMax = Math.max(meleeMax, effect.range);
      continue;
    }
    if (effect.kind === 'projectile') {
      hasLongRange = true;
      rangedMax = Math.max(rangedMax, effect.maxDistance);
      continue;
    }
    if (effect.kind === 'zone' && effect.targetSide === 'enemy') {
      const reach = skillReachOf(skill);
      if (reach >= 200) {
        hasLongRange = true;
        rangedMax = Math.max(rangedMax, reach);
      }
      continue;
    }
    if (effect.kind === 'status' && effect.target === 'enemy') {
      const reach = effect.range ?? 420;
      if (reach >= 200) {
        hasLongRange = true;
        rangedMax = Math.max(rangedMax, reach);
      }
    }
  }

  const isMelee = hasMelee && !hasLongRange;
  const attackReach = isMelee ? meleeMax : Math.max(meleeMax, rangedMax);
  return { isMelee, attackReach, rangedReach: rangedMax };
}

/* ------------------------------------------------------------------ */
/* 索敌与战场情报                                                        */
/* ------------------------------------------------------------------ */

interface EnemyInfo {
  readonly unit: BattleUnit;
  readonly dist: number;
}

interface EnemyWindupInfo {
  readonly unit: BattleUnit;
  readonly totalWindupMs: number;
  readonly big: boolean;
}

interface CombatIntel {
  readonly enemies: readonly EnemyInfo[];
  readonly nearestEnemy: BattleUnit | null;
  readonly nearestEnemyDist: number;
  readonly target: BattleUnit | null;
  readonly targetDist: number;
  readonly lowestAlly: BattleUnit;
  readonly selfHpPct: number;
  readonly lowHp: boolean;
  readonly enemyWindup: EnemyWindupInfo | null;
  readonly isMelee: boolean;
  readonly attackReach: number;
  readonly rangedReach: number;
  readonly aggroReach: number;
  readonly summonSlotsFree: number;
  readonly elapsedSec: number;
}

function focusWeight(
  enemy: BattleUnit,
  profile: PersonalityProfile,
  dist: number,
): number {
  switch (profile.teamFocus) {
    case 'FINISHER': {
      const pct = clamp(enemy.hp / Math.max(1, enemy.maxHp), 0, 1);
      return 1 + AI_WEIGHTS.finisherFocusScale * (1 - pct);
    }
    case 'GIANT_SLAYER':
      return (
        1 +
        AI_WEIGHTS.giantSlayerFocusScale *
          clamp(enemy.maxHp / AI_WEIGHTS.giantSlayerMaxHpRef, 0, 1.5)
      );
    case 'PROTECTOR': {
      if (enemy.isSummon) return 1;
      const threat = clamp(1 - dist / AI_WEIGHTS.protectorFocusRange, 0, 1);
      return 1 + AI_WEIGHTS.protectorFocusBase * threat;
    }
    default:
      return 1;
  }
}

function selectTarget(
  enemies: readonly EnemyInfo[],
  profile: PersonalityProfile,
  aggroReach: number,
): { target: BattleUnit | null; dist: number } {
  if (enemies.length === 0) return { target: null, dist: Number.POSITIVE_INFINITY };

  // 射程内存在敌方英雄本体时，召唤物保留 0.35 基础降权；否则解除降权。
  const heroInReach = enemies.some(
    (entry) => !entry.unit.isSummon && entry.dist <= aggroReach,
  );

  let best: BattleUnit | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestWeight = Number.NEGATIVE_INFINITY;

  for (const entry of enemies) {
    const enemy = entry.unit;
    const proximity = 1 / (1 + entry.dist / AI_WEIGHTS.targetProximityFalloff);
    const summonFactor = enemy.isSummon
      ? heroInReach
        ? BALANCE.summon.aggroWeight
        : 1
      : 1;
    const weight = proximity * summonFactor * focusWeight(enemy, profile, entry.dist);
    const better =
      best === null ||
      weight > bestWeight ||
      (weight === bestWeight &&
        (entry.dist < bestDist ||
          (entry.dist === bestDist && enemy.id < best.id)));
    if (better) {
      best = enemy;
      bestDist = entry.dist;
      bestWeight = weight;
    }
  }

  return { target: best, dist: bestDist };
}

function findEnemyWindup(enemies: readonly EnemyInfo[]): EnemyWindupInfo | null {
  let best: EnemyWindupInfo | null = null;
  for (const entry of enemies) {
    const enemy = entry.unit;
    if (enemy.actionState !== 'WINDUP' || enemy.currentCast === null) continue;
    const skill =
      enemy.skills.find((candidate) => candidate.id === enemy.currentCast?.skillId) ??
      null;
    const totalWindupMs = skill
      ? skill.windupMs
      : enemy.currentCast.windupRemainingMs;
    const isHealCast = skill !== null && skill.effect.kind === 'heal';
    const info: EnemyWindupInfo = {
      unit: enemy,
      totalWindupMs,
      big: totalWindupMs >= AI_WEIGHTS.bigWindupMs || isHealCast,
    };
    const better =
      best === null ||
      (info.big !== best.big
        ? info.big
        : info.totalWindupMs !== best.totalWindupMs
          ? info.totalWindupMs > best.totalWindupMs
          : enemy.id < best.unit.id);
    if (better) best = info;
  }
  return best;
}

function findLowestAlly(unit: BattleUnit, context: DecisionContext): BattleUnit {
  let best = unit;
  let bestPct = unit.hp / Math.max(1, unit.maxHp);
  for (const other of context.units) {
    if (!isAlive(other) || other.teamId !== unit.teamId) continue;
    const pct = other.hp / Math.max(1, other.maxHp);
    if (
      pct < bestPct ||
      (pct === bestPct && other.id < best.id)
    ) {
      best = other;
      bestPct = pct;
    }
  }
  return best;
}

function buildIntel(
  unit: BattleUnit,
  context: DecisionContext,
  profile: PersonalityProfile,
): CombatIntel {
  const enemies: EnemyInfo[] = [];
  let nearestEnemy: BattleUnit | null = null;
  let nearestEnemyDist = Number.POSITIVE_INFINITY;

  for (const other of context.units) {
    if (!isAlive(other) || other.teamId === unit.teamId) continue;
    const dist = distance(unit, other);
    enemies.push({ unit: other, dist });
    if (
      nearestEnemy === null ||
      dist < nearestEnemyDist ||
      (dist === nearestEnemyDist && other.id < nearestEnemy.id)
    ) {
      nearestEnemy = other;
      nearestEnemyDist = dist;
    }
  }

  const reach = classifyUnitReach(unit);
  const aggroReach = Math.max(
    reach.isMelee ? reach.attackReach : reach.rangedReach,
    AI_WEIGHTS.targetMinReach,
  );

  let aliveSummons = 0;
  for (const other of context.units) {
    if (isAlive(other) && other.isSummon && other.ownerId === unit.id) {
      aliveSummons += 1;
    }
  }

  const selfHpPct = clamp(unit.hp / Math.max(1, unit.maxHp), 0, 1);
  const selected = selectTarget(enemies, profile, aggroReach);

  return {
    enemies,
    nearestEnemy,
    nearestEnemyDist,
    target: selected.target,
    targetDist: selected.dist,
    lowestAlly: findLowestAlly(unit, context),
    selfHpPct,
    lowHp: selfHpPct < AI_WEIGHTS.lowHpThreshold,
    enemyWindup: findEnemyWindup(enemies),
    isMelee: reach.isMelee,
    attackReach: reach.attackReach,
    rangedReach: reach.rangedReach,
    aggroReach,
    summonSlotsFree: Math.max(0, unit.summonCap - aliveSummons),
    elapsedSec: context.timeMs / 1000,
  };
}

/* ------------------------------------------------------------------ */
/* 硬过滤：冷却 / 资源 / 射程与条件                                      */
/* ------------------------------------------------------------------ */

function isSkillReady(unit: BattleUnit, skill: SkillDef): boolean {
  if ((unit.cooldowns[skill.id] ?? 0) > 0) return false;
  const charge = unit.charges[skill.id];
  if (charge !== undefined && charge.current <= 0) return false;
  if (unit.energy < Math.max(0, skill.energyCost)) return false;
  if (skill.ignoresGcd !== true && unit.gcdRemainingMs > 0) return false;
  if (hasStunDebuff(unit)) return false;
  return true;
}

function resolveSupportTarget(
  mode: 'self' | 'lowest-ally',
  unit: BattleUnit,
  intel: CombatIntel,
): BattleUnit {
  return mode === 'self' ? unit : intel.lowestAlly;
}

function supportTargetForSkill(
  skill: SkillDef,
  unit: BattleUnit,
  intel: CombatIntel,
): BattleUnit | null {
  const effect = skill.effect;
  if (
    effect.kind === 'heal' ||
    effect.kind === 'shield' ||
    effect.kind === 'cleanse'
  ) {
    return resolveSupportTarget(effect.target, unit, intel);
  }
  if (effect.kind === 'status' && effect.target !== 'enemy') {
    return resolveSupportTarget(effect.target, unit, intel);
  }
  return null;
}

function canCastSkill(
  unit: BattleUnit,
  skill: SkillDef,
  intel: CombatIntel,
): boolean {
  const effect = skill.effect;
  if (effect.kind === 'passive') return false;

  switch (effect.kind) {
    case 'melee':
      return intel.enemies.some((entry) => entry.dist <= effect.range);
    case 'projectile':
      return intel.enemies.some((entry) => entry.dist <= effect.maxDistance);
    case 'zone': {
      if (effect.targetSide === 'ally') return true;
      const radius = effect.radius * unit.derived.aoeScale;
      if (effect.center === 'self') {
        return intel.enemies.some((entry) => entry.dist <= radius);
      }
      return (
        intel.nearestEnemy !== null &&
        intel.nearestEnemyDist <= AI_WEIGHTS.zoneCastRange + radius
      );
    }
    case 'heal': {
      const target = resolveSupportTarget(effect.target, unit, intel);
      return missingHpRatio(target) > 0;
    }
    case 'shield': {
      const target = resolveSupportTarget(effect.target, unit, intel);
      return target !== null;
    }
    case 'summon':
      // 人口已满时跳过施法，避免无意义 FIFO 顶替浪费。
      return intel.summonSlotsFree > 0;
    case 'status': {
      if (effect.target === 'enemy') {
        const range = effect.range ?? Number.POSITIVE_INFINITY;
        return intel.enemies.some((entry) => entry.dist <= range);
      }
      if (isHealTypeSkill(skill)) {
        const target = resolveSupportTarget(effect.target, unit, intel);
        return missingHpRatio(target) > 0;
      }
      return true;
    }
    case 'dash': {
      if (intel.nearestEnemy === null) return false;
      if (effect.mode === 'BACKSTEP') return true;
      const stopDistance = Math.max(0, effect.stopDistance ?? 0);
      return (
        intel.nearestEnemyDist > stopDistance &&
        intel.nearestEnemyDist <= AI_WEIGHTS.dashCastRange
      );
    }
    case 'cleanse': {
      const target = resolveSupportTarget(effect.target, unit, intel);
      return target !== null && hasCleanseableDebuff(target);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 技能意图效用评分                                                      */
/* ------------------------------------------------------------------ */

function scoreIntent(
  intent: SkillIntent,
  profile: PersonalityProfile,
  intel: CombatIntel,
): number {
  let weight = INTENT_BASE_SCORE[intent];

  if (intel.lowHp) {
    weight *= RISK_LOW_HP_MULT[profile.riskAppetite][intent] ?? 1;
  } else if (intel.selfHpPct < AI_WEIGHTS.midHpThreshold) {
    weight *= RISK_MID_HP_MULT[profile.riskAppetite][intent] ?? 1;
  }

  if (profile.quirk === 'OVERCAUTIOUS') {
    weight *= OVERCAUTIOUS_MULT[intent] ?? 1;
  }

  if (profile.quirk === 'BLOODLUST' && intel.lowHp) {
    if (intent === 'HEAL' || intent === 'SHIELD' || intent === 'KITE') {
      weight *= AI_WEIGHTS.bloodlustHealMult;
    } else if (AGGRO_INTENTS.includes(intent)) {
      weight *= AI_WEIGHTS.bloodlustAggroMult;
    }
  }

  if (profile.castStyle === 'REACTIVE') {
    if (intel.enemyWindup !== null) {
      const big = intel.enemyWindup.big;
      if (intent === 'CC') {
        weight *= big
          ? AI_WEIGHTS.reactiveWindupCcBigMult
          : AI_WEIGHTS.reactiveWindupCcSmallMult;
      } else if (intent === 'SHIELD') {
        weight *= big
          ? AI_WEIGHTS.reactiveWindupShieldBigMult
          : AI_WEIGHTS.reactiveWindupShieldSmallMult;
      } else if (intent === 'KITE') {
        weight *= big
          ? AI_WEIGHTS.reactiveWindupKiteBigMult
          : AI_WEIGHTS.reactiveWindupKiteSmallMult;
      }
    } else if (intent === 'CC') {
      // 敌方未读条时小幅保留打断技，不无脑空交。
      weight *= AI_WEIGHTS.reactiveIdleCcMult;
    }
  } else {
    if (intent === 'BURST') {
      weight *= AI_WEIGHTS.burstDumpBurstMult;
    } else if (intent === 'SUSTAIN') {
      weight *= AI_WEIGHTS.burstDumpSustainMult;
    } else if (intent === 'EXECUTE') {
      weight *= AI_WEIGHTS.burstDumpExecuteMult;
    }
  }

  return weight;
}

function combineIntentScore(
  intents: readonly SkillIntent[],
  profile: PersonalityProfile,
  intel: CombatIntel,
): number {
  if (intents.length === 0) return 0;
  const scores = intents
    .map((intent) => scoreIntent(intent, profile, intel))
    .sort((a, b) => b - a);
  const highest = scores[0] ?? 0;
  let rest = 0;
  for (let i = 1; i < scores.length; i++) {
    rest += scores[i] ?? 0;
  }
  return highest + rest * AI_WEIGHTS.secondaryIntentWeight;
}

function isBasicAttackSkill(
  skill: SkillDef,
  intents: readonly SkillIntent[],
): boolean {
  if (intents.length !== 1 || intents[0] !== 'SUSTAIN') return false;
  if (skill.energyCost > AI_WEIGHTS.spellWeaverBasicMaxCost) return false;
  const effect = skill.effect;
  return effect.kind === 'melee' || effect.kind === 'projectile';
}

function evaluateSkill(
  unit: BattleUnit,
  skill: SkillDef,
  intel: CombatIntel,
  profile: PersonalityProfile,
  arena: ArenaConfig,
): number {
  const effect = skill.effect;
  if (effect.kind === 'passive') return 0;

  const intents = readIntents(skill);

  // 无负面状态时 CLEANSE 评分固定为 0（不空放净化）。
  if (intents.includes('CLEANSE')) {
    const cleanseTarget = supportTargetForSkill(skill, unit, intel);
    if (cleanseTarget === null || !hasCleanseableDebuff(cleanseTarget)) {
      return 0;
    }
  }

  let score = combineIntentScore(intents, profile, intel);
  if (score <= 0) return 0;

  const supportTarget = supportTargetForSkill(skill, unit, intel);
  const target = intel.target;

  // 治疗类：满血大幅压低（配合硬过滤避免空放）；缺失越多越值钱。
  if (isHealTypeSkill(skill)) {
    const missing = supportTarget ? missingHpRatio(supportTarget) : 0;
    const factor =
      missing > 0
        ? AI_WEIGHTS.healMissingBase + AI_WEIGHTS.healMissingScale * missing
        : AI_WEIGHTS.fullHpHealFactor;
    score *= factor;
  }

  // 护盾类：目标已有护盾时大幅降权；否则按已损失血量小幅加权。
  if (isShieldTypeSkill(skill)) {
    if (supportTarget !== null) {
      score *=
        supportTarget.shield > 0
          ? AI_WEIGHTS.shieldExistingFactor
          : 1 + AI_WEIGHTS.shieldMissingScale * missingHpRatio(supportTarget);
    }
  }

  // 召唤：空闲人口越多收益越高。
  if (intents.includes('SUMMON')) {
    score *= Math.min(
      AI_WEIGHTS.summonSlotMaxMult,
      AI_WEIGHTS.summonSlotBase +
        AI_WEIGHTS.summonSlotScale * intel.summonSlotsFree,
    );
  }

  // 位移意图：按敌我距离决定价值。
  if (intents.includes('GAP_CLOSE')) {
    score *=
      intel.nearestEnemyDist > AI_WEIGHTS.gapCloseNearDistance
        ? AI_WEIGHTS.gapCloseFarMult
        : AI_WEIGHTS.gapCloseNearMult;
  }
  if (intents.includes('KITE')) {
    score *=
      intel.nearestEnemyDist < AI_WEIGHTS.kiteThreatDistance
        ? AI_WEIGHTS.kiteCloseMult
        : AI_WEIGHTS.kiteFarMult;
  }

  // 净化：仅在确有 Debuff 时加分，眩晕额外加权。
  if (intents.includes('CLEANSE') && supportTarget !== null) {
    if (hasCleanseableDebuff(supportTarget)) {
      score *= 1.5;
      if (hasStunDebuff(supportTarget)) score *= 1.2;
    }
  }

  // 斩杀阈值 / 斩杀意图：目标残血大幅加分，高血时降权。
  const executeThreshold = executeThresholdOf(skill);
  if ((executeThreshold !== null || intents.includes('EXECUTE')) && target !== null) {
    const threshold = executeThreshold ?? AI_WEIGHTS.executeDefaultThreshold;
    const targetPct = target.hp / Math.max(1, target.maxHp);
    score *=
      targetPct < threshold
        ? AI_WEIGHTS.executeLowMult
        : AI_WEIGHTS.executeHighMult;
  }

  if (target !== null) {
    const targetPct = target.hp / Math.max(1, target.maxHp);
    if (profile.teamFocus === 'FINISHER') {
      if (
        intents.includes('EXECUTE') &&
        targetPct < AI_WEIGHTS.finisherLowTargetThreshold
      ) {
        score *= AI_WEIGHTS.finisherExecuteMult;
      }
      if (
        intents.includes('BURST') &&
        targetPct < AI_WEIGHTS.finisherLowTargetThreshold
      ) {
        score *= AI_WEIGHTS.finisherBurstLowHpMult;
      }
    }
    if (profile.teamFocus === 'GIANT_SLAYER') {
      score *=
        1 +
        AI_WEIGHTS.giantSlayerScale *
          clamp(target.maxHp / AI_WEIGHTS.giantSlayerMaxHpRef, 0, 1.5);
    }
  }

  if (
    profile.teamFocus === 'PROTECTOR' &&
    intel.nearestEnemyDist < AI_WEIGHTS.closeThreatDistance &&
    intents.some(
      (intent) =>
        intent === 'SHIELD' ||
        intent === 'HEAL' ||
        intent === 'KITE' ||
        intent === 'CC',
    )
  ) {
    score *= AI_WEIGHTS.protectorFocusMult;
  }

  // 怪癖 WALL_BANGER：目标靠近边界或石柱时提升带击退技能评分。
  if (
    profile.quirk === 'WALL_BANGER' &&
    skillHasKnockback(skill) &&
    target !== null &&
    isNearWallOrPillar(target, arena)
  ) {
    score *= AI_WEIGHTS.wallBangerMult;
  }

  // 怪癖 BLOODLUST：40% 血以下额外加激进分。
  if (
    profile.quirk === 'BLOODLUST' &&
    intel.lowHp &&
    intents.some((intent) => AGGRO_INTENTS.includes(intent))
  ) {
    score += AI_WEIGHTS.bloodlustAggroBonus;
  }

  // 怪癖 SPELL_WEAVER：偏好高耗能法术、少打基础普攻。
  if (profile.quirk === 'SPELL_WEAVER') {
    const isSpell =
      (effect.kind === 'projectile' ||
        effect.kind === 'zone' ||
        effect.kind === 'status' ||
        effect.kind === 'summon') &&
      skill.energyCost >= AI_WEIGHTS.spellWeaverMinEnergyCost;
    if (isSpell) {
      score *= AI_WEIGHTS.spellWeaverMult;
    } else if (isBasicAttackSkill(skill, intents)) {
      score *= AI_WEIGHTS.spellWeaverBasicMult;
    }
  }

  // CastStyle REACTIVE：敌方未读条时进一步压低打断技优先级。
  if (
    profile.castStyle === 'REACTIVE' &&
    intel.enemyWindup === null &&
    intents.includes('CC')
  ) {
    score *= AI_WEIGHTS.reactiveNoWindupCcMult;
  }

  return score;
}

/* ------------------------------------------------------------------ */
/* 移动与绕柱转向                                                        */
/* ------------------------------------------------------------------ */

function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function clampPointToArena(point: Vec2, radius: number, arena: ArenaConfig): Vec2 {
  const minX = Math.min(radius, arena.width / 2);
  const maxX = Math.max(minX, arena.width - radius);
  const minY = Math.min(radius, arena.height / 2);
  const maxY = Math.max(minY, arena.height - radius);
  return {
    x: clamp(point.x, minX, maxX),
    y: clamp(point.y, minY, maxY),
  };
}

/**
 * 沿绕行圈选择切向方向：
 * - 优先选择与目标方向点积更大的切向；
 * - 正对圆心造成平手时，按更小 y 再更小 x 打破，使对侧两人选择同一侧汇聚。
 */
function pickTangent(radial: Vec2, toGoal: Vec2): Vec2 {
  const tA: Vec2 = { x: -radial.y, y: radial.x };
  const tB: Vec2 = { x: radial.y, y: -radial.x };
  const dotA = tA.x * toGoal.x + tA.y * toGoal.y;
  const dotB = tB.x * toGoal.x + tB.y * toGoal.y;
  if (dotA > dotB + TANGENT_EPS) return tA;
  if (dotB > dotA + TANGENT_EPS) return tB;
  if (tA.y !== tB.y) return tA.y < tB.y ? tA : tB;
  return tA.x <= tB.x ? tA : tB;
}

/**
 * 朝目标点移动的确定性转向：
 * - 直线路径未被启用中的石柱阻挡时直接返回归一方向；
 * - 被阻挡时在最近的阻挡石柱绕行圈上取对称 waypoint；已贴圈或抵达 waypoint
 *   仍被挡时沿圆周切向滑行，避免隔柱双停。
 */
function steerDirection(unit: BattleUnit, goal: Vec2, arena: ArenaConfig): Vec2 {
  const dx = goal.x - unit.x;
  const dy = goal.y - unit.y;
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || len <= 1e-6) return { x: 0, y: 0 };
  const dir: Vec2 = { x: dx / len, y: dy / len };
  if (!arena.pillarsEnabled || arena.pillars.length === 0) return dir;

  const clearance = AI_WEIGHTS.pillarClearanceMargin;
  let blocking: PillarConfig | null = null;
  let blockingDist = Number.POSITIVE_INFINITY;

  for (const pillar of arena.pillars) {
    const expanded = pillar.radius + unit.radius + clearance;
    const segDist = distancePointToSegment(
      pillar.x,
      pillar.y,
      unit.x,
      unit.y,
      goal.x,
      goal.y,
    );
    if (segDist >= expanded - BLOCK_EPS) continue;
    const dUnit = Math.hypot(unit.x - pillar.x, unit.y - pillar.y);
    if (dUnit < blockingDist) {
      blocking = pillar;
      blockingDist = dUnit;
    }
  }

  if (blocking === null) return dir;

  const expanded = blocking.radius + unit.radius + clearance;
  const radialRaw: Vec2 = { x: unit.x - blocking.x, y: unit.y - blocking.y };

  // 已贴在绕行圈边界：切向滑行绕过石柱。
  if (blockingDist <= expanded + 1) {
    const radial = normalize(radialRaw);
    const outward =
      radial.x === 0 && radial.y === 0 ? { x: -dir.x, y: -dir.y } : radial;
    return pickTangent(outward, dir);
  }

  const perp: Vec2 = { x: -dir.y, y: dir.x };
  const w1 = clampPointToArena(
    { x: blocking.x + perp.x * expanded, y: blocking.y + perp.y * expanded },
    unit.radius,
    arena,
  );
  const w2 = clampPointToArena(
    { x: blocking.x - perp.x * expanded, y: blocking.y - perp.y * expanded },
    unit.radius,
    arena,
  );
  const cost1 =
    Math.hypot(unit.x - w1.x, unit.y - w1.y) +
    Math.hypot(goal.x - w1.x, goal.y - w1.y);
  const cost2 =
    Math.hypot(unit.x - w2.x, unit.y - w2.y) +
    Math.hypot(goal.x - w2.x, goal.y - w2.y);

  let waypoint: Vec2;
  if (cost1 < cost2 - TANGENT_EPS) waypoint = w1;
  else if (cost2 < cost1 - TANGENT_EPS) waypoint = w2;
  else if (w1.y !== w2.y) waypoint = w1.y < w2.y ? w1 : w2;
  else waypoint = w1.x <= w2.x ? w1 : w2;

  const wdx = waypoint.x - unit.x;
  const wdy = waypoint.y - unit.y;
  const wlen = Math.hypot(wdx, wdy);
  if (wlen < 8) {
    const radial = normalize(radialRaw);
    const outward =
      radial.x === 0 && radial.y === 0 ? { x: -dir.x, y: -dir.y } : radial;
    return pickTangent(outward, dir);
  }
  return { x: wdx / wlen, y: wdy / wlen };
}

function computeIdealRange(intel: CombatIntel, profile: PersonalityProfile): number {
  let ideal = intel.isMelee
    ? AI_WEIGHTS.meleeIdealRange
    : clamp(
        intel.rangedReach * AI_WEIGHTS.rangedIdealFactor,
        AI_WEIGHTS.rangedMinIdeal,
        AI_WEIGHTS.rangedMaxIdeal,
      );

  if (profile.riskAppetite === 'CAUTIOUS') {
    ideal *= AI_WEIGHTS.cautiousIdealMult;
  } else if (profile.riskAppetite === 'BERSERKER') {
    ideal *= AI_WEIGHTS.berserkerIdealMult;
  }

  if (intel.lowHp) {
    if (profile.riskAppetite === 'CAUTIOUS') {
      ideal *= AI_WEIGHTS.cautiousLowIdealMult;
    } else if (profile.riskAppetite === 'BERSERKER') {
      ideal *= AI_WEIGHTS.berserkerLowIdealMult;
    }
  }

  if (profile.quirk === 'OVERCAUTIOUS') ideal *= AI_WEIGHTS.overCautiousIdealMult;
  if (profile.quirk === 'BLOODLUST' && intel.lowHp) {
    ideal *= AI_WEIGHTS.bloodlustIdealMult;
  }
  if (intel.elapsedSec >= BALANCE.suddenDeath.startSec) {
    ideal *= AI_WEIGHTS.suddenDeathIdealMult;
  }
  return ideal;
}

function computeMoveDir(
  unit: BattleUnit,
  intel: CombatIntel,
  profile: PersonalityProfile,
  arena: ArenaConfig,
): Vec2 {
  const target = intel.target;
  if (target === null) return { x: 0, y: 0 };
  const ideal = computeIdealRange(intel, profile);

  if (intel.isMelee) {
    const reachStop =
      intel.attackReach > 0
        ? Math.max(
            AI_WEIGHTS.meleeIdealRange * 0.5,
            intel.attackReach - AI_WEIGHTS.meleeStopMargin,
          )
        : ideal + AI_WEIGHTS.meleeApproachBuffer;
    const stopAt = Math.min(ideal + AI_WEIGHTS.meleeApproachBuffer, reachStop);
    if (intel.targetDist > stopAt) {
      return steerDirection(unit, { x: target.x, y: target.y }, arena);
    }
    return { x: 0, y: 0 };
  }

  let wantRetreat = false;
  const berserkLow = profile.riskAppetite === 'BERSERKER' && intel.lowHp;
  if (!berserkLow) {
    if (intel.targetDist < ideal - AI_WEIGHTS.rangedRetreatBuffer) {
      wantRetreat = true;
    }
    if (intel.elapsedSec < BALANCE.suddenDeath.startSec) {
      if (
        intel.lowHp &&
        profile.riskAppetite === 'CAUTIOUS' &&
        intel.targetDist < ideal + AI_WEIGHTS.cautiousRetreatBuffer
      ) {
        wantRetreat = true;
      }
      if (
        profile.quirk === 'OVERCAUTIOUS' &&
        intel.targetDist < ideal + AI_WEIGHTS.overCautiousRetreatBuffer
      ) {
        wantRetreat = true;
      }
    }
  }

  if (wantRetreat) {
    let away = normalize({ x: unit.x - target.x, y: unit.y - target.y });
    if (away.x === 0 && away.y === 0) away = { x: 1, y: 0 };
    const retreatGoal: Vec2 = {
      x: unit.x + away.x * AI_WEIGHTS.rangedRetreatLookahead,
      y: unit.y + away.y * AI_WEIGHTS.rangedRetreatLookahead,
    };
    return steerDirection(unit, retreatGoal, arena);
  }

  if (intel.targetDist > ideal + AI_WEIGHTS.rangedApproachBuffer) {
    return steerDirection(unit, { x: target.x, y: target.y }, arena);
  }
  return { x: 0, y: 0 };
}

/* ------------------------------------------------------------------ */
/* 英雄与召唤物决策                                                      */
/* ------------------------------------------------------------------ */

function decideHero(
  unit: BattleUnit,
  context: DecisionContext,
  profile: PersonalityProfile,
): UnitCommand {
  const intel = buildIntel(unit, context, profile);
  if (intel.target === null) {
    return { unitId: unit.id, moveDir: { x: 0, y: 0 } };
  }

  let bestSkillId: string | null = null;
  let bestScore = 0;

  if (canActNow(unit)) {
    for (const skill of unit.skills) {
      if (skill.effect.kind === 'passive') continue;
      if (!isSkillReady(unit, skill)) continue;
      if (!canCastSkill(unit, skill, intel)) continue;
      const score = evaluateSkill(unit, skill, intel, profile, context.arena);
      if (score <= 0) continue;
      const isBetter =
        bestSkillId === null ||
        score > bestScore ||
        (score === bestScore && skill.id < bestSkillId);
      if (isBetter) {
        bestScore = score;
        bestSkillId = skill.id;
      }
    }
  }

  const moveDir = computeMoveDir(unit, intel, profile, context.arena);
  const command: UnitCommand = { unitId: unit.id, moveDir };
  if (bestSkillId !== null) command.castSkillId = bestSkillId;
  return command;
}

/** 召唤物自身可命中的基础攻击技能（仅进攻形态；辅助/被动不参与）。 */
function summonSkillCanHit(skill: SkillDef, dist: number): boolean {
  const effect = skill.effect;
  switch (effect.kind) {
    case 'melee':
      return dist <= effect.range;
    case 'projectile':
      return dist <= effect.maxDistance;
    case 'zone':
      return effect.targetSide === 'enemy' &&
        (effect.center === 'self' ? dist <= effect.radius : dist <= AI_WEIGHTS.zoneCastRange);
    case 'status':
      return effect.target === 'enemy' && dist <= (effect.range ?? 420);
    case 'dash':
      if (effect.mode === 'BACKSTEP') return false;
      return (
        dist > Math.max(0, effect.stopDistance ?? 0) &&
        dist <= AI_WEIGHTS.dashCastRange
      );
    default:
      return false;
  }
}

function decideSummon(unit: BattleUnit, context: DecisionContext): UnitCommand {
  let target: BattleUnit | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  // 优先追击最近的敌方英雄本体。
  for (const other of context.units) {
    if (!isAlive(other) || other.teamId === unit.teamId) continue;
    if (other.isSummon) continue;
    const d = distance(unit, other);
    if (
      target === null ||
      d < bestDist ||
      (d === bestDist && other.id < target.id)
    ) {
      target = other;
      bestDist = d;
    }
  }
  // 场上无敌方英雄本体时退化为最近任意敌方单位。
  if (target === null) {
    for (const other of context.units) {
      if (!isAlive(other) || other.teamId === unit.teamId) continue;
      const d = distance(unit, other);
      if (
        target === null ||
        d < bestDist ||
        (d === bestDist && other.id < target.id)
      ) {
        target = other;
        bestDist = d;
      }
    }
  }
  if (target === null) {
    return { unitId: unit.id, moveDir: { x: 0, y: 0 } };
  }

  let castSkillId: string | undefined;
  if (canActNow(unit)) {
    for (const skill of unit.skills) {
      if (skill.effect.kind === 'passive') continue;
      if (!isSkillReady(unit, skill)) continue;
      if (!summonSkillCanHit(skill, bestDist)) continue;
      castSkillId = skill.id;
      break;
    }
  }

  const moveDir =
    bestDist > AI_WEIGHTS.summonEngageRange
      ? steerDirection(unit, { x: target.x, y: target.y }, context.arena)
      : { x: 0, y: 0 };

  const command: UnitCommand = { unitId: unit.id, moveDir };
  if (castSkillId !== undefined) command.castSkillId = castSkillId;
  return command;
}

/* ------------------------------------------------------------------ */
/* 对外入口                                                             */
/* ------------------------------------------------------------------ */

function lookupProfile(
  lookup: PersonalityProfileLookup,
  unitId: string,
): PersonalityProfile | undefined {
  if (lookup instanceof Map) {
    return lookup.get(unitId);
  }
  return (lookup as Readonly<Record<string, PersonalityProfile | undefined>>)[
    unitId
  ];
}

function copyProfile(profile: PersonalityProfile): PersonalityProfile {
  return {
    riskAppetite: profile.riskAppetite,
    teamFocus: profile.teamFocus,
    castStyle: profile.castStyle,
    quirk: profile.quirk,
  };
}

/**
 * 创建 Slice 6 确定性 Utility AI（符合 Slice 4 DecisionProvider 接口）。
 * - 英雄：硬过滤被动/冷却/资源/条件 → 意图效用评分 → 索敌与 3 轴性格/怪癖修正；
 * - 召唤物：追击最近敌方英雄并在可用时释放自身基础攻击；
 * - 无可释放技能时输出确定性移动/绕柱转向；
 * - 零随机、零时间读取、纯内存计算，同上下文必返回同指令。
 */
export function createUtilityAi(
  profilesByUnitId: PersonalityProfileLookup = {},
  options: UtilityAiOptions = {},
): DecisionProvider {
  const defaultProfile = copyProfile(options.defaultProfile ?? DEFAULT_PERSONALITY);

  return {
    decide(context: DecisionContext): readonly UnitCommand[] {
      const commands: UnitCommand[] = [];
      for (const unit of context.units) {
        if (!isAlive(unit)) continue;
        if (unit.isSummon) {
          commands.push(decideSummon(unit, context));
          continue;
        }
        const profile = lookupProfile(profilesByUnitId, unit.id);
        commands.push(
          decideHero(unit, context, profile ? copyProfile(profile) : defaultProfile),
        );
      }
      return commands;
    },
  };
}
