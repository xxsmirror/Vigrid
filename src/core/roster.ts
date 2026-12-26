import { ARCHETYPES } from '../config/archetypes';
import { BALANCE } from '../config/balance';
import { SKILLS_BY_ARCHETYPE } from '../config/skills';
import {
  CAST_STYLES,
  QUIRK_IDS,
  RISK_APPETITES,
  TEAM_FOCUSES,
} from '../types/ai';
import type {
  HeroBuildPersonalityOptions,
  HeroBuildWithPersonality,
  PersonalityProfile,
  BattleUnitSetupWithPersonality,
} from '../types/ai';
import type { FiveStats, Prng } from '../types/combat';
import type {
  ArchetypeConfig,
  ArchetypeId,
  HeroBuildOptions,
  PoolSkillDef,
  SkillSlot,
} from '../types/skills';

/** 固定抽取骨架：1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE（共 6 技能）。 */
export const BUILD_SKELETON: readonly { slot: SkillSlot; count: number }[] = [
  { slot: 'BASIC', count: 1 },
  { slot: 'MOBILITY', count: 1 },
  { slot: 'CORE', count: 3 },
  { slot: 'ULTIMATE', count: 1 },
];

/** 五维属性键固定顺序（零和波动遍历用）。 */
const FIVE_KEYS = ['con', 'str', 'agi', 'int', 'spi'] as const;
type FiveKey = (typeof FIVE_KEYS)[number];

/** 五维单项下限（开启零和波动时保证不低于 5）。 */
const VARIANCE_MIN_STAT = 5;

/** 开启零和波动时的扰动轮数（每轮转移 1~2 点）。 */
const VARIANCE_ROUNDS = 3;

/**
 * 以注入 Prng 生成 [0, length) 内的确定性索引。
 * 仅消费 1 次随机数；length <= 1 时不消费随机数。
 */
function randomIndex(prng: Prng, length: number): number {
  if (length <= 1) return 0;
  const roll = prng.next();
  const normalized = Number.isFinite(roll)
    ? Math.min(0.999999999, Math.max(0, roll))
    : 0;
  return Math.floor(normalized * length);
}

/**
 * 从池中无放回抽取 count 个（部分 Fisher-Yates）。
 * 结果按池内原始顺序返回，保证同 seed 输出稳定。
 */
function drawWithoutReplacement<T>(
  prng: Prng,
  pool: readonly T[],
  count: number,
): T[] {
  const take = Math.min(Math.max(0, Math.floor(count)), pool.length);
  const copy = [...pool];
  for (let i = 0; i < take; i++) {
    const j = i + randomIndex(prng, copy.length - i);
    const current = copy[i];
    copy[i] = copy[j];
    copy[j] = current;
  }
  const chosen = copy.slice(0, take);
  return chosen.sort((a, b) => pool.indexOf(a) - pool.indexOf(b));
}

/** 按固定骨架无放回抽取 6 技能。 */
function drawBuildSkills(prng: Prng, archetype: ArchetypeId): PoolSkillDef[] {
  const pool = SKILLS_BY_ARCHETYPE[archetype];
  const picked: PoolSkillDef[] = [];
  for (const entry of BUILD_SKELETON) {
    const slotPool = pool.filter((skill) => skill.slot === entry.slot);
    picked.push(...drawWithoutReplacement(prng, slotPool, entry.count));
  }
  return picked;
}

/** 轻微零和五维波动：总和保持 100 且单项不低于 5。 */
function applyZeroSumVariance(prng: Prng, base: FiveStats): FiveStats {
  const values: Record<FiveKey, number> = {
    con: base.con,
    str: base.str,
    agi: base.agi,
    int: base.int,
    spi: base.spi,
  };

  for (let round = 0; round < VARIANCE_ROUNDS; round++) {
    const fromKey = FIVE_KEYS[randomIndex(prng, FIVE_KEYS.length)];
    const toKey = FIVE_KEYS[randomIndex(prng, FIVE_KEYS.length)];
    const delta = 1 + randomIndex(prng, 2);
    if (fromKey === toKey) continue;
    if (values[toKey] - delta < VARIANCE_MIN_STAT) continue;
    values[fromKey] += delta;
    values[toKey] -= delta;
  }

  return {
    con: values.con,
    str: values.str,
    agi: values.agi,
    int: values.int,
    spi: values.spi,
  };
}

/**
 * 确定性性格与怪癖生成器（Slice 6）。
 * - 通过注入 Prng 依次抽 3 轴（风险偏好 / 团队视角 / 出手习惯）；
 * - 再从「怪癖池长度 + 1」中抽 1 次，抽中末位表示无怪癖（0～1 个怪癖）；
 * - 共消费 4 次随机数，同 seed 输出稳定。
 */
export function generatePersonality(prng: Prng): PersonalityProfile {
  const riskAppetite =
    RISK_APPETITES[randomIndex(prng, RISK_APPETITES.length)] ?? 'STEADY';
  const teamFocus =
    TEAM_FOCUSES[randomIndex(prng, TEAM_FOCUSES.length)] ?? 'PROTECTOR';
  const castStyle =
    CAST_STYLES[randomIndex(prng, CAST_STYLES.length)] ?? 'BURST_DUMP';
  const quirkDraw = randomIndex(prng, QUIRK_IDS.length + 1);
  const quirk =
    quirkDraw < QUIRK_IDS.length ? (QUIRK_IDS[quirkDraw] ?? null) : null;
  return { riskAppetite, teamFocus, castStyle, quirk };
}

/**
 * 确定性英雄构筑生成器（Slice 5，Slice 6 扩展可选性格）。
 * - 使用注入的 Prng 从该职业技能池无放回抽取 1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE；
 * - 默认不做五维波动（five 与职业原型完全一致）；
 * - options.variance = true 时施加轻微零和波动（总和仍为 100，单项 >= 5）；
 * - options.personality = true 时在技能/五维抽签之后调用 generatePersonality（额外消费 4 次 PRNG）；
 *   传入 PersonalityProfile 则显式附带；缺省 / false 不附带且不消费 PRNG；
 * - 输出可直接喂给 runBattle 的 BattleUnitSetup。
 */
export function generateHeroBuild(
  archetype: ArchetypeId,
  prng: Prng,
  options: HeroBuildOptions & HeroBuildPersonalityOptions = {},
): HeroBuildWithPersonality {
  const config: ArchetypeConfig | undefined = ARCHETYPES[archetype];
  if (!config) {
    throw new Error(`未知职业原型：${String(archetype)}`);
  }

  const skills = drawBuildSkills(prng, archetype);
  const baseFive = config.five;
  const five: FiveStats =
    options.variance === true
      ? applyZeroSumVariance(prng, baseFive)
      : {
          con: baseFive.con,
          str: baseFive.str,
          agi: baseFive.agi,
          int: baseFive.int,
          spi: baseFive.spi,
        };

  let personality: PersonalityProfile | undefined;
  if (options.personality === true) {
    personality = generatePersonality(prng);
  } else if (
    options.personality !== undefined &&
    options.personality !== false
  ) {
    personality = { ...options.personality };
  }

  const setup: BattleUnitSetupWithPersonality = {
    id: options.unitId ?? `${archetype.toLowerCase()}-hero`,
    teamId: options.teamId ?? 'team-a',
    five,
    x: options.x ?? 200,
    y: options.y ?? 250,
    pDef: config.pDef,
    mDef: config.mDef,
    energy: options.energy ?? BALANCE.action.defaultInitialEnergy,
    skills,
    ...(config.summonCap !== undefined ? { summonCap: config.summonCap } : {}),
    ...(personality !== undefined ? { personality } : {}),
  };

  return {
    archetype,
    five,
    pDef: config.pDef,
    mDef: config.mDef,
    ...(config.summonCap !== undefined ? { summonCap: config.summonCap } : {}),
    skills,
    setup,
    ...(personality !== undefined ? { personality } : {}),
  };
}
