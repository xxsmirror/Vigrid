import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { MAX_TICKS, TICK_MS, runBattle, type BattleConfig } from '../src/core/engine';
import { createMulberry32 } from '../src/core/prng';
import type { FiveStats } from '../src/types/combat';
import type {
  BattleUnitSetup,
  DecisionContext,
  DecisionProvider,
  SkillDef,
  UnitCommand,
} from '../src/types/entities';
import type { BattleEvent } from '../src/types/events';
import type { ArenaConfig } from '../src/types/spatial';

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

interface SnapshotUnit {
  id: string;
  actionState: string;
  hp: number;
  maxHp: number;
  trauma: number;
  shield: number;
  energy: number;
  cooldowns: Record<string, number>;
  statuses: Array<{ id: string; kind: string; remainingMs: number }>;
  x: number;
  y: number;
  isSummon: boolean;
  ownerId: string | null;
}

interface TickSnapshot {
  tick: number;
  /** 仅收录在 snap 时刻仍存活的单位（hp > 0 且未离场）。 */
  units: Record<string, SnapshotUnit>;
  projectiles: number;
  zones: number;
  pickups: string[];
}

function captureSnapshot(context: DecisionContext): TickSnapshot {
  const units: Record<string, SnapshotUnit> = {};
  for (const unit of context.units) {
    if (unit.despawned || unit.hp <= 0 || unit.actionState === 'DEAD') continue;
    units[unit.id] = {
      id: unit.id,
      actionState: unit.actionState,
      hp: unit.hp,
      maxHp: unit.maxHp,
      trauma: unit.trauma,
      shield: unit.shield,
      energy: unit.energy,
      cooldowns: { ...unit.cooldowns },
      statuses: unit.statuses.map((status) => ({
        id: status.id,
        kind: status.kind,
        remainingMs: status.remainingMs,
      })),
      x: unit.x,
      y: unit.y,
      isSummon: unit.isSummon,
      ownerId: unit.ownerId,
    };
  }
  return {
    tick: context.tick,
    units,
    projectiles: context.projectiles.length,
    zones: context.zones.length,
    pickups: context.pickups.map((pickup) => pickup.id),
  };
}

/**
 * 脚本化决策注入：decide 在每 Tick 最前被调用，
 * 因此 snapshots.get(k) 记录的是「Tick k 开始前 = Tick k-1 结束后」的战场状态。
 */
function makeSnapshotProvider(
  snapshots: Map<number, TickSnapshot>,
  handler: (context: DecisionContext) => readonly UnitCommand[] = () => [],
): DecisionProvider {
  return {
    decide(context) {
      snapshots.set(context.tick, captureSnapshot(context));
      return handler(context);
    },
  };
}

const FIGHTER_STATS: FiveStats = { con: 30, str: 25, agi: 20, int: 15, spi: 10 };
const CASE_C_MAGE_STATS: FiveStats = { con: 15, str: 0, agi: 0, int: 0, spi: 20 };

/* ------------------------------------------------------------------ */
/* 1. Golden Case C 完整版                                              */
/* ------------------------------------------------------------------ */

describe('Golden Case C 完整版（无头主循环 + 事件流）', () => {
  it('场景 1：Tick 0 盾击起手 → Tick 4 命中撞墙（56 实伤 + 500ms 眩晕）→ Tick 9 斗士 IDLE → Tick 14 法师解晕 IDLE', () => {
    const shieldBash: SkillDef = {
      id: 'shield-bash',
      windupMs: 200,
      recoveryMs: 250,
      energyCost: 20,
      // 斗士 INT=15 -> haste=18；3540 / 1.18 = 3000 实际冷却
      cooldownMs: 3540,
      effect: {
        kind: 'melee',
        range: 80,
        knockback: { distance: 65 },
      },
    };

    const fighterSetup: BattleUnitSetup = {
      id: 'fighter',
      teamId: 'team-fighter',
      x: 680,
      y: 250,
      five: FIGHTER_STATS,
      energy: 100,
      skills: [shieldBash],
    };
    const mageSetup: BattleUnitSetup = {
      id: 'defender-mage',
      teamId: 'team-mage',
      x: 755,
      y: 250,
      five: CASE_C_MAGE_STATS,
      pDef: 25,
      skills: [],
    };

    const snapshots = new Map<number, TickSnapshot>();
    const provider = makeSnapshotProvider(snapshots, (context) => {
      if (context.tick === 0) {
        return [{ unitId: 'fighter', castSkillId: 'shield-bash' }];
      }
      return [];
    });

    const result = runBattle({
      seed: 1,
      units: [fighterSetup, mageSetup],
      decisionProvider: provider,
      recordEvents: true,
    });

    const events = result.events;

    // Tick 0：CAST_START（前摇 200 / 后摇 250 / 实际冷却 3000）
    const castStarts = eventsOfType(events, 'CAST_START');
    expect(castStarts).toHaveLength(1);
    expect(castStarts[0]).toMatchObject({
      tick: 0,
      timeMs: 0,
      casterId: 'fighter',
      skillId: 'shield-bash',
      windupMs: 200,
      recoveryMs: 250,
      cooldownMs: 3000,
    });

    // Tick 4：判定帧生效、命中并撞墙
    const castActivates = eventsOfType(events, 'CAST_ACTIVATE');
    expect(castActivates).toHaveLength(1);
    expect(castActivates[0]).toMatchObject({
      tick: 4,
      timeMs: 200,
      casterId: 'fighter',
      skillId: 'shield-bash',
    });
    expect(eventsOfType(events, 'CAST_INTERRUPT')).toHaveLength(0);

    const wallSlams = eventsOfType(events, 'WALL_SLAM');
    expect(wallSlams).toHaveLength(1);
    const slam = wallSlams[0]!;
    expect(slam.tick).toBe(4);
    expect(slam.sourceId).toBe('fighter');
    expect(slam.skillId).toBe('shield-bash');
    expect(slam.targetId).toBe('defender-mage');
    expect(slam.impact.kind).toBe('boundary');
    expect(slam.damage.postMitDmg).toBeCloseTo(56, 10);
    expect(slam.damage.actualHpLoss).toBe(56);
    expect(slam.damage.traumaAdd).toBe(10);
    expect(slam.cc.appliedDurationMs).toBe(500);
    expect(slam.stunAppliedMs).toBe(500);

    // Tick 4：眩晕 500ms 施加；Tick 14：眩晕到期移除
    const statusApplies = eventsOfType(events, 'STATUS_APPLY');
    expect(
      statusApplies.filter(
        (event) => event.targetId === 'defender-mage' && event.kind === 'stun',
      ),
    ).toEqual([
      expect.objectContaining({
        tick: 4,
        targetId: 'defender-mage',
        sourceId: 'fighter',
        statusId: 'stun',
        kind: 'stun',
        durationMs: 500,
      }),
    ]);

    const statusExpires = eventsOfType(events, 'STATUS_EXPIRE');
    expect(
      statusExpires.filter(
        (event) =>
          event.targetId === 'defender-mage' && event.statusId === 'stun',
      ),
    ).toEqual([
      expect.objectContaining({
        tick: 14,
        timeMs: 700,
        targetId: 'defender-mage',
        statusId: 'stun',
        kind: 'stun',
      }),
    ]);

    // 快照：snapshots.get(k) = Tick k 开始前（Tick k-1 结束后）
    const tick5 = snapshots.get(5)!; // Tick 4 结束后
    const fighterAt5 = tick5.units['fighter']!;
    expect(fighterAt5.actionState).toBe('ACTIVE');
    expect(fighterAt5.energy).toBe(80);
    expect(fighterAt5.cooldowns['shield-bash']).toBe(3000);

    const mageAt5 = tick5.units['defender-mage']!;
    expect(mageAt5.hp).toBe(819);
    expect(mageAt5.trauma).toBe(10);
    // 未显式传入 energy 时按 defaultInitialEnergy = 30 开局
    expect(mageAt5.energy).toBe(30);
    expect(mageAt5.actionState).toBe('STUNNED');
    expect(mageAt5.statuses).toEqual([
      { id: 'stun', kind: 'stun', remainingMs: 500 },
    ]);
    expect(mageAt5.x).toBe(780);

    // Tick 5~8 斗士后摇
    for (const tick of [6, 7, 8, 9]) {
      expect(snapshots.get(tick)!.units['fighter']!.actionState).toBe('RECOVERY');
    }
    // Tick 9 结束后（Tick 10 开始前）斗士回 IDLE
    expect(snapshots.get(10)!.units['fighter']!.actionState).toBe('IDLE');

    // Tick 13 结束后法师仍 STUNNED（剩余 50ms）
    const mageAt14 = snapshots.get(14)!.units['defender-mage']!;
    expect(mageAt14.actionState).toBe('STUNNED');
    expect(mageAt14.statuses).toEqual([
      { id: 'stun', kind: 'stun', remainingMs: 50 },
    ]);
    // Tick 14 解晕后（Tick 15 开始前）法师回 IDLE 且状态清空
    const mageAt15 = snapshots.get(15)!.units['defender-mage']!;
    expect(mageAt15.actionState).toBe('IDLE');
    expect(mageAt15.statuses).toEqual([]);
    expect(mageAt15.x).toBe(780);
  });

  it('场景 2：骷髅 4 次心跳掉 20 HP → Tick 41 溢出 60 溅射本体并返 30% CD（4000→2800）→ 本体阵亡同 Tick 全消', () => {
    const seed = 12345;
    // 本场第一处随机消费：Tick 41 斗士「处决」的 varianceRoll / hitTypeRoll
    const prngProbe = createMulberry32(seed);
    const firstRoll = prngProbe.next();
    const secondRoll = prngProbe.next();
    expect(firstRoll).toBe(0.9797282677609473);
    expect(secondRoll).toBe(0.3067522644996643);

    const variance =
      BALANCE.combat.varianceMin + firstRoll * BALANCE.combat.varianceSpan;
    // 使折减后伤害 postMitDmg = 240（满额斩杀 180 HP 骷髅，溢出 60）
    const baseDmg = 240 / variance;

    const fighterStats: FiveStats = {
      con: 20,
      str: 20,
      agi: 20,
      int: 0,
      spi: 40,
    };
    const necroStats: FiveStats = {
      con: 0,
      str: 0,
      agi: 0,
      int: 30,
      spi: 70,
    };

    // 斗士 AGI=20 -> critRate=0.17，擦伤窗口 0.10；secondRoll=0.3067 落在普通命中
    const fighterCritRate = BALANCE.stats.agi.baseCritRate + 20 * BALANCE.stats.agi.critRatePerAgi;
    expect(fighterCritRate).toBeCloseTo(0.17, 10);
    expect(secondRoll).toBeGreaterThan(fighterCritRate + BALANCE.combat.grazeWindow);

    const raiseUndead: SkillDef = {
      id: 'raise-undead',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 20,
      cooldownMs: 1000,
      ignoresGcd: true,
      effect: {
        kind: 'summon',
        summon: { maxHp: 200 },
        count: 3,
        spawnOffset: { x: 0, y: -100 },
      },
    };

    const execute: SkillDef = {
      id: 'execute',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 20,
      cooldownMs: 4000,
      ignoresGcd: true,
      effect: {
        kind: 'melee',
        range: 145,
        damage: {
          baseDmg,
          scaling: 'none',
          ratio: 0,
          school: 'true',
          dodgeable: false,
        },
      },
    };

    const fighterSetup: BattleUnitSetup = {
      id: 'fighter',
      teamId: 'team-a',
      x: 100,
      y: 100,
      five: fighterStats,
      energy: 100,
      skills: [execute],
    };
    const necroSetup: BattleUnitSetup = {
      id: 'necromancer',
      teamId: 'team-b',
      x: 240,
      y: 200,
      five: necroStats,
      hp: 60,
      energy: 100,
      skills: [raiseUndead],
    };

    const snapshots = new Map<number, TickSnapshot>();
    const provider = makeSnapshotProvider(snapshots, (context) => {
      if (context.tick === 0) {
        return [{ unitId: 'necromancer', castSkillId: 'raise-undead' }];
      }
      if (context.tick === 41) {
        return [{ unitId: 'fighter', castSkillId: 'execute' }];
      }
      return [];
    });

    const result = runBattle({
      seed,
      units: [fighterSetup, necroSetup],
      decisionProvider: provider,
      recordEvents: true,
    });
    const events = result.events;

    // Tick 0：死灵召唤 3 只骷髅（240/270/300, y=100）
    const summonSpawns = eventsOfType(events, 'SUMMON_SPAWN');
    expect(summonSpawns).toHaveLength(3);
    expect(summonSpawns.map((event) => event.summonId)).toEqual([
      'summon-1',
      'summon-2',
      'summon-3',
    ]);
    expect(summonSpawns.map((event) => [event.x, event.y])).toEqual([
      [240, 100],
      [270, 100],
      [300, 100],
    ]);
    for (const spawn of summonSpawns) {
      expect(spawn).toMatchObject({
        tick: 0,
        ownerId: 'necromancer',
        teamId: 'team-b',
        hp: 200,
        maxHp: 200,
        cap: 3,
      });
    }

    // Tick 10/20/30/40：4 次 500ms 心跳每只掉 5 HP → summon-1 剩 180
    const decays = eventsOfType(events, 'SUMMON_DECAY');
    expect(decays).toHaveLength(12);
    expect(decays.every((event) => event.amount === 5)).toBe(true);
    const decaysOfFirst = decays.filter((event) => event.summonId === 'summon-1');
    expect(decaysOfFirst.map((event) => event.tick)).toEqual([10, 20, 30, 40]);
    expect(decaysOfFirst.map((event) => event.hpAfter)).toEqual([195, 190, 185, 180]);

    // Tick 41 开始前（Tick 40 结束后）：骷髅 180，死灵 60
    const tick41 = snapshots.get(41)!;
    expect(tick41.units['summon-1']!.hp).toBe(180);
    expect(tick41.units['necromancer']!.hp).toBe(60);
    expect(tick41.units['summon-3']!.hp).toBe(180);

    // Tick 41：仅两次伤害（主伤害 + 溢出溅射）
    const damages = eventsOfType(events, 'DAMAGE');
    expect(damages).toHaveLength(2);
    expect(damages.every((event) => event.tick === 41)).toBe(true);

    const mainHit = damages[0]!;
    expect(mainHit).toMatchObject({
      tick: 41,
      sourceId: 'fighter',
      sourceTeamId: 'team-a',
      skillId: 'execute',
      sourceKind: 'skill',
      isSecondary: false,
      targetId: 'summon-1',
    });
    expect(mainHit.result.hitType).toBe('normal');
    expect(mainHit.result.variance).toBeCloseTo(variance, 12);
    expect(mainHit.result.postMitDmg).toBeCloseTo(240, 10);
    expect(mainHit.result.actualHpLoss).toBe(180);
    expect(mainHit.result.killed).toBe(true);

    const overflow = mainHit.result.postMitDmg - 180;
    expect(overflow).toBeCloseTo(60, 10);

    // SUMMON_OVERFLOW 仅表示召唤物被击杀时的溢出伤害溅射
    const summonOverflows = eventsOfType(events, 'SUMMON_OVERFLOW');
    expect(summonOverflows).toHaveLength(1);
    expect(summonOverflows[0]).toMatchObject({
      tick: 41,
      summonId: 'summon-1',
      ownerId: 'necromancer',
      killerId: 'fighter',
      killerTeamId: 'team-a',
      skillId: 'execute',
      splashTargetId: 'necromancer',
    });
    expect(summonOverflows[0]!.overflow).toBeCloseTo(overflow, 10);

    const splashHit = damages[1]!;
    expect(splashHit).toMatchObject({
      tick: 41,
      sourceId: 'fighter',
      sourceTeamId: 'team-a',
      skillId: 'execute',
      sourceKind: 'splash',
      isSecondary: true,
      targetId: 'necromancer',
    });
    expect(splashHit.result.postMitDmg).toBeCloseTo(overflow, 12);
    expect(splashHit.result.actualHpLoss).toBe(60);
    expect(splashHit.result.killed).toBe(true);

    // 死亡：骷髅（KILLED）与死灵本体（被溅射）
    const deaths = eventsOfType(events, 'UNIT_DEATH');
    expect(deaths).toHaveLength(2);
    expect(deaths[0]).toMatchObject({
      tick: 41,
      unitId: 'summon-1',
      isSummon: true,
      ownerId: 'necromancer',
      killerId: 'fighter',
      skillId: 'execute',
    });
    expect(deaths[1]).toMatchObject({
      tick: 41,
      unitId: 'necromancer',
      teamId: 'team-b',
      isSummon: false,
      killerId: 'fighter',
      skillId: 'execute',
    });

    // 离场：骷髅 1 被击杀，其余存活骷髅同 Tick 因召唤主阵亡全数 OWNER_DEAD
    const despawns = eventsOfType(events, 'SUMMON_DESPAWN');
    expect(despawns).toHaveLength(3);
    expect(despawns.map((event) => [event.summonId, event.reason])).toEqual([
      ['summon-1', 'KILLED'],
      ['summon-2', 'OWNER_DEAD'],
      ['summon-3', 'OWNER_DEAD'],
    ]);
    expect(despawns.every((event) => event.tick === 41)).toBe(true);

    // 击杀返还 30% 剩余冷却：4000 -> 3000 -> 2800
    const fighterFinal = result.finalUnits.find((unit) => unit.id === 'fighter')!;
    expect(fighterFinal.cooldowns['execute']).toBe(2800);
    expect(fighterFinal.alive).toBe(true);

    const necroFinal = result.finalUnits.find((unit) => unit.id === 'necromancer')!;
    expect(necroFinal.alive).toBe(false);
    expect(necroFinal.hp).toBe(0);

    for (const summonId of ['summon-1', 'summon-2', 'summon-3']) {
      const summonFinal = result.finalUnits.find((unit) => unit.id === summonId)!;
      expect(summonFinal.alive).toBe(false);
      expect(summonFinal.despawned).toBe(true);
    }

    // 终局：击杀发生在 Tick 41，Tick 41 结算完成后（共 42 个 Tick）结束
    expect(result.outcome).toBe('ELIMINATION');
    expect(result.winnerTeamId).toBe('team-a');
    expect(result.elapsedTicks).toBe(42);
    expect(result.elapsedMs).toBe(2100);

    const battleEnds = eventsOfType(events, 'BATTLE_END');
    expect(battleEnds).toHaveLength(1);
    expect(battleEnds[0]).toMatchObject({
      tick: 41,
      timeMs: 2050,
      outcome: 'ELIMINATION',
      winnerTeamId: 'team-a',
      elapsedTicks: 42,
      elapsedMs: 2100,
    });
  });
});

/* ------------------------------------------------------------------ */
/* 2. 召唤人口上限 FIFO 驱逐                                            */
/* ------------------------------------------------------------------ */

describe('召唤人口上限 FIFO 驱逐', () => {
  it('上限 3 时召唤第 4 只立刻驱逐第 1 只，场上始终 <= 3', () => {
    const raiseOne: SkillDef = {
      id: 'raise-one',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 0,
      cooldownMs: 0,
      ignoresGcd: true,
      effect: {
        kind: 'summon',
        summon: { maxHp: 500 },
        count: 1,
        spawnOffset: { x: 0, y: 80 },
      },
    };

    const summoner: BattleUnitSetup = {
      id: 'summoner',
      teamId: 'team-a',
      x: 200,
      y: 300,
      five: { con: 20, str: 0, agi: 0, int: 40, spi: 40 },
      energy: 100,
      summonCap: 3,
      skills: [raiseOne],
    };
    const dummy: BattleUnitSetup = {
      id: 'dummy',
      teamId: 'team-b',
      x: 700,
      y: 100,
      five: { con: 0, str: 0, agi: 0, int: 0, spi: 0 },
      energy: 0,
      skills: [],
    };

    const snapshots = new Map<number, TickSnapshot>();
    const provider = makeSnapshotProvider(snapshots, (context) => {
      if (context.tick >= 20) return [];
      return [{ unitId: 'summoner', castSkillId: 'raise-one' }];
    });

    const result = runBattle({
      seed: 7,
      units: [summoner, dummy],
      decisionProvider: provider,
      recordEvents: true,
    });
    const events = result.events;

    const spawns = eventsOfType(events, 'SUMMON_SPAWN');
    expect(spawns).toHaveLength(10);
    expect(spawns.map((event) => event.summonId)).toEqual([
      'summon-1',
      'summon-2',
      'summon-3',
      'summon-4',
      'summon-5',
      'summon-6',
      'summon-7',
      'summon-8',
      'summon-9',
      'summon-10',
    ]);

    // FIFO 驱逐只发 SUMMON_DESPAWN(CAP_EVICTED)，不发射 SUMMON_OVERFLOW
    expect(eventsOfType(events, 'SUMMON_OVERFLOW')).toHaveLength(0);

    const capEvictions = eventsOfType(events, 'SUMMON_DESPAWN').filter(
      (event) => event.reason === 'CAP_EVICTED',
    );
    expect(capEvictions).toHaveLength(7);
    expect(capEvictions[0]).toMatchObject({
      tick: 6,
      summonId: 'summon-1',
      ownerId: 'summoner',
      reason: 'CAP_EVICTED',
    });
    expect(capEvictions.map((event) => event.summonId)).toEqual([
      'summon-1',
      'summon-2',
      'summon-3',
      'summon-4',
      'summon-5',
      'summon-6',
      'summon-7',
    ]);
    expect(capEvictions.map((event) => event.tick)).toEqual([
      6, 8, 10, 12, 14, 16, 18,
    ]);

    // Tick 4 后：场上 summon-1~3（3 只）；Tick 6 后：summon-1 被驱逐，只剩 2/3/4
    const aliveSummonIds = (tick: number): string[] =>
      Object.values(snapshots.get(tick)!.units)
        .filter((unit) => unit.isSummon && unit.ownerId === 'summoner')
        .map((unit) => unit.id)
        .sort();

    expect(aliveSummonIds(5)).toEqual(['summon-1', 'summon-2', 'summon-3']);
    expect(aliveSummonIds(7)).toEqual(['summon-2', 'summon-3', 'summon-4']);

    // 全程任意快照存活召唤物数量不超过上限 3，且确实达到过 3
    let maxAlive = 0;
    for (const snapshot of snapshots.values()) {
      const count = Object.values(snapshot.units).filter(
        (unit) => unit.isSummon && unit.ownerId === 'summoner',
      ).length;
      if (count > maxAlive) maxAlive = count;
    }
    expect(maxAlive).toBe(3);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 弹道 / 地面区域 / 拾取物                                          */
/* ------------------------------------------------------------------ */

describe('弹道、地面区域与拾取物', () => {
  it('弹道撞启用中的石柱销毁不穿墙；关闭石柱后可正常命中', () => {
    const bolt: SkillDef = {
      id: 'bolt',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 20,
      cooldownMs: 1000,
      ignoresGcd: true,
      effect: {
        kind: 'projectile',
        speed: 600,
        radius: 4,
        maxDistance: 1000,
        damage: {
          baseDmg: 100,
          scaling: 'none',
          ratio: 0,
          school: 'true',
          dodgeable: false,
        },
      },
    };

    const archer: BattleUnitSetup = {
      id: 'archer',
      teamId: 'team-a',
      x: 150,
      y: 250,
      five: { con: 20, str: 0, agi: 0, int: 0, spi: 80 },
      energy: 100,
      skills: [bolt],
    };
    const target: BattleUnitSetup = {
      id: 'target',
      teamId: 'team-b',
      x: 650,
      y: 250,
      five: { con: 30, str: 0, agi: 0, int: 0, spi: 70 },
      skills: [],
    };

    const provider = makeSnapshotProvider(new Map(), (context) => {
      if (context.tick === 0) return [{ unitId: 'archer', castSkillId: 'bolt' }];
      return [];
    });

    // 有石柱：弹道在 (260,250) 石柱处被销毁
    const pillarResult = runBattle({
      seed: 11,
      units: [archer, target],
      decisionProvider: provider,
      recordEvents: true,
    });

    const pillarSpawns = eventsOfType(pillarResult.events, 'PROJECTILE_SPAWN');
    expect(pillarSpawns).toHaveLength(1);
    expect(pillarSpawns[0]).toMatchObject({
      tick: 0,
      ownerId: 'archer',
      skillId: 'bolt',
      x: 150,
      y: 250,
      dirX: 1,
      dirY: 0,
      speed: 600,
      radius: 4,
      maxDistance: 1000,
      pierceCount: 0,
    });
    expect(eventsOfType(pillarResult.events, 'PROJECTILE_HIT')).toHaveLength(0);
    expect(eventsOfType(pillarResult.events, 'DAMAGE')).toHaveLength(0);
    const targetAfterPillar = pillarResult.finalUnits.find((u) => u.id === 'target')!;
    expect(targetAfterPillar.hp).toBe(targetAfterPillar.maxHp);

    // 空场（关闭石柱）：弹道穿过原石柱位置命中 target
    const snapshotsEmpty = new Map<number, TickSnapshot>();
    const emptyProvider = makeSnapshotProvider(snapshotsEmpty, (context) => {
      if (context.tick === 0) return [{ unitId: 'archer', castSkillId: 'bolt' }];
      return [];
    });
    const emptyArena: ArenaConfig = { ...BALANCE.arena, pillarsEnabled: false };
    const emptyResult = runBattle({
      seed: 11,
      units: [archer, target],
      arena: emptyArena,
      decisionProvider: emptyProvider,
      recordEvents: true,
    });

    const hits = eventsOfType(emptyResult.events, 'PROJECTILE_HIT');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      ownerId: 'archer',
      skillId: 'bolt',
      targetId: 'target',
      killed: false,
    });
    const emptyDamages = eventsOfType(emptyResult.events, 'DAMAGE');
    expect(emptyDamages).toHaveLength(1);
    expect(emptyDamages[0]).toMatchObject({
      sourceId: 'archer',
      sourceKind: 'projectile',
      skillId: 'bolt',
      targetId: 'target',
      isSecondary: false,
    });
    // 命中后弹道销毁：命中后的下一个 Tick 快照里弹道数为 0
    const afterHitTick = hits[0]!.tick + 1;
    expect(snapshotsEmpty.get(afterHitTick)!.projectiles).toBe(0);
  });

  it('地面区域按 tickIntervalMs 周期生效并在到期后销毁', () => {
    const flameZone: SkillDef = {
      id: 'flame-zone',
      windupMs: 0,
      recoveryMs: 0,
      energyCost: 20,
      cooldownMs: 5000,
      ignoresGcd: true,
      effect: {
        kind: 'zone',
        radius: 80,
        durationMs: 500,
        tickIntervalMs: 250,
        targetSide: 'enemy',
        center: 'self',
        damage: {
          baseDmg: 50,
          scaling: 'none',
          ratio: 0,
          school: 'true',
          dodgeable: false,
        },
      },
    };

    const pyromancer: BattleUnitSetup = {
      id: 'pyromancer',
      teamId: 'team-a',
      x: 150,
      y: 150,
      five: { con: 20, str: 0, agi: 0, int: 0, spi: 80 },
      energy: 100,
      skills: [flameZone],
    };
    const dummy: BattleUnitSetup = {
      id: 'dummy',
      teamId: 'team-b',
      x: 190,
      y: 150,
      five: { con: 0, str: 0, agi: 0, int: 0, spi: 0 },
      energy: 0,
      skills: [],
    };

    const snapshots = new Map<number, TickSnapshot>();
    const provider = makeSnapshotProvider(snapshots, (context) => {
      if (context.tick === 0) {
        return [{ unitId: 'pyromancer', castSkillId: 'flame-zone' }];
      }
      return [];
    });

    const result = runBattle({
      seed: 13,
      units: [pyromancer, dummy],
      decisionProvider: provider,
      recordEvents: true,
    });
    const events = result.events;

    const zoneSpawns = eventsOfType(events, 'ZONE_SPAWN');
    expect(zoneSpawns).toHaveLength(1);
    expect(zoneSpawns[0]).toMatchObject({
      tick: 0,
      ownerId: 'pyromancer',
      teamId: 'team-a',
      skillId: 'flame-zone',
      x: 150,
      y: 150,
      radius: 80,
      durationMs: 500,
      tickIntervalMs: 250,
      targetSide: 'enemy',
    });

    const zoneTicks = eventsOfType(events, 'ZONE_TICK');
    expect(zoneTicks).toHaveLength(2);
    expect(zoneTicks.map((event) => event.tick)).toEqual([5, 10]);
    for (const zoneTick of zoneTicks) {
      expect(zoneTick).toMatchObject({
        ownerId: 'pyromancer',
        skillId: 'flame-zone',
        x: 150,
        y: 150,
        radius: 80,
        affectedIds: ['dummy'],
      });
    }

    const zoneDamages = eventsOfType(events, 'DAMAGE');
    expect(zoneDamages).toHaveLength(2);
    expect(zoneDamages.map((event) => event.tick)).toEqual([5, 10]);
    for (const damage of zoneDamages) {
      expect(damage).toMatchObject({
        sourceId: 'pyromancer',
        sourceKind: 'zone',
        skillId: 'flame-zone',
        targetId: 'dummy',
        isSecondary: false,
      });
    }
    const totalZoneDamage = zoneDamages.reduce(
      (sum, event) => sum + event.result.actualHpLoss,
      0,
    );
    expect(totalZoneDamage).toBeGreaterThan(0);

    // Tick 5 后：区域仍在场且已造成一次伤害
    const snap6 = snapshots.get(6)!; // Tick 5 结束后
    expect(snap6.zones).toBe(1);
    expect(snap6.units['dummy']!.hp).toBe(500 - zoneDamages[0]!.result.actualHpLoss);

    // Tick 9 后区域仍在场；Tick 10 结算最后一次后到期销毁
    expect(snapshots.get(10)!.zones).toBe(1);
    const snap11 = snapshots.get(11)!; // Tick 10 结束后
    expect(snap11.zones).toBe(0);
    expect(snap11.units['dummy']!.hp).toBe(500 - totalZoneDamage);
  });

  it('拾取物仅存活英雄可拾取：召唤物踩过不触发、英雄回血受创伤上限约束、回能钳位、超时消失', () => {
    const heroOne: BattleUnitSetup = {
      id: 'hero-1',
      teamId: 'team-a',
      x: 400,
      y: 150,
      five: { con: 30, str: 0, agi: 0, int: 0, spi: 70 },
      hp: 500,
      trauma: 200,
      energy: 100,
      skills: [],
    };
    const heroTwo: BattleUnitSetup = {
      id: 'hero-2',
      teamId: 'team-b',
      x: 200,
      y: 150,
      five: { con: 20, str: 0, agi: 0, int: 0, spi: 80 },
      hp: 1000,
      energy: 90,
      maxEnergy: 100,
      skills: [],
    };
    const summon: BattleUnitSetup = {
      id: 'summon-0',
      teamId: 'team-a',
      isSummon: true,
      ownerId: 'hero-1',
      x: 600,
      y: 150,
      five: { con: 0, str: 0, agi: 0, int: 0, spi: 0 },
      energy: 0,
      skills: [],
    };

    const snapshots = new Map<number, TickSnapshot>();
    const provider = makeSnapshotProvider(snapshots);

    const result = runBattle({
      seed: 17,
      units: [heroOne, heroTwo, summon],
      pickups: [
        { id: 'pickup-heal', kind: 'heal', x: 400, y: 150, amount: 10000 },
        { id: 'pickup-energy', kind: 'energy', x: 200, y: 150, amount: 50 },
        { id: 'pickup-summon', kind: 'energy', x: 600, y: 150, amount: 50 },
        {
          id: 'pickup-timeout',
          kind: 'buff',
          x: 100,
          y: 400,
          amount: 0,
          maxLifetimeMs: 100,
        },
      ],
      decisionProvider: provider,
      recordEvents: true,
    });
    const events = result.events;

    // Tick 0：4 个拾取物生成事件
    const pickupSpawns = eventsOfType(events, 'PICKUP_SPAWN');
    expect(pickupSpawns).toHaveLength(4);
    expect(pickupSpawns.map((event) => event.pickupId)).toEqual([
      'pickup-heal',
      'pickup-energy',
      'pickup-summon',
      'pickup-timeout',
    ]);
    expect(pickupSpawns[3]).toMatchObject({
      kind: 'buff',
      maxLifetimeMs: 100,
    });

    // 仅英雄英雄 1 / 英雄 2 各拾取一个，召唤物踩着的 pickup-summon 不触发
    const collects = eventsOfType(events, 'PICKUP_COLLECT');
    expect(collects).toHaveLength(2);
    expect(collects[0]).toMatchObject({
      tick: 1,
      pickupId: 'pickup-heal',
      unitId: 'hero-1',
      teamId: 'team-a',
      kind: 'heal',
      amount: 10000,
      hpAfter: 1050, // effectiveMaxHp = 1250 - 200 = 1050，最多只能回到 1050
      energyAfter: 100,
    });
    expect(collects[1]).toMatchObject({
      tick: 1,
      pickupId: 'pickup-energy',
      unitId: 'hero-2',
      teamId: 'team-b',
      kind: 'energy',
      amount: 50,
      hpAfter: 1000,
      energyAfter: 100, // 90 + 50 钳位至 maxEnergy 100
    });
    expect(collects.some((event) => event.unitId === 'summon-0')).toBe(false);

    // 统计：治疗受创伤上限截断（10000 -> 实际 550）
    expect(result.stats.perUnit['hero-1']?.healingReceived).toBe(550);

    // Tick 1 结束后（Tick 2 开始前）：pickup-heal / pickup-energy 已销毁；timeout 尚未到期（仅剩 50ms）
    const snap2 = snapshots.get(2)!;
    expect(snap2.pickups).toEqual(['pickup-summon', 'pickup-timeout']);
    expect(snap2.units['hero-1']!.hp).toBe(1050);
    expect(snap2.units['hero-2']!.energy).toBe(100);

    // Tick 2 结束后：timeout 超时自动消失（经过 2 Tick = 100ms）
    const snap3 = snapshots.get(3)!;
    expect(snap3.pickups).toEqual(['pickup-summon']);

    // 召唤物一直站在 pickup-summon 上：Tick 100 结束后该拾取物仍未被拾取
    const snap101 = snapshots.get(101)!;
    expect(snap101.pickups).toEqual(['pickup-summon']);

    // 默认 10000ms 寿命到期（200 Tick）后自动消失
    const snap201 = snapshots.get(201)!;
    expect(snap201.pickups).toEqual([]);
    expect(eventsOfType(events, 'PICKUP_COLLECT')).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/* 4. 确定性回放与日志开关                                              */
/* ------------------------------------------------------------------ */

describe('确定性回放与事件日志开关', () => {
  const slash: SkillDef = {
    id: 'slash',
    windupMs: 100,
    recoveryMs: 100,
    energyCost: 15,
    cooldownMs: 1500,
    effect: {
      kind: 'melee',
      range: 160,
      knockback: { distance: 30 },
      damage: {
        baseDmg: 70,
        scaling: 'physAtk',
        ratio: 0.5,
        school: 'physical',
        dodgeable: true,
      },
      statuses: [
        {
          kind: 'dot',
          id: 'bleed',
          durationMs: 1000,
          damagePerHeartbeat: 12,
          school: 'physical',
        },
      ],
    },
  };

  const fireball: SkillDef = {
    id: 'fireball',
    windupMs: 0,
    recoveryMs: 100,
    energyCost: 20,
    cooldownMs: 1000,
    effect: {
      kind: 'projectile',
      speed: 400,
      radius: 6,
      maxDistance: 500,
      pierceCount: 0,
      damage: {
        baseDmg: 60,
        scaling: 'magicAtk',
        ratio: 0.4,
        school: 'magic',
        dodgeable: true,
      },
      hardControl: { durationMs: 150 },
    },
  };

  const flameZone: SkillDef = {
    id: 'flame-zone',
    windupMs: 150,
    recoveryMs: 150,
    energyCost: 25,
    cooldownMs: 4000,
    effect: {
      kind: 'zone',
      radius: 75,
      durationMs: 800,
      tickIntervalMs: 300,
      targetSide: 'enemy',
      center: 'nearest-enemy',
      damage: {
        baseDmg: 35,
        scaling: 'magicAtk',
        ratio: 0.5,
        school: 'magic',
        dodgeable: true,
      },
    },
  };

  const raise: SkillDef = {
    id: 'raise',
    windupMs: 0,
    recoveryMs: 0,
    energyCost: 20,
    cooldownMs: 2500,
    effect: {
      kind: 'summon',
      summon: { maxHp: 120 },
      count: 1,
      spawnOffset: { x: 0, y: 60 },
    },
  };

  const mend: SkillDef = {
    id: 'mend',
    windupMs: 100,
    recoveryMs: 100,
    energyCost: 20,
    cooldownMs: 2000,
    effect: { kind: 'heal', amount: 90, target: 'lowest-ally' },
  };

  const ward: SkillDef = {
    id: 'ward',
    windupMs: 0,
    recoveryMs: 100,
    energyCost: 20,
    cooldownMs: 3000,
    effect: { kind: 'shield', amount: 80, durationMs: 2000, target: 'lowest-ally' },
  };

  const replayUnits: BattleUnitSetup[] = [
    {
      id: 'a-fighter',
      teamId: 'team-alpha',
      x: 330,
      y: 250,
      five: { con: 30, str: 30, agi: 25, int: 5, spi: 10 },
      energy: 100,
      skills: [slash],
    },
    {
      id: 'a-mage',
      teamId: 'team-alpha',
      x: 200,
      y: 120,
      five: { con: 15, str: 0, agi: 5, int: 50, spi: 30 },
      energy: 100,
      skills: [fireball, flameZone],
    },
    {
      id: 'b-necro',
      teamId: 'team-beta',
      x: 470,
      y: 250,
      five: { con: 20, str: 0, agi: 0, int: 40, spi: 40 },
      energy: 100,
      summonCap: 3,
      skills: [raise],
    },
    {
      id: 'b-priest',
      teamId: 'team-beta',
      x: 620,
      y: 150,
      five: { con: 20, str: 0, agi: 0, int: 10, spi: 70 },
      energy: 100,
      skills: [mend, ward],
    },
  ];

  /** 纯确定性循环决策器（无内部状态，按 tick + units 顺序轮换技能）。 */
  function makeCyclicProvider(): DecisionProvider {
    return {
      decide(context) {
        const commands: UnitCommand[] = [];
        for (let index = 0; index < context.units.length; index++) {
          const unit = context.units[index]!;
          if (unit.isSummon) continue;
          if (unit.actionState !== 'IDLE' && unit.actionState !== 'MOVE') continue;
          if (unit.skills.length === 0) continue;
          const skill = unit.skills[(context.tick + index) % unit.skills.length]!;
          commands.push({ unitId: unit.id, castSkillId: skill.id });
        }
        return commands;
      },
    };
  }

  it('相同阵容与 seed 连续跑 2 次（recordEvents:true）：BattleResult 与完整 events[] 深度相等', () => {
    const config: BattleConfig = {
      seed: 12345,
      units: replayUnits,
      decisionProvider: makeCyclicProvider(),
      recordEvents: true,
    };

    const runA = runBattle(config);
    const runB = runBattle({
      ...config,
      decisionProvider: makeCyclicProvider(),
    });

    expect(runA).toEqual(runB);
    expect(runA.events.length).toBeGreaterThan(0);
    expect(runA.elapsedTicks).toBeLessThanOrEqual(MAX_TICKS);
    expect(runA.elapsedMs).toBe(runA.elapsedTicks * TICK_MS);

    // 事件流覆盖多类战场实体事件
    const types = new Set(runA.events.map((event) => event.type));
    expect(types.has('CAST_START')).toBe(true);
    expect(types.has('DAMAGE')).toBe(true);
    expect(types.has('BATTLE_END')).toBe(true);
  });

  it('recordEvents:false 时 events 为空但胜负、耗时、终局血量与统计完全一致', () => {
    const logged = runBattle({
      seed: 12345,
      units: replayUnits,
      decisionProvider: makeCyclicProvider(),
      recordEvents: true,
    });
    const silent = runBattle({
      seed: 12345,
      units: replayUnits,
      decisionProvider: makeCyclicProvider(),
      recordEvents: false,
    });

    expect(silent.events).toEqual([]);
    expect(silent.outcome).toBe(logged.outcome);
    expect(silent.winnerTeamId).toBe(logged.winnerTeamId);
    expect(silent.elapsedTicks).toBe(logged.elapsedTicks);
    expect(silent.elapsedMs).toBe(logged.elapsedMs);
    expect(silent.finalUnits).toEqual(logged.finalUnits);
    expect(silent.stats).toEqual(logged.stats);

    // 默认不传 recordEvents 时等同于关闭日志
    const defaulted = runBattle({
      seed: 12345,
      units: replayUnits,
      decisionProvider: makeCyclicProvider(),
    });
    expect(defaulted.events).toEqual([]);
    expect(defaulted).toEqual(silent);
  });
});

/* ------------------------------------------------------------------ */
/* 5. 60s 硬超时确定性裁决                                              */
/* ------------------------------------------------------------------ */

describe('60s 硬超时确定性裁决', () => {
  it('固定步长 50ms / 硬上限 1200 ticks', () => {
    expect(TICK_MS).toBe(50);
    expect(MAX_TICKS).toBe(1200);
  });

  it('双方空过至 1200 ticks：按剩余英雄血量百分比 -> 总有效伤害 -> 阵营 ID 字典序裁决，不死循环', () => {
    const result = runBattle({
      seed: 777,
      units: [
        {
          id: 'a-hero',
          teamId: 'team-a',
          x: 100,
          y: 100,
          five: { con: 30, str: 0, agi: 0, int: 0, spi: 70 },
          skills: [],
        },
        {
          id: 'b-hero',
          teamId: 'team-b',
          x: 700,
          y: 400,
          five: { con: 30, str: 0, agi: 0, int: 0, spi: 70 },
          skills: [],
        },
      ],
      recordEvents: true,
    });

    expect(result.outcome).toBe('TIMEOUT');
    expect(result.elapsedTicks).toBe(1200);
    expect(result.elapsedMs).toBe(60000);
    // 双方血量 100%、有效伤害 0 -> 阵营 ID 字典序较小者（team-a）获胜
    expect(result.winnerTeamId).toBe('team-a');
    for (const unit of result.finalUnits) {
      expect(unit.hp).toBe(unit.maxHp);
      expect(unit.alive).toBe(true);
    }

    const battleEnds = eventsOfType(result.events, 'BATTLE_END');
    expect(battleEnds).toHaveLength(1);
    expect(battleEnds[0]).toMatchObject({
      tick: 1199,
      timeMs: 59950,
      outcome: 'TIMEOUT',
      winnerTeamId: 'team-a',
      elapsedTicks: 1200,
      elapsedMs: 60000,
    });
    // 满血无 DoT 时心跳不产生无意义的 HEAL(0) 事件：全程仅 BATTLE_END
    expect(result.events.map((event) => event.type)).toEqual(['BATTLE_END']);
    expect(result.stats.perTeam['team-a']).toMatchObject({
      remainingHeroHpPct: 1,
      damageDealt: 0,
    });
    expect(result.stats.perTeam['team-b']).toMatchObject({
      remainingHeroHpPct: 1,
      damageDealt: 0,
    });
  });

  it('超时裁决第一优先级：剩余英雄总血量百分比高者获胜', () => {
    const result = runBattle({
      seed: 777,
      units: [
        {
          id: 'a-hero',
          teamId: 'team-a',
          x: 100,
          y: 100,
          five: { con: 0, str: 0, agi: 0, int: 0, spi: 0 },
          hp: 250,
          skills: [],
        },
        {
          id: 'b-hero',
          teamId: 'team-b',
          x: 700,
          y: 400,
          five: { con: 30, str: 0, agi: 0, int: 0, spi: 70 },
          skills: [],
        },
      ],
      recordEvents: false,
    });

    expect(result.outcome).toBe('TIMEOUT');
    expect(result.elapsedTicks).toBe(1200);
    expect(result.elapsedMs).toBe(60000);
    // team-a：250 / 500 = 50%；team-b：1250 / 1250 = 100%
    expect(result.winnerTeamId).toBe('team-b');
    expect(result.events).toEqual([]);
    expect(result.stats.perTeam['team-a']?.remainingHeroHpPct).toBeCloseTo(0.5, 10);
    expect(result.stats.perTeam['team-b']?.remainingHeroHpPct).toBeCloseTo(1, 10);
  });
});
