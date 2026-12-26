import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { ARCHETYPES, ARCHETYPE_IDS } from '../src/config/archetypes';
import { SKILLS_BY_ARCHETYPE, SKILL_POOL } from '../src/config/skills';
import { runBattle } from '../src/core/engine';
import { createMulberry32 } from '../src/core/prng';
import { generateHeroBuild } from '../src/core/roster';
import { computeActualCdMs, deriveStats, roundTo50 } from '../src/core/stats';
import type { FiveStats } from '../src/types/combat';
import type {
  BattleUnitSetup,
  DecisionContext,
  DecisionProvider,
  SkillDef,
  UnitCommand,
} from '../src/types/entities';
import type {
  BattleEvent,
  BattleResult,
  BattleUnitSnapshot,
} from '../src/types/events';
import type {
  ArchetypeId,
  HeroBuild,
  PoolSkillDef,
  SkillIntent,
  SkillSlot,
} from '../src/types/skills';
import { SKILL_INTENTS } from '../src/types/skills';

/* ------------------------------------------------------------------ */
/* 测试辅助                                                             */
/* ------------------------------------------------------------------ */

function eventsOfType<T extends BattleEvent['type']>(
  events: readonly BattleEvent[],
  type: T,
): Extract<BattleEvent, { type: T }>[] {
  return events.filter(
    (event): event is Extract<BattleEvent, { type: T }> => event.type === type,
  );
}

/** 递归检查任意嵌套结构中的数值均为有限数（零 NaN / 零 Infinity）。 */
function assertAllFinite(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`检测到非有限数值：${path} = ${String(value)}`);
    }
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertAllFinite(entry, `${path}[${index}]`));
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    assertAllFinite(record[key], `${path}.${key}`);
  }
}

function getSkill(id: string): PoolSkillDef {
  const skill = SKILL_POOL.find((entry) => entry.id === id);
  if (!skill) throw new Error(`技能池缺少技能：${id}`);
  return skill;
}

function findFinalUnit(result: BattleResult, unitId: string): BattleUnitSnapshot {
  const snap = result.finalUnits.find((unit) => unit.id === unitId);
  if (!snap) throw new Error(`终局快照缺少单位：${unitId}`);
  return snap;
}

const EXPECTED_ARCHETYPES: Record<
  ArchetypeId,
  { five: FiveStats; pDef: number; mDef: number; summonCap?: number }
> = {
  WARRIOR: {
    five: { con: 30, str: 32, agi: 18, int: 8, spi: 12 },
    pDef: 55,
    mDef: 35,
  },
  ASSASSIN: {
    five: { con: 18, str: 26, agi: 36, int: 10, spi: 10 },
    pDef: 30,
    mDef: 30,
  },
  MAGE: {
    five: { con: 16, str: 8, agi: 18, int: 38, spi: 20 },
    pDef: 25,
    mDef: 45,
  },
  PRIEST: {
    five: { con: 24, str: 10, agi: 14, int: 18, spi: 34 },
    pDef: 40,
    mDef: 50,
  },
  NECROMANCER: {
    five: { con: 18, str: 8, agi: 14, int: 32, spi: 28 },
    pDef: 30,
    mDef: 45,
    summonCap: 3,
  },
};

function knockbackDistanceOf(skill: PoolSkillDef): number {
  const effect = skill.effect;
  if (effect.kind === 'melee' || effect.kind === 'dash') {
    return effect.knockback?.distance ?? 0;
  }
  return 0;
}

function hardControlMsOf(skill: PoolSkillDef): number {
  const effect = skill.effect;
  if (
    effect.kind === 'melee' ||
    effect.kind === 'projectile' ||
    effect.kind === 'zone' ||
    effect.kind === 'dash'
  ) {
    return effect.hardControl?.durationMs ?? 0;
  }
  return 0;
}

function executeConfigOf(skill: PoolSkillDef): { thresholdPct: number; multiplier: number } | null {
  const effect = skill.effect;
  if (
    effect.kind === 'melee' ||
    effect.kind === 'projectile' ||
    effect.kind === 'zone' ||
    effect.kind === 'dash'
  ) {
    return effect.damage?.execute ?? null;
  }
  return null;
}

function shieldGrantOf(skill: PoolSkillDef): number {
  const effect = skill.effect;
  if (effect.kind === 'shield') return effect.amount;
  if (effect.kind === 'status') {
    let total = 0;
    for (const status of effect.statuses) {
      if (status.kind === 'shield') total += status.shieldAmount;
    }
    return total;
  }
  return 0;
}

/** 高血量木桩：CON=100 → maxHp 3000、mass 3、零防御、零闪避。 */
const DUMMY_FIVE: FiveStats = { con: 100, str: 0, agi: 0, int: 0, spi: 0 };

interface CasterOptions {
  id?: string;
  teamId?: string;
  hp?: number;
  energy?: number;
}

function makeCaster(
  archetype: ArchetypeId,
  skills: readonly SkillDef[],
  x: number,
  y: number,
  options: CasterOptions = {},
): BattleUnitSetup {
  const config = ARCHETYPES[archetype];
  const derived = deriveStats(config.five);
  return {
    id: options.id ?? 'hero',
    teamId: options.teamId ?? 'team-a',
    five: { ...config.five },
    x,
    y,
    pDef: config.pDef,
    mDef: config.mDef,
    energy: options.energy ?? 100,
    hp: options.hp ?? Math.max(1, Math.floor(derived.maxHp / 2)),
    skills,
    ...(config.summonCap !== undefined ? { summonCap: config.summonCap } : {}),
  };
}

interface DummyOptions {
  id?: string;
  teamId?: string;
  hp?: number;
  skills?: readonly SkillDef[];
}

function makeDummy(
  x: number,
  y: number,
  options: DummyOptions = {},
): BattleUnitSetup {
  return {
    id: options.id ?? 'dummy',
    teamId: options.teamId ?? 'team-b',
    five: { ...DUMMY_FIVE },
    x,
    y,
    pDef: 0,
    mDef: 0,
    energy: 100,
    skills: options.skills ?? [],
    ...(options.hp !== undefined ? { hp: options.hp } : {}),
  };
}

interface StatusTrace {
  id: string;
  kind: string;
  remainingMs: number;
}

interface UnitTrace {
  id: string;
  teamId: string;
  isSummon: boolean;
  ownerId: string | null;
  alive: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  shield: number;
  summonCap: number;
  lifestealRate: number;
  thornsRate: number;
  critRate: number;
  haste: number;
  healShieldMult: number;
  physAtk: number;
  magicAtk: number;
  statuses: StatusTrace[];
}

function traceUnits(context: DecisionContext): UnitTrace[] {
  return context.units.map((unit) => ({
    id: unit.id,
    teamId: unit.teamId,
    isSummon: unit.isSummon,
    ownerId: unit.ownerId,
    alive: !unit.despawned && unit.hp > 0 && unit.actionState !== 'DEAD',
    x: unit.x,
    y: unit.y,
    z: unit.z,
    radius: unit.radius,
    shield: unit.shield,
    summonCap: unit.summonCap,
    lifestealRate: unit.lifestealRate,
    thornsRate: unit.thornsRate,
    critRate: unit.critRate,
    haste: unit.derived.haste,
    healShieldMult: unit.derived.healShieldMult,
    physAtk: unit.derived.physAtk,
    magicAtk: unit.derived.magicAtk,
    statuses: unit.statuses.map((status) => ({
      id: status.id,
      kind: status.kind,
      remainingMs: status.remainingMs,
    })),
  }));
}

interface Recorder {
  provider: DecisionProvider;
  frames: Map<number, UnitTrace[]>;
  maxZ: Map<string, number>;
  maxShield: Map<string, number>;
  peakSummonsByOwner: Map<string, number>;
  flags: { outOfBounds: boolean; nonFinite: boolean };
}

/**
 * 脚本化决策录制器：在每 Tick 决策前采样快照并审计边界/非有限数值/护盾峰值/召唤物峰值。
 * keepFrames=false 时不落盘逐 Tick 快照以降低 45 技能冒烟的内存占用。
 */
function makeRecorder(
  handler: (context: DecisionContext) => readonly UnitCommand[],
  options: { keepFrames?: boolean } = {},
): Recorder {
  const keepFrames = options.keepFrames !== false;
  const frames = new Map<number, UnitTrace[]>();
  const maxZ = new Map<string, number>();
  const maxShield = new Map<string, number>();
  const peakSummonsByOwner = new Map<string, number>();
  const flags = { outOfBounds: false, nonFinite: false };
  const provider: DecisionProvider = {
    decide(context) {
      if (keepFrames) frames.set(context.tick, traceUnits(context));
      const arena = context.arena;
      const summonCounts = new Map<string, number>();
      for (const unit of context.units) {
        if (
          !Number.isFinite(unit.x) ||
          !Number.isFinite(unit.y) ||
          !Number.isFinite(unit.z) ||
          !Number.isFinite(unit.shield)
        ) {
          flags.nonFinite = true;
        }
        const safeZ = Number.isFinite(unit.z) ? unit.z : 0;
        const safeShield = Number.isFinite(unit.shield) ? unit.shield : 0;
        maxZ.set(unit.id, Math.max(maxZ.get(unit.id) ?? 0, safeZ));
        maxShield.set(unit.id, Math.max(maxShield.get(unit.id) ?? 0, safeShield));

        const alive = !unit.despawned && unit.hp > 0 && unit.actionState !== 'DEAD';
        if (!alive) continue;
        const eps = 1e-6;
        if (
          unit.x < unit.radius - eps ||
          unit.x > arena.width - unit.radius + eps ||
          unit.y < unit.radius - eps ||
          unit.y > arena.height - unit.radius + eps
        ) {
          flags.outOfBounds = true;
        }
        if (unit.isSummon && unit.ownerId !== null) {
          summonCounts.set(unit.ownerId, (summonCounts.get(unit.ownerId) ?? 0) + 1);
        }
      }
      for (const [ownerId, count] of summonCounts) {
        peakSummonsByOwner.set(
          ownerId,
          Math.max(peakSummonsByOwner.get(ownerId) ?? 0, count),
        );
      }
      return handler(context);
    },
  };
  return { provider, frames, maxZ, maxShield, peakSummonsByOwner, flags };
}

function traceAt(recorder: Recorder, tick: number, unitId: string): UnitTrace {
  const frame = recorder.frames.get(tick);
  const trace = frame?.find((unit) => unit.id === unitId);
  if (!trace) throw new Error(`未找到单位 ${unitId} 在 tick ${tick} 的快照`);
  return trace;
}

/** 45 技能通用冒烟布局：y=150 避开双石柱，木桩始终位于更近的射程/弹道路径上。 */
function layoutFor(skill: PoolSkillDef): {
  casterX: number;
  dummyX: number;
  y: number;
} {
  const effect = skill.effect;
  if (effect.kind === 'dash') {
    if (effect.mode === 'BACKSTEP') {
      return { casterX: 400, dummyX: 280, y: 150 };
    }
    return { casterX: 120, dummyX: 340, y: 150 };
  }
  if (effect.kind === 'projectile') {
    return { casterX: 300, dummyX: 480, y: 150 };
  }
  return { casterX: 300, dummyX: 360, y: 150 };
}

/* ------------------------------------------------------------------ */
/* 1. 静态完整性校验                                                    */
/* ------------------------------------------------------------------ */

describe('Slice 5 静态完整性校验', () => {
  it('5 大职业原型面板数值精确且五维总和严格 = 100', () => {
    expect([...ARCHETYPE_IDS]).toEqual([
      'WARRIOR',
      'ASSASSIN',
      'MAGE',
      'PRIEST',
      'NECROMANCER',
    ]);
    for (const archetype of ARCHETYPE_IDS) {
      const config = ARCHETYPES[archetype];
      const expected = EXPECTED_ARCHETYPES[archetype];
      expect(config.id).toBe(archetype);
      expect(config.name.length).toBeGreaterThan(0);
      expect(config.role.length).toBeGreaterThan(0);
      expect(config.five).toEqual(expected.five);
      expect(config.pDef).toBe(expected.pDef);
      expect(config.mDef).toBe(expected.mDef);
      expect(config.summonCap).toBe(expected.summonCap);

      const values = [
        config.five.con,
        config.five.str,
        config.five.agi,
        config.five.int,
        config.five.spi,
      ];
      expect(values.every((v) => Number.isInteger(v) && v >= 0)).toBe(true);
      expect(values.reduce((sum, v) => sum + v, 0), `${archetype} 五维总和`).toBe(100);
    }
  });

  it('全池共 45 技能 ID 全局唯一，每职业 9 个且槽位严格 1/2/4/2 并满足抽取骨架', () => {
    expect(SKILL_POOL.length).toBe(45);
    const ids = new Set(SKILL_POOL.map((skill) => skill.id));
    expect(ids.size).toBe(45);

    for (const archetype of ARCHETYPE_IDS) {
      const pool = SKILLS_BY_ARCHETYPE[archetype];
      expect(pool.length, `${archetype} 技能数`).toBe(9);
      const counts: Record<SkillSlot, number> = {
        BASIC: 0,
        MOBILITY: 0,
        CORE: 0,
        ULTIMATE: 0,
      };
      for (const skill of pool) {
        expect(skill.archetype, `${skill.id} archetype`).toBe(archetype);
        expect(skill.name.length, `${skill.id} name`).toBeGreaterThan(0);
        expect(SKILL_POOL.includes(skill), `${skill.id} 应在全池中`).toBe(true);
        counts[skill.slot] += 1;
      }
      expect(counts, `${archetype} 槽位配比`).toEqual({
        BASIC: 1,
        MOBILITY: 2,
        CORE: 4,
        ULTIMATE: 2,
      });
      // 抽取骨架需求：1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE
      expect(counts.BASIC).toBeGreaterThanOrEqual(1);
      expect(counts.MOBILITY).toBeGreaterThanOrEqual(1);
      expect(counts.CORE).toBeGreaterThanOrEqual(3);
      expect(counts.ULTIMATE).toBeGreaterThanOrEqual(1);
    }

    const flattened = ARCHETYPE_IDS.flatMap((archetype) =>
      SKILLS_BY_ARCHETYPE[archetype].map((skill) => skill.id),
    );
    expect(flattened).toEqual(SKILL_POOL.map((skill) => skill.id));
  });

  it('所有时间参数均为 50ms 非负整数倍且每个技能 intents 合法完备', () => {
    const validIntents = new Set<SkillIntent>(SKILL_INTENTS);
    const usedIntents = new Set<SkillIntent>();

    for (const skill of SKILL_POOL) {
      const timings: Array<[string, number]> = [
        ['windupMs', skill.windupMs],
        ['recoveryMs', skill.recoveryMs],
        ['cooldownMs', skill.cooldownMs],
      ];
      for (const [field, value] of timings) {
        expect(Number.isInteger(value), `${skill.id}.${field}=${value}`).toBe(true);
        expect(value, `${skill.id}.${field} 不得为负`).toBeGreaterThanOrEqual(0);
        expect(value % BALANCE.cooldown.alignMs, `${skill.id}.${field} 需对齐 50ms`).toBe(0);
      }
      expect(Number.isFinite(skill.energyCost) && skill.energyCost >= 0).toBe(true);

      expect(skill.intents.length, `${skill.id} 至少 1 个意图标签`).toBeGreaterThanOrEqual(1);
      expect(new Set(skill.intents).size, `${skill.id} 意图标签重复`).toBe(skill.intents.length);
      for (const intent of skill.intents) {
        expect(validIntents.has(intent), `${skill.id} 非法意图 ${String(intent)}`).toBe(true);
        usedIntents.add(intent);
      }
    }

    // 全部 10 个意图标签在全池中均有使用
    expect([...usedIntents].sort()).toEqual([...SKILL_INTENTS].sort());
  });

  it('防崩铁律：神官可打断大奶/净化/厚盾、死灵质变被动、重装击退、刺客打断斩杀、法师弹道区域', () => {
    // PRIEST：治疗主动前摇 500~600ms（可打断）、含净化、CORE 短时厚盾
    const priestHeals = SKILLS_BY_ARCHETYPE.PRIEST.filter(
      (skill) => skill.effect.kind === 'heal',
    );
    expect(priestHeals.length).toBeGreaterThanOrEqual(2);
    for (const skill of priestHeals) {
      expect(skill.windupMs, `${skill.id} 治疗前摇需落在 500~600ms`).toBeGreaterThanOrEqual(500);
      expect(skill.windupMs, `${skill.id} 治疗前摇需落在 500~600ms`).toBeLessThanOrEqual(600);
    }
    expect(SKILLS_BY_ARCHETYPE.PRIEST.some((skill) => skill.effect.kind === 'cleanse')).toBe(true);
    const priestCoreShield = SKILLS_BY_ARCHETYPE.PRIEST.find(
      (skill) => skill.slot === 'CORE' && skill.effect.kind === 'shield',
    );
    if (!priestCoreShield || priestCoreShield.effect.kind !== 'shield') {
      throw new Error('神官缺少 CORE 护盾技能');
    }
    expect(priestCoreShield.windupMs).toBeLessThanOrEqual(100);
    // 护盾技能最终值会在引擎内乘施法者 healShieldMult 与死斗衰减，基础值定为 180
    expect(priestCoreShield.effect.amount).toBe(180);
    expect(priestCoreShield.effect.durationMs).toBeLessThanOrEqual(2000);

    // NECROMANCER：恰 1 个质变被动使召唤上限 3 → 4；mass=0.2；5%/s 自然掉血
    const necroPassives = SKILLS_BY_ARCHETYPE.NECROMANCER.filter(
      (skill) => skill.effect.kind === 'passive',
    );
    expect(necroPassives.length).toBe(1);
    const necroPassive = necroPassives[0];
    if (!necroPassive || necroPassive.effect.kind !== 'passive') {
      throw new Error('死灵质变被动缺失');
    }
    expect(necroPassive.effect.summonCapBonus).toBe(1);
    expect(
      (ARCHETYPES.NECROMANCER.summonCap ?? BALANCE.summon.maxCount) + 1,
    ).toBe(BALANCE.summon.maxCountWithPassive);
    expect(BALANCE.summon.maxCountWithPassive).toBe(4);
    expect(BALANCE.summon.mass).toBe(0.2);
    const decayPerSec =
      BALANCE.summon.heartbeatHpLossRatio / (BALANCE.time.heartbeatMs / 1000);
    expect(decayPerSec).toBeCloseTo(0.05, 10);
    expect(
      SKILLS_BY_ARCHETYPE.NECROMANCER.filter((skill) => skill.effect.kind === 'summon').length,
    ).toBeGreaterThanOrEqual(2);

    // WARRIOR：存在撞墙级击退技
    expect(SKILLS_BY_ARCHETYPE.WARRIOR.some((skill) => knockbackDistanceOf(skill) >= 100)).toBe(
      true,
    );

    // ASSASSIN：低前摇打断技 + 残血斩杀技
    expect(
      SKILLS_BY_ARCHETYPE.ASSASSIN.some(
        (skill) => skill.windupMs <= 50 && hardControlMsOf(skill) > 0,
      ),
    ).toBe(true);
    const executeSkill = SKILLS_BY_ARCHETYPE.ASSASSIN.find(
      (skill) => executeConfigOf(skill) !== null,
    );
    expect(executeSkill).toBeDefined();
    const executeCfg = executeSkill ? executeConfigOf(executeSkill) : null;
    expect(executeCfg).not.toBeNull();
    expect(executeCfg?.thresholdPct ?? 0).toBeGreaterThan(0);
    expect(executeCfg?.thresholdPct ?? 0).toBeLessThan(1);
    expect(executeCfg?.multiplier ?? 0).toBeGreaterThan(1);

    // MAGE：弹道 + 地面区域 AoE
    expect(SKILLS_BY_ARCHETYPE.MAGE.some((skill) => skill.effect.kind === 'projectile')).toBe(
      true,
    );
    expect(SKILLS_BY_ARCHETYPE.MAGE.some((skill) => skill.effect.kind === 'zone')).toBe(true);

    // 5 职业各含 1 个开局常驻质变被动（ULTIMATE 槽位，全零时间/耗能且忽略 GCD）
    for (const archetype of ARCHETYPE_IDS) {
      const passives = SKILLS_BY_ARCHETYPE[archetype].filter(
        (skill) => skill.effect.kind === 'passive',
      );
      expect(passives.length, `${archetype} 被动数量`).toBe(1);
      const passive = passives[0];
      if (!passive) throw new Error(`${archetype} 缺失质变被动`);
      expect(passive.slot).toBe('ULTIMATE');
      expect(passive.windupMs).toBe(0);
      expect(passive.recoveryMs).toBe(0);
      expect(passive.energyCost).toBe(0);
      expect(passive.cooldownMs).toBe(0);
      expect(passive.ignoresGcd).toBe(true);
    }

    // 位移三模式在全池均有覆盖
    const dashModes = new Set<string>();
    for (const skill of SKILL_POOL) {
      if (skill.effect.kind === 'dash') dashModes.add(skill.effect.mode);
    }
    expect(dashModes.has('DASH_TO_TARGET')).toBe(true);
    expect(dashModes.has('LEAP_TO_TARGET')).toBe(true);
    expect(dashModes.has('BACKSTEP')).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 确定性盲盒抽签测试                                                */
/* ------------------------------------------------------------------ */

describe('确定性英雄构筑生成器 generateHeroBuild', () => {
  it('同一 archetype + seed 连续生成两次 HeroBuild 深度相等', () => {
    for (const archetype of ARCHETYPE_IDS) {
      const first = generateHeroBuild(archetype, createMulberry32(12345));
      const second = generateHeroBuild(archetype, createMulberry32(12345));
      expect(first).toEqual(second);

      const variedFirst = generateHeroBuild(archetype, createMulberry32(54321), {
        variance: true,
      });
      const variedSecond = generateHeroBuild(archetype, createMulberry32(54321), {
        variance: true,
      });
      expect(variedFirst).toEqual(variedSecond);
    }
  });

  it('每次抽签严格满足 1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE 无重复且 setup 对齐原型', () => {
    for (const archetype of ARCHETYPE_IDS) {
      const config = ARCHETYPES[archetype];
      const pool = SKILLS_BY_ARCHETYPE[archetype];
      for (let seed = 1; seed <= 40; seed++) {
        const label = `${archetype}#${seed}`;
        const build = generateHeroBuild(archetype, createMulberry32(seed));

        expect(build.archetype, label).toBe(archetype);
        expect(build.skills.length, `${label} 技能数`).toBe(6);
        expect(new Set(build.skills.map((s) => s.id)).size, `${label} 技能不得重复`).toBe(6);

        const counts: Record<SkillSlot, number> = {
          BASIC: 0,
          MOBILITY: 0,
          CORE: 0,
          ULTIMATE: 0,
        };
        for (const skill of build.skills) {
          expect(skill.archetype, `${label} 技能职业`).toBe(archetype);
          expect(pool.includes(skill), `${label} 技能须来自本职业池`).toBe(true);
          counts[skill.slot] += 1;
        }
        expect(counts, `${label} 抽取骨架`).toEqual({
          BASIC: 1,
          MOBILITY: 1,
          CORE: 3,
          ULTIMATE: 1,
        });

        expect(build.five, `${label} 默认无波动`).toEqual(config.five);
        expect(build.pDef).toBe(config.pDef);
        expect(build.mDef).toBe(config.mDef);
        expect(build.summonCap).toBe(config.summonCap);

        // setup 可直接喂给 runBattle
        expect(build.setup.id).toBe(`${archetype.toLowerCase()}-hero`);
        expect(build.setup.teamId).toBe('team-a');
        expect(build.setup.x).toBe(200);
        expect(build.setup.y).toBe(250);
        expect(BALANCE.action.defaultInitialEnergy).toBe(30);
        expect(build.setup.energy).toBe(BALANCE.action.defaultInitialEnergy);
        expect(build.setup.five).toEqual(build.five);
        expect(build.setup.pDef).toBe(config.pDef);
        expect(build.setup.mDef).toBe(config.mDef);
        expect(build.setup.summonCap).toBe(config.summonCap);
        expect(build.setup.skills).toEqual(build.skills);
      }
    }
  });

  it('同职业多个不同 seed 能产出不同的核心主动/大招组合', () => {
    const coreUltSignature = (build: HeroBuild): string =>
      build.skills
        .filter((skill) => skill.slot === 'CORE' || skill.slot === 'ULTIMATE')
        .map((skill) => skill.id)
        .sort()
        .join('|');
    const fullSignature = (build: HeroBuild): string =>
      build.skills
        .map((skill) => skill.id)
        .sort()
        .join('|');

    for (const archetype of ARCHETYPE_IDS) {
      const coreUltSet = new Set<string>();
      const fullSet = new Set<string>();
      for (let seed = 1; seed <= 32; seed++) {
        const build = generateHeroBuild(archetype, createMulberry32(seed * 7919 + 17));
        coreUltSet.add(coreUltSignature(build));
        fullSet.add(fullSignature(build));
      }
      expect(coreUltSet.size, `${archetype} 核心/大招组合多样性`).toBeGreaterThan(1);
      expect(fullSet.size, `${archetype} 完整构筑多样性`).toBeGreaterThan(1);
    }
  });

  it('五维波动默认关闭；开启后仍总和 100、单项 >= 5、单次偏离 <= 6 且不改变技能抽签', () => {
    const keys = ['con', 'str', 'agi', 'int', 'spi'] as const;
    for (const archetype of ARCHETYPE_IDS) {
      const base = ARCHETYPES[archetype].five;
      const variants = new Set<string>();
      for (let seed = 1; seed <= 24; seed++) {
        const label = `${archetype}#${seed}`;
        const plain = generateHeroBuild(archetype, createMulberry32(seed));
        expect(plain.five, `${label} 默认不波动`).toEqual(base);

        const varied = generateHeroBuild(archetype, createMulberry32(seed), {
          variance: true,
        });
        // 技能在五维波动之前抽取，同 seed 下技能完全一致
        expect(varied.skills, `${label} 波动不改变技能`).toEqual(plain.skills);

        const values = [
          varied.five.con,
          varied.five.str,
          varied.five.agi,
          varied.five.int,
          varied.five.spi,
        ];
        expect(
          values.every((v) => Number.isInteger(v) && v >= 5),
          `${label} 波动后单项应 >= 5`,
        ).toBe(true);
        expect(values.reduce((sum, v) => sum + v, 0), `${label} 零和总和`).toBe(100);
        for (const key of keys) {
          expect(
            Math.abs(varied.five[key] - base[key]),
            `${label}.${key} 单次偏离上限`,
          ).toBeLessThanOrEqual(6);
        }
        expect(varied.setup.five).toEqual(varied.five);
        variants.add(values.join(','));
      }
      expect(variants.size, `${archetype} 开启波动应产生多种分布`).toBeGreaterThan(1);
    }
  });

  it('支持自定义 unitId / teamId / 坐标 / 能量，未知职业抛错', () => {
    const build = generateHeroBuild('PRIEST', createMulberry32(7), {
      unitId: 'priest-x',
      teamId: 'team-b',
      x: 123,
      y: 456,
      energy: 42,
    });
    expect(build.setup.id).toBe('priest-x');
    expect(build.setup.teamId).toBe('team-b');
    expect(build.setup.x).toBe(123);
    expect(build.setup.y).toBe(456);
    expect(build.setup.energy).toBe(42);
    const fullEnergy = generateHeroBuild('MAGE', createMulberry32(7), { energy: 100 });
    expect(fullEnergy.setup.energy).toBe(100);
    expect(() => generateHeroBuild('BOGUS' as ArchetypeId, createMulberry32(1))).toThrow();
  });

  it('generateHeroBuild 产物可直接驱动 runBattle 且首技能正常启动施法', () => {
    const build = generateHeroBuild('MAGE', createMulberry32(99), { x: 200, y: 150 });
    const basic = build.skills.find((skill) => skill.slot === 'BASIC');
    if (!basic) throw new Error('构筑缺少 BASIC 技能');
    const dummy = makeDummy(480, 150);
    const recorder = makeRecorder(
      (context) =>
        context.tick === 0
          ? [{ unitId: build.setup.id, castSkillId: basic.id }]
          : [],
      { keepFrames: false },
    );
    const result = runBattle({
      seed: 20260501,
      units: [build.setup, dummy],
      decisionProvider: recorder.provider,
      recordEvents: true,
    });
    assertAllFinite(result);
    expect(recorder.flags.nonFinite).toBe(false);
    expect(recorder.flags.outOfBounds).toBe(false);
    expect(
      eventsOfType(result.events, 'CAST_START').some(
        (event) => event.casterId === build.setup.id && event.skillId === basic.id,
      ),
    ).toBe(true);
    expect(result.finalUnits.some((unit) => unit.id === build.setup.id)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 45 技能全量引擎冒烟测试                                           */
/* ------------------------------------------------------------------ */

function assertGenericSmoke(skill: PoolSkillDef): void {
  const label = `[${skill.id}]`;
  const layout = layoutFor(skill);
  const caster = makeCaster(skill.archetype, [skill], layout.casterX, layout.y);
  const dummy = makeDummy(layout.dummyX, layout.y);
  const recorder = makeRecorder(
    (context) =>
      context.tick === 0
        ? [{ unitId: 'hero', castSkillId: skill.id }]
        : [],
    { keepFrames: false },
  );
  const result = runBattle({
    seed: 20260501,
    units: [caster, dummy],
    decisionProvider: recorder.provider,
    recordEvents: true,
  });
  const events = result.events;

  // 零报错 / 零 NaN / 位移不出界
  assertAllFinite(result);
  expect(recorder.flags.nonFinite, `${label} 战场出现非有限数值`).toBe(false);
  expect(recorder.flags.outOfBounds, `${label} 存在出界存活单位`).toBe(false);
  const arenaCfg = BALANCE.arena;
  const eps = 1e-6;
  for (const snap of result.finalUnits) {
    expect(snap.x, `${label} ${snap.id} 终局 x 下界`).toBeGreaterThanOrEqual(snap.radius - eps);
    expect(snap.x, `${label} ${snap.id} 终局 x 上界`).toBeLessThanOrEqual(
      arenaCfg.width - snap.radius + eps,
    );
    expect(snap.y, `${label} ${snap.id} 终局 y 下界`).toBeGreaterThanOrEqual(snap.radius - eps);
    expect(snap.y, `${label} ${snap.id} 终局 y 上界`).toBeLessThanOrEqual(
      arenaCfg.height - snap.radius + eps,
    );
  }

  // 每个技能都必须真正进入 ACTIVE 判定帧
  expect(
    eventsOfType(events, 'CAST_ACTIVATE').some(
      (event) => event.casterId === 'hero' && event.skillId === skill.id,
    ),
    `${label} 未触发 CAST_ACTIVATE`,
  ).toBe(true);

  const effect = skill.effect;
  switch (effect.kind) {
    case 'melee': {
      if (effect.damage) {
        const hits = eventsOfType(events, 'DAMAGE').filter(
          (event) =>
            event.skillId === skill.id &&
            event.sourceId === 'hero' &&
            event.targetId === 'dummy',
        );
        expect(hits.length, `${label} 近战应命中木桩`).toBeGreaterThan(0);
      }
      return;
    }

    case 'dash': {
      const heroFinal = findFinalUnit(result, 'hero');
      if (effect.mode === 'BACKSTEP') {
        expect(heroFinal.x, `${label} 后撤应远离目标（x 增大）`).toBeGreaterThan(
          layout.casterX,
        );
      } else {
        expect(heroFinal.x, `${label} 突进应靠近目标（x 增大）`).toBeGreaterThan(
          layout.casterX,
        );
      }
      if (effect.selfStatuses && effect.selfStatuses.length > 0) {
        const selfApplied = eventsOfType(events, 'STATUS_APPLY').filter(
          (event) => event.targetId === 'hero',
        );
        expect(
          selfApplied.length,
          `${label} 位移附带自身状态应生效`,
        ).toBeGreaterThanOrEqual(effect.selfStatuses.length);
      }
      if (effect.mode === 'LEAP_TO_TARGET') {
        expect(
          recorder.maxZ.get('hero') ?? 0,
          `${label} 跳劈最大高度应达到越障阈值`,
        ).toBeGreaterThanOrEqual(BALANCE.spatial.airbornePassZ);
        expect(heroFinal.z, `${label} 跳劈终局应精确落地 z=0`).toBe(0);
      }
      if ((effect.range ?? 0) > 0 && effect.damage) {
        const hits = eventsOfType(events, 'DAMAGE').filter(
          (event) =>
            event.skillId === skill.id &&
            event.sourceId === 'hero' &&
            event.targetId === 'dummy',
        );
        expect(hits.length, `${label} 位移落地应命中木桩`).toBeGreaterThan(0);
      }
      return;
    }

    case 'projectile': {
      const spawns = eventsOfType(events, 'PROJECTILE_SPAWN').filter(
        (event) => event.skillId === skill.id && event.ownerId === 'hero',
      );
      expect(spawns.length, `${label} 应生成弹道`).toBeGreaterThan(0);
      const hits = eventsOfType(events, 'PROJECTILE_HIT').filter(
        (event) => event.skillId === skill.id && event.targetId === 'dummy',
      );
      expect(hits.length, `${label} 弹道应命中木桩`).toBeGreaterThan(0);
      return;
    }

    case 'zone': {
      const spawns = eventsOfType(events, 'ZONE_SPAWN').filter(
        (event) => event.skillId === skill.id && event.ownerId === 'hero',
      );
      expect(spawns.length, `${label} 应生成地面区域`).toBeGreaterThan(0);
      const ticks = eventsOfType(events, 'ZONE_TICK').filter(
        (event) => event.skillId === skill.id && event.affectedIds.includes('dummy'),
      );
      expect(ticks.length, `${label} 地面区域应覆盖木桩`).toBeGreaterThan(0);
      return;
    }

    case 'summon': {
      const expectedCount = Math.max(1, Math.floor(effect.count ?? 1));
      const spawns = eventsOfType(events, 'SUMMON_SPAWN').filter(
        (event) => event.ownerId === 'hero',
      );
      expect(spawns.length, `${label} 召唤数量`).toBe(expectedCount);
      const firstSpawn = spawns[0];
      if (!firstSpawn) throw new Error(`${label} 未生成召唤物`);
      const decays = eventsOfType(events, 'SUMMON_DECAY').filter(
        (event) => event.ownerId === 'hero',
      );
      expect(decays.length, `${label} 召唤物应发生自然衰减`).toBeGreaterThan(0);
      expect(decays[0]?.amount, `${label} 首次衰减量`).toBe(
        Math.round(firstSpawn.maxHp * BALANCE.summon.heartbeatHpLossRatio),
      );
      for (const snap of result.finalUnits.filter((unit) => unit.isSummon)) {
        expect(snap.mass, `${label} 召唤物 mass`).toBeCloseTo(BALANCE.summon.mass, 10);
      }
      return;
    }

    case 'shield': {
      expect(recorder.maxShield.get('hero') ?? 0, `${label} 护盾未生效`).toBeGreaterThanOrEqual(
        effect.amount,
      );
      return;
    }

    case 'heal': {
      const heals = eventsOfType(events, 'HEAL').filter(
        (event) =>
          event.sourceId === 'hero' &&
          event.sourceKind === 'skill' &&
          event.result.actualHeal > 0,
      );
      expect(heals.length, `${label} 应触发有效治疗`).toBeGreaterThan(0);
      return;
    }

    case 'status': {
      const grant = shieldGrantOf(skill);
      if (grant > 0) {
        expect(
          recorder.maxShield.get('hero') ?? 0,
          `${label} 状态类护盾未生效`,
        ).toBeGreaterThanOrEqual(grant);
      }
      const applied = eventsOfType(events, 'STATUS_APPLY').filter(
        (event) => event.sourceId === 'hero',
      );
      if (effect.target === 'enemy') {
        expect(
          applied.some((event) => event.targetId === 'dummy'),
          `${label} 应对敌方施加减益`,
        ).toBe(true);
      } else {
        expect(
          applied.filter((event) => event.targetId === 'hero').length,
          `${label} 应对己方施加状态`,
        ).toBeGreaterThanOrEqual(effect.statuses.length);
      }
      return;
    }

    case 'cleanse':
    case 'passive': {
      // 仅验证可正常施法激活；净化生效与被动质变在专项用例中验证
      return;
    }
  }
}

describe('45 技能全量引擎冒烟测试', () => {
  it('逐一释放全部 45 个技能：零报错、零 NaN、位移不出界、分类事件正确', () => {
    const executed: string[] = [];
    for (const skill of SKILL_POOL) {
      assertGenericSmoke(skill);
      executed.push(skill.id);
    }
    expect(executed.length).toBe(45);
    expect(new Set(executed).size).toBe(45);
    expect([...executed].sort()).toEqual(SKILL_POOL.map((skill) => skill.id).sort());
  });
});

/* ------------------------------------------------------------------ */
/* 4. 关键机制专项验证                                                  */
/* ------------------------------------------------------------------ */

describe('关键机制专项验证', () => {
  it('位移：突进停在停止距离、后撤被墙钳位、后撤附带格挡、跳劈带伪 Z 轴并精确落地', () => {
    // 破阵冲锋：120 → 340（间距 220，stopDistance 60 → 位移 160，落点 x=280）
    {
      const charge = getSkill('warrior_charge');
      const caster = makeCaster('WARRIOR', [charge], 120, 150);
      const dummy = makeDummy(340, 150);
      const recorder = makeRecorder(
        (context) =>
          context.tick === 0 ? [{ unitId: 'hero', castSkillId: charge.id }] : [],
        { keepFrames: false },
      );
      const result = runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const hero = findFinalUnit(result, 'hero');
      const target = findFinalUnit(result, 'dummy');
      expect(hero.x).toBeCloseTo(280, 5);
      expect(hero.y).toBeCloseTo(150, 5);
      expect(recorder.flags.outOfBounds).toBe(false);
      const hits = eventsOfType(result.events, 'DAMAGE').filter(
        (event) => event.skillId === charge.id && event.targetId === 'dummy',
      );
      expect(hits.length).toBeGreaterThan(0);
      const stun = eventsOfType(result.events, 'STATUS_APPLY').find(
        (event) => event.targetId === 'dummy' && event.kind === 'stun',
      );
      expect(stun?.durationMs).toBe(300);
      // 击退（85 / mass 3）把木桩推离原位
      expect(target.x).toBeGreaterThan(340);
    }

    // 闪现：x=30 朝右侧敌人后撤 180 → 越过左墙被 clamp 到 x=radius=20
    {
      const blink = getSkill('mage_blink');
      const caster = makeCaster('MAGE', [blink], 30, 150);
      const dummy = makeDummy(200, 150);
      const recorder = makeRecorder(
        (context) =>
          context.tick === 0 ? [{ unitId: 'hero', castSkillId: blink.id }] : [],
        { keepFrames: false },
      );
      const result = runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const hero = findFinalUnit(result, 'hero');
      expect(hero.radius).toBe(BALANCE.spatial.heroRadius);
      expect(hero.x).toBeCloseTo(hero.radius, 5);
      expect(hero.y).toBeCloseTo(150, 5);
      expect(recorder.flags.outOfBounds).toBe(false);
    }

    // 盾卫撤步：向后撤 110 并附带格挡
    {
      const step = getSkill('warrior_bulwark_step');
      const caster = makeCaster('WARRIOR', [step], 400, 150);
      const dummy = makeDummy(280, 150);
      const recorder = makeRecorder(
        (context) =>
          context.tick === 0 ? [{ unitId: 'hero', castSkillId: step.id }] : [],
        { keepFrames: false },
      );
      const result = runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const hero = findFinalUnit(result, 'hero');
      expect(hero.x).toBeCloseTo(510, 5);
      const block = eventsOfType(result.events, 'STATUS_APPLY').find(
        (event) => event.targetId === 'hero' && event.kind === 'block',
      );
      expect(block).toBeDefined();
    }

    // 暗影跳劈：伪 Z 轴达到越障阈值、终局精确落地、落地命中木桩
    {
      const leap = getSkill('necro_shadow_leap');
      expect(leap.effect.kind).toBe('dash');
      const caster = makeCaster('NECROMANCER', [leap], 120, 150);
      const dummy = makeDummy(340, 150);
      const recorder = makeRecorder(
        (context) =>
          context.tick === 0 ? [{ unitId: 'hero', castSkillId: leap.id }] : [],
        { keepFrames: false },
      );
      const result = runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const hero = findFinalUnit(result, 'hero');
      expect(hero.x).toBeCloseTo(270, 5);
      expect(recorder.maxZ.get('hero') ?? 0).toBeGreaterThanOrEqual(
        BALANCE.spatial.airbornePassZ,
      );
      expect(hero.z).toBe(0);
      expect(recorder.flags.outOfBounds).toBe(false);
      expect(
        eventsOfType(result.events, 'DAMAGE').some(
          (event) => event.skillId === leap.id && event.targetId === 'dummy',
        ),
      ).toBe(true);
    }
  });

  it('净化祷言：清除可净化 DoT 并触发 STATUS_EXPIRE，后续心跳不再受到 DoT 伤害', () => {
    const poisonStrike: SkillDef = {
      id: 'test-poison-strike',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 0,
      cooldownMs: 0,
      ignoresGcd: true,
      effect: {
        kind: 'melee',
        range: 120,
        statuses: [
          {
            kind: 'dot',
            id: 'test-poison',
            durationMs: 1500,
            damagePerHeartbeat: 20,
            school: 'true',
          },
        ],
      },
    };
    const purify = getSkill('priest_purify');
    const hero = makeCaster('PRIEST', [purify], 280, 150);
    const enemy = makeDummy(360, 150, { id: 'enemy', skills: [poisonStrike] });
    const recorder = makeRecorder(
      (context) => {
        if (context.tick !== 0) return [];
        return [
          { unitId: 'enemy', castSkillId: poisonStrike.id },
          { unitId: 'hero', castSkillId: purify.id },
        ];
      },
      { keepFrames: false },
    );
    const result = runBattle({
      seed: 20260501,
      units: [hero, enemy],
      decisionProvider: recorder.provider,
      recordEvents: true,
    });
    assertAllFinite(result);

    const applies = eventsOfType(result.events, 'STATUS_APPLY').filter(
      (event) => event.targetId === 'hero' && event.statusId === 'test-poison',
    );
    expect(applies.length).toBe(1);
    expect(applies[0]?.tick).toBe(0);

    const expires = eventsOfType(result.events, 'STATUS_EXPIRE').filter(
      (event) => event.targetId === 'hero' && event.statusId === 'test-poison',
    );
    expect(expires.length).toBe(1);
    expect(expires[0]?.kind).toBe('dot');
    expect(expires[0]?.tick).toBe(0);

    const dotDamage = eventsOfType(result.events, 'DAMAGE').filter(
      (event) => event.targetId === 'hero' && event.sourceKind === 'dot',
    );
    expect(dotDamage.length).toBe(0);

    const heroFinal = findFinalUnit(result, 'hero');
    expect(heroFinal.statuses.some((status) => status.id === 'test-poison')).toBe(false);
    expect(
      eventsOfType(result.events, 'CAST_ACTIVATE').some(
        (event) => event.casterId === 'hero' && event.skillId === purify.id,
      ),
    ).toBe(true);
  });

  it('可打断大奶：500ms+ 前摇被低前摇打断技命中 → CAST_INTERRUPT 并施加 50% 冷却/能量惩罚', () => {
    const healSkill = getSkill('priest_divine_hymn');
    const kick = getSkill('assassin_interrupt_kick');
    expect(healSkill.windupMs).toBeGreaterThanOrEqual(500);
    expect(kick.windupMs).toBeLessThanOrEqual(50);

    const hero = makeCaster('PRIEST', [healSkill], 300, 150);
    const assassin = makeCaster('ASSASSIN', [kick], 360, 150, {
      id: 'assassin',
      teamId: 'team-b',
    });
    const recorder = makeRecorder(
      (context) => {
        if (context.tick !== 0) return [];
        return [
          { unitId: 'hero', castSkillId: healSkill.id },
          { unitId: 'assassin', castSkillId: kick.id },
        ];
      },
      { keepFrames: false },
    );
    const result = runBattle({
      // seed 33 首个随机数 0.5508 > 牧师闪避 0.056，保证打断命中
      seed: 33,
      units: [hero, assassin],
      decisionProvider: recorder.provider,
      recordEvents: true,
    });
    assertAllFinite(result);

    // 命中确认：打断技确实打中且未被闪避
    expect(
      eventsOfType(result.events, 'DAMAGE').some(
        (event) =>
          event.sourceId === 'assassin' &&
          event.targetId === 'hero' &&
          event.result.dodged === false,
      ),
    ).toBe(true);

    const interrupts = eventsOfType(result.events, 'CAST_INTERRUPT');
    expect(interrupts.length).toBe(1);
    const interrupt = interrupts[0];
    const priestHaste = deriveStats(ARCHETYPES.PRIEST.five).haste;
    const actualCd = computeActualCdMs(healSkill.cooldownMs, priestHaste);
    expect(interrupt?.casterId).toBe('hero');
    expect(interrupt?.skillId).toBe(healSkill.id);
    expect(interrupt?.energyPenalty).toBe(
      healSkill.energyCost * BALANCE.action.interruptEnergyPenaltyRatio,
    );
    expect(interrupt?.cooldownPenaltyMs).toBe(
      roundTo50(actualCd * BALANCE.action.interruptCdPenaltyRatio),
    );
    expect(interrupt?.tick).toBe(0);

    // 被打断后不得完成 ACTIVE 判定，也不得产出治疗
    expect(
      eventsOfType(result.events, 'CAST_ACTIVATE').some(
        (event) => event.casterId === 'hero' && event.skillId === healSkill.id,
      ),
    ).toBe(false);
    expect(
      eventsOfType(result.events, 'HEAL').some(
        (event) => event.sourceId === 'hero' && event.sourceKind === 'skill',
      ),
    ).toBe(false);
  });

  it('残血收割：目标血量低于 30% 时伤害 ×1.8，等于 30% 边界与满血不触发', () => {
    const execute = getSkill('assassin_execute');
    const damageOf = (dummyHp: number) => {
      const hero = makeCaster('ASSASSIN', [execute], 300, 150);
      const dummy = makeDummy(360, 150, { hp: dummyHp });
      const recorder = makeRecorder(
        (context) =>
          context.tick === 0 ? [{ unitId: 'hero', castSkillId: execute.id }] : [],
        { keepFrames: false },
      );
      const result = runBattle({
        seed: 4242,
        units: [hero, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const hit = eventsOfType(result.events, 'DAMAGE').find(
        (event) =>
          event.skillId === execute.id &&
          event.sourceId === 'hero' &&
          event.targetId === 'dummy',
      );
      if (!hit) throw new Error('残血收割未命中木桩');
      return hit.result;
    };

    // 木桩 CON=100 → maxHp=3000；hp 300=10%、900=30%（边界）、3000=100%
    const low = damageOf(300);
    const boundary = damageOf(900);
    const full = damageOf(3000);

    expect(low.dodged).toBe(false);
    expect(boundary.dodged).toBe(false);
    expect(full.dodged).toBe(false);
    expect(low.hitType).toBe(full.hitType);
    expect(boundary.hitType).toBe(full.hitType);
    expect(low.postMitDmg / full.postMitDmg).toBeCloseTo(1.8, 5);
    expect(boundary.postMitDmg).toBeCloseTo(full.postMitDmg, 6);
  });

  it('死灵质变被动：召唤上限 3 → 4、按 5%/s 衰减（mass 0.2）与 FIFO 驱逐', () => {
    const raise = getSkill('necro_raise_skeleton');
    const passive = getSkill('necro_lich_lord');
    const run = (skills: readonly SkillDef[]) => {
      const hero = makeCaster('NECROMANCER', skills, 220, 150);
      const dummy = makeDummy(520, 150);
      const recorder = makeRecorder(
        () => [{ unitId: 'hero', castSkillId: raise.id }],
        { keepFrames: false },
      );
      const result = runBattle({
        seed: 77,
        units: [hero, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      return { result, recorder };
    };

    const withPassive = run([passive, raise]);
    const spawns = eventsOfType(withPassive.result.events, 'SUMMON_SPAWN').filter(
      (event) => event.ownerId === 'hero',
    );
    expect(spawns.length).toBeGreaterThanOrEqual(5);
    expect(spawns.every((event) => event.cap === BALANCE.summon.maxCountWithPassive)).toBe(
      true,
    );
    expect(withPassive.recorder.peakSummonsByOwner.get('hero')).toBe(4);
    expect(
      eventsOfType(withPassive.result.events, 'SUMMON_DESPAWN').some(
        (event) => event.ownerId === 'hero' && event.reason === 'CAP_EVICTED',
      ),
    ).toBe(true);

    // 首个衰减：120 * 2.5% = 3 → hp 120 → 117；每 500ms 衰减 2.5% 折算 5%/s
    const decays = eventsOfType(withPassive.result.events, 'SUMMON_DECAY').filter(
      (event) => event.ownerId === 'hero',
    );
    expect(decays.length).toBeGreaterThan(0);
    expect(decays[0]?.amount).toBe(3);
    expect(decays[0]?.hpAfter).toBe(117);
    const decayPerSec =
      BALANCE.summon.heartbeatHpLossRatio / (BALANCE.time.heartbeatMs / 1000);
    expect(decayPerSec).toBeCloseTo(0.05, 10);

    // 所有召唤物 mass 恒为 0.2
    const summons = withPassive.result.finalUnits.filter((unit) => unit.isSummon);
    expect(summons.length).toBeGreaterThanOrEqual(5);
    for (const summon of summons) {
      expect(summon.mass).toBeCloseTo(BALANCE.summon.mass, 10);
    }

    // 对照组（无被动）：上限仍为基础 3
    const withoutPassive = run([raise]);
    const baseSpawns = eventsOfType(withoutPassive.result.events, 'SUMMON_SPAWN').filter(
      (event) => event.ownerId === 'hero',
    );
    expect(baseSpawns.length).toBeGreaterThanOrEqual(4);
    expect(baseSpawns.every((event) => event.cap === BALANCE.summon.maxCount)).toBe(true);
    expect(withoutPassive.recorder.peakSummonsByOwner.get('hero')).toBe(3);
  });

  it('召唤物溢出：法师击杀骷髅后溢出伤害优先溅射 150px 内的召唤主', () => {
    const overload = getSkill('mage_arcane_overload');
    const raisePair = getSkill('necro_raise_pair');
    const mage = makeCaster('MAGE', [overload], 660, 150, {
      id: 'mage',
      teamId: 'team-a',
    });
    const necro = makeCaster('NECROMANCER', [raisePair], 400, 150, {
      id: 'necro',
      teamId: 'team-b',
    });
    const recorder = makeRecorder(
      (context) => {
        if (context.tick !== 0) return [];
        return [
          { unitId: 'mage', castSkillId: overload.id },
          { unitId: 'necro', castSkillId: raisePair.id },
        ];
      },
      { keepFrames: false },
    );
    const result = runBattle({
      seed: 20260501,
      units: [mage, necro],
      decisionProvider: recorder.provider,
      recordEvents: true,
    });
    assertAllFinite(result);

    // 双生骷髅先落地（150ms < 奥术过载 300ms），过载弹道自动瞄准最近的骷髅
    const overflows = eventsOfType(result.events, 'SUMMON_OVERFLOW');
    expect(overflows.length).toBeGreaterThanOrEqual(1);
    const first = overflows[0];
    expect(first?.ownerId).toBe('necro');
    expect(first?.killerId).toBe('mage');
    expect(first?.skillId).toBe(overload.id);
    expect(first?.overflow).toBeGreaterThan(0);
    expect(first?.splashTargetId).toBe('necro');

    expect(
      eventsOfType(result.events, 'DAMAGE').some(
        (event) => event.sourceKind === 'splash' && event.targetId === 'necro',
      ),
    ).toBe(true);

    const death = eventsOfType(result.events, 'UNIT_DEATH').find(
      (event) => event.isSummon && event.killerId === 'mage',
    );
    expect(death).toBeDefined();
    expect(death?.ownerId).toBe('necro');
  });

  it('5 职业开局常驻质变被动在 runBattle 初始化时应用一次且不随战斗结算重复叠加', () => {
    // WARRIOR：吸血 +0.08 / 反伤 +0.12 / 物攻 +6；战斗中反复命中不二次叠加
    {
      const passive = getSkill('warrior_blood_warrior');
      const cleave = getSkill('warrior_cleave');
      const caster = makeCaster('WARRIOR', [passive, cleave], 300, 150);
      const dummy = makeDummy(360, 150);
      const recorder = makeRecorder(() => [
        { unitId: 'hero', castSkillId: cleave.id },
      ]);
      const result = runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const base = deriveStats(ARCHETYPES.WARRIOR.five);
      const t0 = traceAt(recorder, 0, 'hero');
      expect(t0.lifestealRate).toBeCloseTo(0.08, 10);
      expect(t0.thornsRate).toBeCloseTo(0.12, 10);
      expect(t0.physAtk).toBeCloseTo(base.physAtk + 6, 10);
      // 战斗中有多次伤害结算（每次都会进入 ensureUnitStat）
      expect(result.stats.perUnit['hero']?.damageDealt ?? 0).toBeGreaterThan(0);
      const tLate = traceAt(recorder, 600, 'hero');
      expect(tLate.physAtk).toBeCloseTo(t0.physAtk, 10);
      expect(tLate.lifestealRate).toBeCloseTo(t0.lifestealRate, 10);
      expect(tLate.thornsRate).toBeCloseTo(t0.thornsRate, 10);
    }

    // ASSASSIN：暴击 +0.12 / 急速 +10
    {
      const passive = getSkill('assassin_lethal_instinct');
      const caster = makeCaster('ASSASSIN', [passive], 200, 150);
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder(() => []);
      runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
      });
      const base = deriveStats(ARCHETYPES.ASSASSIN.five);
      const t0 = traceAt(recorder, 0, 'hero');
      expect(t0.critRate).toBeCloseTo(base.critRate + 0.12, 10);
      expect(t0.haste).toBeCloseTo(base.haste + 10, 10);
    }

    // MAGE：急速 +15 / 魔攻 +12
    {
      const passive = getSkill('mage_arcane_attunement');
      const caster = makeCaster('MAGE', [passive], 200, 150);
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder(() => []);
      runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
      });
      const base = deriveStats(ARCHETYPES.MAGE.five);
      const t0 = traceAt(recorder, 0, 'hero');
      expect(t0.haste).toBeCloseTo(base.haste + 15, 10);
      expect(t0.magicAtk).toBeCloseTo(base.magicAtk + 12, 10);
    }

    // PRIEST：治疗护盾倍率 +0.15 / 急速 +8
    {
      const passive = getSkill('priest_benediction');
      const caster = makeCaster('PRIEST', [passive], 200, 150);
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder(() => []);
      runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
      });
      const base = deriveStats(ARCHETYPES.PRIEST.five);
      const t0 = traceAt(recorder, 0, 'hero');
      expect(t0.healShieldMult).toBeCloseTo(base.healShieldMult + 0.15, 10);
      expect(t0.haste).toBeCloseTo(base.haste + 8, 10);
    }

    // NECROMANCER：召唤上限 3 → 4 / 魔攻 +8
    {
      const passive = getSkill('necro_lich_lord');
      const caster = makeCaster('NECROMANCER', [passive], 200, 150);
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder(() => []);
      runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
      });
      const base = deriveStats(ARCHETYPES.NECROMANCER.five);
      const t0 = traceAt(recorder, 0, 'hero');
      expect(t0.summonCap).toBe(BALANCE.summon.maxCountWithPassive);
      expect(t0.magicAtk).toBeCloseTo(base.magicAtk + 8, 10);
    }
  });

  it('神官厚盾吃 SPI 倍率且 30s 死斗衰减 0.75 倍；HoT 施加瞬间按施法者 SPI 预乘快照', () => {
    const holyShield = getSkill('priest_holy_shield');
    const renew = getSkill('priest_renew');
    const baseHealShieldMult = deriveStats(ARCHETYPES.PRIEST.five).healShieldMult;
    expect(baseHealShieldMult).toBeCloseTo(1.51, 10);

    // 0s 非死斗期：180 * 1.51 = 271.8 → 272
    {
      const caster = makeCaster('PRIEST', [holyShield], 200, 150, { energy: 100 });
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder((context) =>
        context.tick === 0 ? [{ unitId: 'hero', castSkillId: holyShield.id }] : [],
      );
      runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      expect(traceAt(recorder, 1, 'hero').shield).toBe(272);
    }

    // 30s 死斗期：elapsedSec = 30 → suddenDeathHealMult = 1 - 5 * 0.05 = 0.75
    // 180 * 1.51 * 0.75 = 203.85 → 204
    {
      const caster = makeCaster('PRIEST', [holyShield], 200, 150, { energy: 100 });
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder((context) =>
        context.tick === 600 ? [{ unitId: 'hero', castSkillId: holyShield.id }] : [],
      );
      runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      expect(traceAt(recorder, 601, 'hero').shield).toBe(204);
    }

    // HoT：40 * 1.51 = 60.4 → 60；500ms 心跳以 60 为快照（不再重复乘倍率）
    {
      const caster = makeCaster('PRIEST', [renew], 200, 150, { energy: 100 });
      const dummy = makeDummy(700, 150);
      const recorder = makeRecorder((context) =>
        context.tick === 0 ? [{ unitId: 'hero', castSkillId: renew.id }] : [],
      );
      const result = runBattle({
        seed: 20260501,
        units: [caster, dummy],
        decisionProvider: recorder.provider,
        recordEvents: true,
      });
      const renewHeals = eventsOfType(result.events, 'HEAL').filter(
        (event) =>
          event.sourceId === 'hero' &&
          event.sourceKind === 'heartbeat' &&
          event.targetId === 'hero',
      );
      expect(renewHeals.length).toBeGreaterThan(0);
      expect(renewHeals[0]?.result.requestedHeal).toBe(60);
    }
  });
});
