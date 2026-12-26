import { describe, expect, it } from 'vitest';
import { ARCHETYPE_IDS, ARCHETYPES } from '../src/config/archetypes';
import { SKILL_POOL } from '../src/config/skills';
import { createUtilityAi } from '../src/core/ai';
import { MAX_TICKS, TICK_MS, runBattle } from '../src/core/engine';
import { createMulberry32 } from '../src/core/prng';
import { generateHeroBuild, generatePersonality } from '../src/core/roster';
import { computeEffectiveMaxHp } from '../src/core/stats';
import {
  CAST_STYLES,
  QUIRK_IDS,
  RISK_APPETITES,
  TEAM_FOCUSES,
  type PersonalityProfile,
} from '../src/types/ai';
import type { FiveStats } from '../src/types/combat';
import type {
  BattleUnit,
  BattleUnitSetup,
  DecisionContext,
  DecisionProvider,
  SkillDef,
  UnitCommand,
} from '../src/types/entities';
import type { BattleEvent, BattleResult } from '../src/types/events';
import type { ArchetypeId, PoolSkillDef } from '../src/types/skills';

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

const EMPTY_FIVE: FiveStats = { con: 0, str: 0, agi: 0, int: 0, spi: 0 };

function profile(
  riskAppetite: PersonalityProfile['riskAppetite'],
  teamFocus: PersonalityProfile['teamFocus'],
  castStyle: PersonalityProfile['castStyle'],
  quirk: PersonalityProfile['quirk'] = null,
): PersonalityProfile {
  return { riskAppetite, teamFocus, castStyle, quirk };
}

function poolSkill(id: string): PoolSkillDef {
  const found = SKILL_POOL.find((skill) => skill.id === id);
  if (!found) throw new Error(`未找到技能池技能: ${id}`);
  return found;
}

function isLive(unit: BattleUnit): boolean {
  return !unit.despawned && unit.hp > 0 && unit.actionState !== 'DEAD';
}

interface CommandLogEntry {
  tick: number;
  commands: readonly UnitCommand[];
}

function makeSpyProvider(
  inner: DecisionProvider,
  onTick?: (context: DecisionContext) => void,
): { provider: DecisionProvider; log: CommandLogEntry[] } {
  const log: CommandLogEntry[] = [];
  return {
    log,
    provider: {
      decide(context) {
        const commands = inner.decide(context);
        const copies: UnitCommand[] = commands.map((cmd) => {
          const copy: UnitCommand = { unitId: cmd.unitId };
          if (cmd.moveDir !== undefined) {
            copy.moveDir = { x: cmd.moveDir.x, y: cmd.moveDir.y };
          }
          if (cmd.castSkillId !== undefined) copy.castSkillId = cmd.castSkillId;
          return copy;
        });
        log.push({ tick: context.tick, commands: copies });
        onTick?.(context);
        return commands;
      },
    },
  };
}

function findCommand(
  spy: { log: CommandLogEntry[] },
  tick: number,
  unitId: string,
): UnitCommand | undefined {
  return spy.log.find((entry) => entry.tick === tick)?.commands.find(
    (cmd) => cmd.unitId === unitId,
  );
}

function collectNonFinite(value: unknown, path: string, out: string[]): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) out.push(`${path}=${String(value)}`);
    return;
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectNonFinite(value[i], `${path}[${i}]`, out);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      collectNonFinite(entry, `${path}.${key}`, out);
    }
  }
}

/** 每 Tick 审计：有限性、血量/护盾/创伤边界、召唤物存活与人口上限。 */
function auditContext(
  context: DecisionContext,
  label: string,
  violations: string[],
): void {
  const prefix = `${label} tick ${context.tick}`;
  for (const unit of context.units) {
    const fields: Array<[string, number]> = [
      ['hp', unit.hp],
      ['maxHp', unit.maxHp],
      ['shield', unit.shield],
      ['trauma', unit.trauma],
      ['energy', unit.energy],
      ['maxEnergy', unit.maxEnergy],
      ['x', unit.x],
      ['y', unit.y],
      ['z', unit.z],
      ['vz', unit.vz],
      ['radius', unit.radius],
      ['mass', unit.mass],
      ['gcdRemainingMs', unit.gcdRemainingMs],
    ];
    for (const [name, value] of fields) {
      if (!Number.isFinite(value)) {
        violations.push(`${prefix} ${unit.id}.${name} 非有限值: ${String(value)}`);
      }
    }
    for (const [skillId, cd] of Object.entries(unit.cooldowns)) {
      if (!Number.isFinite(cd) || cd < 0) {
        violations.push(`${prefix} ${unit.id}.cooldowns[${skillId}] 非法: ${String(cd)}`);
      }
    }
    for (const status of unit.statuses) {
      if (!Number.isFinite(status.remainingMs) || status.remainingMs < 0) {
        violations.push(
          `${prefix} ${unit.id}.status(${status.id}).remainingMs 非法: ${String(status.remainingMs)}`,
        );
      }
    }
    if (unit.trauma < 0) {
      violations.push(`${prefix} ${unit.id}.trauma < 0: ${unit.trauma}`);
    }
    const effMax = computeEffectiveMaxHp(unit.maxHp, unit.trauma);
    if (unit.hp < -1e-6 || unit.hp > effMax + 1e-6) {
      violations.push(`${prefix} ${unit.id} hp=${unit.hp} 不在 [0, ${effMax}]`);
    }
    if (effMax > unit.maxHp + 1e-6) {
      violations.push(`${prefix} ${unit.id} effMax=${effMax} > maxHp=${unit.maxHp}`);
    }
    if (unit.shield < -1e-6) {
      violations.push(`${prefix} ${unit.id} shield < 0: ${unit.shield}`);
    }
  }

  const unitById = new Map(context.units.map((unit) => [unit.id, unit]));
  const aliveSummonsByOwner = new Map<string, number>();
  for (const unit of context.units) {
    if (!unit.isSummon || !isLive(unit)) continue;
    const owner = unit.ownerId !== null ? unitById.get(unit.ownerId) : undefined;
    if (!owner || owner.isSummon) {
      violations.push(`${prefix} 召唤物 ${unit.id} 的 owner 非法: ${String(unit.ownerId)}`);
      continue;
    }
    if (!isLive(owner)) {
      violations.push(`${prefix} 召唤物 ${unit.id} 在 owner ${owner.id} 阵亡后仍存活`);
      continue;
    }
    const count = (aliveSummonsByOwner.get(owner.id) ?? 0) + 1;
    aliveSummonsByOwner.set(owner.id, count);
    if (count > owner.summonCap) {
      violations.push(
        `${prefix} owner ${owner.id} 存活召唤物 ${count} 超过上限 ${owner.summonCap}`,
      );
    }
  }
}

/** 事件流审计：永不施放 passive、英雄阵亡同 Tick 清空名下召唤物。 */
function auditEventStream(
  events: readonly BattleEvent[],
  passiveSkillIds: ReadonlySet<string>,
  label: string,
  failures: string[],
): void {
  for (const event of events) {
    if (event.type !== 'CAST_START' && event.type !== 'CAST_ACTIVATE') continue;
    if (passiveSkillIds.has(event.skillId)) {
      failures.push(
        `${label} tick ${event.tick}: 施放了 passive 技能 ${event.skillId} (caster=${event.casterId})`,
      );
    }
  }

  const byTick = new Map<number, BattleEvent[]>();
  for (const event of events) {
    const bucket = byTick.get(event.tick);
    if (bucket) bucket.push(event);
    else byTick.set(event.tick, [event]);
  }

  const aliveSummons = new Map<string, string>();
  const heroDeathTick = new Map<string, number>();
  const ownerDeadDespawns: Array<{ ownerId: string; summonId: string; tick: number }> = [];

  for (const [tick, tickEvents] of byTick) {
    const summonsAtTickStart = new Map(aliveSummons);
    const despawnedThisTick = new Set<string>();
    const deadHeroesThisTick = new Set<string>();

    for (const event of tickEvents) {
      if (event.type === 'SUMMON_SPAWN') {
        aliveSummons.set(event.summonId, event.ownerId);
      } else if (event.type === 'SUMMON_DESPAWN') {
        aliveSummons.delete(event.summonId);
        despawnedThisTick.add(event.summonId);
        if (event.reason === 'OWNER_DEAD') {
          ownerDeadDespawns.push({
            ownerId: event.ownerId,
            summonId: event.summonId,
            tick,
          });
        }
      } else if (event.type === 'UNIT_DEATH' && !event.isSummon) {
        deadHeroesThisTick.add(event.unitId);
        heroDeathTick.set(event.unitId, tick);
      }
    }

    for (const heroId of deadHeroesThisTick) {
      for (const [summonId, ownerId] of summonsAtTickStart) {
        if (ownerId !== heroId) continue;
        if (!despawnedThisTick.has(summonId)) {
          failures.push(
            `${label} tick ${tick}: 英雄 ${heroId} 阵亡但召唤物 ${summonId} 未同 Tick 清理`,
          );
        }
      }
      for (const [summonId, ownerId] of aliveSummons) {
        if (ownerId === heroId) {
          failures.push(
            `${label} tick ${tick}: 英雄 ${heroId} 阵亡同 Tick 结束时召唤物 ${summonId} 仍存活`,
          );
        }
      }
    }
  }

  for (const entry of ownerDeadDespawns) {
    const deathTick = heroDeathTick.get(entry.ownerId);
    if (deathTick === undefined || deathTick !== entry.tick) {
      failures.push(
        `${label} tick ${entry.tick}: SUMMON_DESPAWN(OWNER_DEAD, ${entry.summonId}) 与英雄 ${entry.ownerId} 阵亡 Tick(${String(deathTick)}) 不一致`,
      );
    }
  }
  for (const [summonId, ownerId] of aliveSummons) {
    if (heroDeathTick.has(ownerId)) {
      failures.push(`${label}: 英雄 ${ownerId} 已阵亡但召唤物 ${summonId} 存活至终局`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 1. 性格与意图评分行为                                                 */
/* ------------------------------------------------------------------ */

describe('Slice 6 Utility AI：3 轴性格与意图评分行为', () => {
  it('REACTIVE 刺客面对 WINDUP 读条大奶优先交打断技（CC），而非无脑普攻', () => {
    const priest: BattleUnitSetup = {
      id: 'priest',
      teamId: 'team-b',
      five: { ...ARCHETYPES.PRIEST.five },
      pDef: ARCHETYPES.PRIEST.pDef,
      mDef: ARCHETYPES.PRIEST.mDef,
      x: 300,
      y: 150,
      hp: 330,
      energy: 100,
      skills: [poolSkill('priest_divine_hymn')],
    };
    const jab: SkillDef = {
      id: 'test_assassin_jab',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 0,
      cooldownMs: 0,
      effect: {
        kind: 'melee',
        range: 85,
        damage: { baseDmg: 1, scaling: 'none', ratio: 0, school: 'true', dodgeable: false },
      },
    };
    const assassin: BattleUnitSetup = {
      id: 'assassin',
      teamId: 'team-a',
      five: { ...ARCHETYPES.ASSASSIN.five },
      pDef: ARCHETYPES.ASSASSIN.pDef,
      mDef: ARCHETYPES.ASSASSIN.mDef,
      x: 350,
      y: 150,
      energy: 100,
      skills: [jab, poolSkill('assassin_interrupt_kick')],
    };

    const spy = makeSpyProvider(
      createUtilityAi({ assassin: profile('STEADY', 'FINISHER', 'REACTIVE', null) }),
    );
    const result = runBattle({
      seed: 1,
      units: [assassin, priest],
      decisionProvider: spy.provider,
      recordEvents: true,
    });

    // Tick 0 敌方尚未读条：REACTIVE 小保留打断技，先打普攻。
    expect(findCommand(spy, 0, 'assassin')?.castSkillId).toBe('test_assassin_jab');

    const kickStarts = eventsOfType(result.events, 'CAST_START').filter(
      (event) => event.casterId === 'assassin' && event.skillId === 'assassin_interrupt_kick',
    );
    expect(kickStarts.length).toBeGreaterThanOrEqual(1);
    const firstKickTick = kickStarts[0].tick;
    expect(firstKickTick).toBeGreaterThan(0);

    const interrupts = eventsOfType(result.events, 'CAST_INTERRUPT');
    expect(interrupts.length).toBeGreaterThanOrEqual(1);
    const firstInterrupt = interrupts[0];
    expect(firstInterrupt.casterId).toBe('priest');
    expect(firstInterrupt.skillId).toBe('priest_divine_hymn');
    expect(firstInterrupt.tick).toBe(firstKickTick);
  });

  it('30% 残血时：CAUTIOUS 优先 HEAL/SHIELD/KITE，BERSERKER 优先 BURST/EXECUTE/GAP_CLOSE', () => {
    const buildHero = (): BattleUnitSetup => ({
      id: 'hero',
      teamId: 'team-a',
      five: { con: 20, str: 20, agi: 20, int: 20, spi: 20 },
      x: 250,
      y: 150,
      hp: 300,
      energy: 100,
      skills: [
        poolSkill('priest_greater_heal'),
        poolSkill('priest_holy_shield'),
        poolSkill('assassin_flip_back'),
        poolSkill('assassin_execute'),
        poolSkill('warrior_charge'),
      ],
    });
    const dummy: BattleUnitSetup = {
      id: 'dummy',
      teamId: 'team-b',
      five: { con: 80, str: 0, agi: 0, int: 0, spi: 0 },
      x: 320,
      y: 150,
      skills: [],
    };

    const pickTick0Skill = (risk: PersonalityProfile['riskAppetite']): PoolSkillDef => {
      const spy = makeSpyProvider(
        createUtilityAi({ hero: profile(risk, 'FINISHER', 'BURST_DUMP', null) }),
      );
      runBattle({ seed: 7, units: [buildHero(), dummy], decisionProvider: spy.provider });
      const castSkillId = findCommand(spy, 0, 'hero')?.castSkillId;
      expect(castSkillId).toBeTruthy();
      const def = SKILL_POOL.find((skill) => skill.id === castSkillId);
      expect(def).toBeDefined();
      return def as PoolSkillDef;
    };

    const cautious = pickTick0Skill('CAUTIOUS');
    expect(
      cautious.intents.some(
        (intent) => intent === 'HEAL' || intent === 'SHIELD' || intent === 'KITE',
      ),
    ).toBe(true);
    expect(
      cautious.intents.some(
        (intent) => intent === 'BURST' || intent === 'EXECUTE' || intent === 'GAP_CLOSE',
      ),
    ).toBe(false);

    const berserker = pickTick0Skill('BERSERKER');
    expect(
      berserker.intents.some(
        (intent) => intent === 'BURST' || intent === 'EXECUTE' || intent === 'GAP_CLOSE',
      ),
    ).toBe(true);
    expect(
      berserker.intents.some(
        (intent) => intent === 'HEAL' || intent === 'SHIELD' || intent === 'KITE',
      ),
    ).toBe(false);
  });

  it('满血不空放 HEAL、无 Debuff 不空放 CLEANSE、永不施放 passive', () => {
    const priest: BattleUnitSetup = {
      id: 'priest',
      teamId: 'team-a',
      five: { ...ARCHETYPES.PRIEST.five },
      pDef: ARCHETYPES.PRIEST.pDef,
      mDef: ARCHETYPES.PRIEST.mDef,
      x: 300,
      y: 150,
      energy: 100,
      skills: [
        poolSkill('priest_smite'),
        poolSkill('priest_purify'),
        poolSkill('priest_greater_heal'),
        poolSkill('priest_benediction'),
      ],
    };
    const dummy: BattleUnitSetup = {
      id: 'dummy',
      teamId: 'team-b',
      five: { con: 100, str: 0, agi: 0, int: 0, spi: 0 },
      x: 360,
      y: 150,
      skills: [],
    };

    const spy = makeSpyProvider(createUtilityAi({}));
    const result = runBattle({
      seed: 3,
      units: [priest, dummy],
      decisionProvider: spy.provider,
      recordEvents: true,
    });

    expect(findCommand(spy, 0, 'priest')?.castSkillId).toBe('priest_smite');

    const priestCasts = eventsOfType(result.events, 'CAST_START')
      .filter((event) => event.casterId === 'priest')
      .map((event) => event.skillId);
    expect(priestCasts.length).toBeGreaterThan(0);
    expect(priestCasts).not.toContain('priest_benediction');
    expect(priestCasts).not.toContain('priest_purify');
    expect(priestCasts).not.toContain('priest_greater_heal');
    expect([...new Set(priestCasts)]).toEqual(['priest_smite']);
  });

  it('存在负面状态时正常施放 CLEANSE（正向对照）', () => {
    const poisonTouch: SkillDef = {
      id: 'test_poison_touch',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 0,
      cooldownMs: 100000,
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
            cleanseable: true,
          },
        ],
      },
    };
    const priest: BattleUnitSetup = {
      id: 'priest',
      teamId: 'team-a',
      five: { ...ARCHETYPES.PRIEST.five },
      pDef: ARCHETYPES.PRIEST.pDef,
      mDef: ARCHETYPES.PRIEST.mDef,
      x: 280,
      y: 150,
      energy: 100,
      skills: [poolSkill('priest_purify'), poolSkill('priest_smite')],
    };
    const poisoner: BattleUnitSetup = {
      id: 'poisoner',
      teamId: 'team-b',
      five: { ...EMPTY_FIVE },
      x: 360,
      y: 150,
      energy: 100,
      skills: [poisonTouch],
    };

    const spy = makeSpyProvider(createUtilityAi({}));
    const result = runBattle({
      seed: 5,
      units: [priest, poisoner],
      decisionProvider: spy.provider,
      recordEvents: true,
    });

    expect(findCommand(spy, 0, 'priest')?.castSkillId).toBe('priest_smite');

    const purifyActivates = eventsOfType(result.events, 'CAST_ACTIVATE').filter(
      (event) => event.casterId === 'priest' && event.skillId === 'priest_purify',
    );
    expect(purifyActivates.length).toBeGreaterThanOrEqual(1);
    expect(purifyActivates[0].tick).toBeGreaterThan(0);

    const expirations = eventsOfType(result.events, 'STATUS_EXPIRE').filter(
      (event) => event.targetId === 'priest' && event.statusId === 'test-poison',
    );
    expect(expirations.some((event) => event.tick === purifyActivates[0].tick)).toBe(true);
  });

  it('仅带被动技能的单位不产生任何 castSkillId', () => {
    const passiveOnly: BattleUnitSetup = {
      id: 'monk',
      teamId: 'team-a',
      five: { ...EMPTY_FIVE },
      x: 300,
      y: 200,
      skills: [poolSkill('priest_benediction')],
    };
    const enemy: BattleUnitSetup = {
      id: 'enemy',
      teamId: 'team-b',
      five: { ...EMPTY_FIVE },
      x: 360,
      y: 200,
      skills: [],
    };

    const spy = makeSpyProvider(createUtilityAi({}));
    runBattle({ seed: 9, units: [passiveOnly, enemy], decisionProvider: spy.provider });

    expect(spy.log.some((entry) => entry.tick === 0)).toBe(true);
    const casts = spy.log
      .flatMap((entry) => entry.commands)
      .filter((cmd) => cmd.castSkillId !== undefined);
    expect(casts).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 索敌降权、召唤物行为与隔柱绕行                                      */
/* ------------------------------------------------------------------ */

describe('Slice 6 Utility AI：索敌降权、召唤物行为与隔柱绕行', () => {
  it('敌方英雄本体与召唤物均在射程内时优先锁定本体（召唤物 ×0.35 降权）', () => {
    const longBolt: SkillDef = {
      id: 'test_long_bolt',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 0,
      cooldownMs: 0,
      effect: {
        kind: 'projectile',
        speed: 800,
        radius: 5,
        maxDistance: 420,
        damage: { baseDmg: 1, scaling: 'none', ratio: 0, school: 'true', dodgeable: false },
      },
    };
    const heroAt = (x: number): BattleUnitSetup => ({
      id: 'hero',
      teamId: 'team-a',
      five: { ...EMPTY_FIVE },
      x,
      y: 150,
      energy: 100,
      skills: [longBolt],
    });
    const enemyHeroAt = (x: number): BattleUnitSetup => ({
      id: 'enemy-hero',
      teamId: 'team-b',
      five: { ...EMPTY_FIVE },
      x,
      y: 150,
      skills: [],
    });
    const enemySummon: BattleUnitSetup = {
      id: 'enemy-summon',
      teamId: 'team-b',
      five: { ...EMPTY_FIVE },
      x: 400,
      y: 150,
      isSummon: true,
      ownerId: 'enemy-hero',
      skills: [],
    };

    const runTick0 = (units: BattleUnitSetup[]): UnitCommand | undefined => {
      const spy = makeSpyProvider(createUtilityAi({}));
      runBattle({ seed: 11, units, decisionProvider: spy.provider });
      return findCommand(spy, 0, 'hero');
    };

    // A：敌方英雄在射程内（dist 280 < 420）-> 锁本体（280 > 理想 231 + 35 -> 朝 +x 接近）。
    const inReach = runTick0([heroAt(300), enemyHeroAt(580), enemySummon]);
    expect(inReach?.castSkillId).toBe('test_long_bolt');
    expect(inReach?.moveDir?.x ?? 0).toBeGreaterThan(0);

    // B：敌方英雄移出射程（dist 450 > 420）-> 召唤物解除降权 -> 锁召唤物（dist 100 < 231 - 55 -> 后撤）。
    const outOfReach = runTick0([heroAt(300), enemyHeroAt(750), enemySummon]);
    expect(outOfReach?.moveDir?.x ?? 0).toBeLessThan(0);
  });

  it('死灵招出的召唤物会自动追击敌方英雄（不再原地发呆）', () => {
    const necro: BattleUnitSetup = {
      id: 'necro',
      teamId: 'team-a',
      five: { ...ARCHETYPES.NECROMANCER.five },
      pDef: ARCHETYPES.NECROMANCER.pDef,
      mDef: ARCHETYPES.NECROMANCER.mDef,
      x: 150,
      y: 150,
      energy: 100,
      summonCap: 3,
      skills: [poolSkill('necro_raise_skeleton')],
    };
    const dummy: BattleUnitSetup = {
      id: 'dummy',
      teamId: 'team-b',
      five: { con: 100, str: 0, agi: 0, int: 0, spi: 0 },
      x: 650,
      y: 150,
      skills: [],
    };

    interface SummonTrack {
      startX: number;
      maxAdvance: number;
      startDist: number;
      minDist: number;
    }
    const tracks = new Map<string, SummonTrack>();

    const spy = makeSpyProvider(createUtilityAi({}), (context) => {
      const dummyUnit = context.units.find((unit) => unit.id === 'dummy');
      if (!dummyUnit || !isLive(dummyUnit)) return;
      for (const unit of context.units) {
        if (!unit.isSummon || !isLive(unit)) continue;
        const dist = Math.hypot(unit.x - dummyUnit.x, unit.y - dummyUnit.y);
        const existing = tracks.get(unit.id);
        if (!existing) {
          tracks.set(unit.id, {
            startX: unit.x,
            maxAdvance: 0,
            startDist: dist,
            minDist: dist,
          });
        } else {
          existing.maxAdvance = Math.max(existing.maxAdvance, unit.x - existing.startX);
          existing.minDist = Math.min(existing.minDist, dist);
        }
      }
    });

    runBattle({ seed: 42, units: [necro, dummy], decisionProvider: spy.provider });

    const list = [...tracks.values()];
    expect(list.length).toBeGreaterThan(0);
    expect(list.some((track) => track.maxAdvance > 100)).toBe(true);
    expect(list.some((track) => track.startDist - track.minDist > 80)).toBe(true);
  });

  it('带普攻技能的召唤物会自动接近并攻击敌方（DAMAGE sourceId 为召唤物）', () => {
    const bite: SkillDef = {
      id: 'test_summon_bite',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 0,
      cooldownMs: 400,
      effect: {
        kind: 'melee',
        range: 60,
        damage: { baseDmg: 10, scaling: 'none', ratio: 0, school: 'true', dodgeable: false },
      },
    };
    const pet: BattleUnitSetup = {
      id: 'bone-pet',
      teamId: 'team-a',
      five: { ...EMPTY_FIVE },
      x: 300,
      y: 150,
      energy: 0,
      isSummon: true,
      ownerId: 'master',
      skills: [bite],
    };
    const master: BattleUnitSetup = {
      id: 'master',
      teamId: 'team-a',
      five: { ...EMPTY_FIVE },
      x: 100,
      y: 420,
      skills: [],
    };
    const victim: BattleUnitSetup = {
      id: 'victim',
      teamId: 'team-b',
      five: { ...EMPTY_FIVE },
      x: 420,
      y: 150,
      hp: 25,
      skills: [],
    };

    const spy = makeSpyProvider(createUtilityAi({}));
    const result = runBattle({
      seed: 15,
      units: [pet, master, victim],
      decisionProvider: spy.provider,
      recordEvents: true,
    });

    const petTick0 = findCommand(spy, 0, 'bone-pet');
    expect(petTick0?.moveDir?.x ?? 0).toBeGreaterThan(0);

    const petHits = eventsOfType(result.events, 'DAMAGE').filter(
      (event) => event.sourceId === 'bone-pet' && event.targetId === 'victim',
    );
    expect(petHits.length).toBeGreaterThanOrEqual(1);
    expect(result.outcome).toBe('ELIMINATION');
    expect(result.winnerTeamId).toBe('team-a');
  });

  it('隔柱绕行防卡死：两名近战分置石柱 (260,250) 左右两侧，绕柱接战并产生有效伤害', () => {
    const clashSkill: SkillDef = {
      id: 'test_clash',
      windupMs: 100,
      recoveryMs: 100,
      energyCost: 0,
      cooldownMs: 500,
      effect: {
        kind: 'melee',
        range: 90,
        damage: { baseDmg: 60, scaling: 'physAtk', ratio: 0.5, school: 'physical', dodgeable: true },
      },
    };
    const brawler = (id: string, teamId: string, x: number): BattleUnitSetup => ({
      id,
      teamId,
      five: { con: 30, str: 30, agi: 20, int: 10, spi: 10 },
      x,
      y: 250,
      energy: 100,
      skills: [clashSkill],
    });

    let minY = Number.POSITIVE_INFINITY;
    const spy = makeSpyProvider(createUtilityAi({}), (context) => {
      for (const unit of context.units) {
        if (isLive(unit)) minY = Math.min(minY, unit.y);
      }
    });
    const result = runBattle({
      seed: 21,
      units: [brawler('clash-a', 'team-a', 190), brawler('clash-b', 'team-b', 330)],
      decisionProvider: spy.provider,
      recordEvents: true,
    });

    const damages = eventsOfType(result.events, 'DAMAGE');
    expect(damages.length).toBeGreaterThan(0);
    expect(damages[0].tick).toBeLessThan(150);
    // 双方都实际接战并制造有效伤害
    expect(result.stats.perUnit['clash-a']?.damageDealt ?? 0).toBeGreaterThan(0);
    expect(result.stats.perUnit['clash-b']?.damageDealt ?? 0).toBeGreaterThan(0);
    // 绕柱轨迹：从 y=250 切向绕行到更小 y（非直线顶柱卡死）
    expect(minY).toBeLessThan(240);
    // 不会卡柱至超时
    expect(result.outcome).toBe('ELIMINATION');
    expect(result.elapsedTicks).toBeLessThan(MAX_TICKS);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 50 场全职业不变式与确定性回放                                       */
/* ------------------------------------------------------------------ */

interface DuelOutcome {
  result: BattleResult;
  violations: string[];
  passiveSkillIds: Set<string>;
}

function runDuelCase(
  archA: ArchetypeId,
  archB: ArchetypeId,
  variant: 0 | 1,
  seed: number,
  label: string,
): DuelOutcome {
  const y = variant === 0 ? 150 : 250;
  const unitIdA = `${archA.toLowerCase()}-a`;
  const unitIdB = `${archB.toLowerCase()}-b`;
  const buildA = generateHeroBuild(archA, createMulberry32(seed * 2 + 1), {
    unitId: unitIdA,
    teamId: 'team-a',
    x: 140,
    y,
    personality: true,
  });
  const buildB = generateHeroBuild(archB, createMulberry32(seed * 2 + 2), {
    unitId: unitIdB,
    teamId: 'team-b',
    x: 660,
    y,
    personality: true,
  });
  if (!buildA.personality || !buildB.personality) {
    throw new Error(`${label}: generateHeroBuild({ personality: true }) 未附带性格`);
  }
  const profiles: Record<string, PersonalityProfile> = {
    [unitIdA]: buildA.personality,
    [unitIdB]: buildB.personality,
  };
  const passiveSkillIds = new Set<string>();
  for (const skill of [...buildA.skills, ...buildB.skills]) {
    if (skill.effect.kind === 'passive') passiveSkillIds.add(skill.id);
  }

  const violations: string[] = [];
  const inner = createUtilityAi(profiles);
  const decisionProvider: DecisionProvider = {
    decide(context) {
      auditContext(context, label, violations);
      return inner.decide(context);
    },
  };
  const result = runBattle({
    seed,
    units: [buildA.setup, buildB.setup],
    decisionProvider,
    recordEvents: true,
  });
  return { result, violations, passiveSkillIds };
}

describe('Slice 6 Utility AI：50 场全职业不变式与确定性回放', () => {
  it('50 场（5 职业两两 × 2 布阵）1v1 完整自动对局：全部在 MAX_TICKS 内结束且全程满足不变式', () => {
    const failures: string[] = [];
    let caseCount = 0;
    let totalTicks = 0;
    let victoryCount = 0;
    let timeoutCount = 0;

    for (const archA of ARCHETYPE_IDS) {
      for (const archB of ARCHETYPE_IDS) {
        for (const variant of [0, 1] as const) {
          caseCount += 1;
          const seed = 5000 + caseCount * 17;
          const label = `#${caseCount} ${archA} vs ${archB} v${variant} seed=${seed}`;
          const { result, violations, passiveSkillIds } = runDuelCase(
            archA,
            archB,
            variant,
            seed,
            label,
          );

          totalTicks += result.elapsedTicks;
          if (result.outcome === 'TIMEOUT') {
            timeoutCount += 1;
            if (result.elapsedTicks !== MAX_TICKS) {
              failures.push(
                `${label}: TIMEOUT 但 elapsedTicks=${result.elapsedTicks} !== ${MAX_TICKS}`,
              );
            }
          } else {
            victoryCount += 1;
          }

          for (const violation of violations) {
            failures.push(`${label}: ${violation}`);
          }

          const nonFinite: string[] = [];
          collectNonFinite(result, 'result', nonFinite);
          if (nonFinite.length > 0) {
            failures.push(`${label}: 非有限数值 ${nonFinite.slice(0, 5).join(', ')}`);
          }

          if (result.elapsedTicks < 1 || result.elapsedTicks > MAX_TICKS) {
            failures.push(
              `${label}: elapsedTicks=${result.elapsedTicks} 不在 [1, ${MAX_TICKS}]`,
            );
          }
          if (result.elapsedMs !== result.elapsedTicks * TICK_MS) {
            failures.push(
              `${label}: elapsedMs=${result.elapsedMs} !== elapsedTicks*${TICK_MS}`,
            );
          }

          // 终局快照边界 - 检查
          const aliveHeroTeams = new Set<string>();
          for (const snap of result.finalUnits) {
            const effMax = computeEffectiveMaxHp(snap.maxHp, snap.trauma);
            if (snap.effectiveMaxHp !== effMax) {
              failures.push(
                `${label}: 终局 ${snap.id} effectiveMaxHp=${snap.effectiveMaxHp} !== ${effMax}`,
              );
            }
            if (snap.trauma < 0) {
              failures.push(`${label}: 终局 ${snap.id} trauma=${snap.trauma} < 0`);
            }
            if (snap.hp < -1e-6 || snap.hp > snap.effectiveMaxHp + 1e-6) {
              failures.push(
                `${label}: 终局 ${snap.id} hp=${snap.hp} 不在 [0, ${snap.effectiveMaxHp}]`,
              );
            }
            if (snap.effectiveMaxHp > snap.maxHp + 1e-6) {
              failures.push(`${label}: 终局 ${snap.id} effectiveMaxHp > maxHp`);
            }
            if (snap.shield < -1e-6) {
              failures.push(`${label}: 终局 ${snap.id} shield=${snap.shield} < 0`);
            }
            if (snap.alive && !snap.isSummon) aliveHeroTeams.add(snap.teamId);
          }
          if (result.outcome === 'ELIMINATION' && aliveHeroTeams.size > 1) {
            failures.push(
              `${label}: ELIMINATION 但仍有 ${aliveHeroTeams.size} 个阵营英雄存活`,
            );
          }
          if (result.outcome === 'TIMEOUT' && aliveHeroTeams.size < 2) {
            failures.push(
              `${label}: TIMEOUT 但只有 ${aliveHeroTeams.size} 个阵营英雄存活`,
            );
          }

          // 事件流审计
          const endEvents = eventsOfType(result.events, 'BATTLE_END');
          if (endEvents.length !== 1) {
            failures.push(`${label}: BATTLE_END 事件数量 ${endEvents.length} !== 1`);
          } else {
            const endEvent = endEvents[0];
            if (endEvent.outcome !== result.outcome) {
              failures.push(`${label}: BATTLE_END outcome 与 result 不一致`);
            }
            if (endEvent.elapsedTicks !== result.elapsedTicks) {
              failures.push(`${label}: BATTLE_END elapsedTicks 与 result 不一致`);
            }
            if (result.events[result.events.length - 1]?.type !== 'BATTLE_END') {
              failures.push(`${label}: 最后一条事件不是 BATTLE_END`);
            }
          }
          auditEventStream(result.events, passiveSkillIds, label, failures);
        }
      }
    }

    expect(caseCount).toBe(50);
    expect(victoryCount + timeoutCount).toBe(50);
    expect(totalTicks).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  }, 60000);

  it('确定性回放：同一场 1v1 连跑两次，BattleResult 与 events[] 深度相等', () => {
    const label = 'replay NECROMANCER vs PRIEST v0 seed=7777';
    const first = runDuelCase('NECROMANCER', 'PRIEST', 0, 7777, label);
    const second = runDuelCase('NECROMANCER', 'PRIEST', 0, 7777, label);

    expect(first.violations).toEqual([]);
    expect(second.violations).toEqual([]);
    expect(first.result.events.length).toBeGreaterThan(0);
    expect(first.result.events[first.result.events.length - 1]?.type).toBe('BATTLE_END');
    expect(first.result).toEqual(second.result);
  });
});

/* ------------------------------------------------------------------ */
/* 4. 性格生成器与 generateHeroBuild 扩展                                */
/* ------------------------------------------------------------------ */

describe('Slice 6 性格生成器与 generateHeroBuild 扩展', () => {
  it('generatePersonality 确定性、合法且具备多样性（3 轴 + 0～1 怪癖）', () => {
    const a = generatePersonality(createMulberry32(123));
    const b = generatePersonality(createMulberry32(123));
    expect(a).toEqual(b);

    const seen = new Set<string>();
    let sawNullQuirk = false;
    let sawQuirk = false;
    for (let seed = 1; seed <= 200; seed++) {
      const p = generatePersonality(createMulberry32(seed));
      expect(RISK_APPETITES).toContain(p.riskAppetite);
      expect(TEAM_FOCUSES).toContain(p.teamFocus);
      expect(CAST_STYLES).toContain(p.castStyle);
      if (p.quirk === null) sawNullQuirk = true;
      else {
        expect(QUIRK_IDS).toContain(p.quirk);
        sawQuirk = true;
      }
      seen.add(`${p.riskAppetite}|${p.teamFocus}|${p.castStyle}|${String(p.quirk)}`);
    }
    expect(seen.size).toBeGreaterThan(5);
    expect(sawNullQuirk).toBe(true);
    expect(sawQuirk).toBe(true);
  });

  it('generateHeroBuild 缺省不附带 personality 且不额外消费 PRNG；开启后确定性附带', () => {
    const base = generateHeroBuild('PRIEST', createMulberry32(7), { variance: true });
    expect(base.personality).toBeUndefined();
    expect(base.setup.personality).toBeUndefined();
    expect('personality' in base.setup).toBe(false);

    const withPersonality = generateHeroBuild('PRIEST', createMulberry32(7), {
      variance: true,
      personality: true,
    });
    // personality 在技能/五维抽签之后生成，因此不影响既有抽签结果
    expect(withPersonality.skills).toEqual(base.skills);
    expect(withPersonality.five).toEqual(base.five);
    expect(withPersonality.personality).toBeDefined();
    expect(withPersonality.setup.personality).toEqual(withPersonality.personality);

    const again = generateHeroBuild('PRIEST', createMulberry32(7), {
      variance: true,
      personality: true,
    });
    expect(again).toEqual(withPersonality);

    const explicit: PersonalityProfile = {
      riskAppetite: 'BERSERKER',
      teamFocus: 'GIANT_SLAYER',
      castStyle: 'REACTIVE',
      quirk: 'WALL_BANGER',
    };
    const explicitBuild = generateHeroBuild('WARRIOR', createMulberry32(11), {
      personality: explicit,
    });
    expect(explicitBuild.personality).toEqual(explicit);
    expect(explicitBuild.setup.personality).toEqual(explicit);
  });
});
