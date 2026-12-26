import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { createUtilityAi } from '../src/core/ai';
import { runBattle } from '../src/core/engine';
import { createMulberry32 } from '../src/core/prng';
import { generateHeroBuild } from '../src/core/roster';
import {
  BattlePlayer,
  PLAYBACK_SPEEDS,
  type PlaybackSpeed,
} from '../src/client/playback/BattlePlayer';
import {
  interpolateFrames,
  lerpAngleShortest,
  normalizeAngle,
} from '../src/client/playback/interpolator';
import type { PersonalityProfile } from '../src/types/ai';
import type { DecisionProvider, SkillDef } from '../src/types/entities';
import type { BattleEvent } from '../src/types/events';
import type {
  BattleFrameSnapshot,
  BattleReplayResult,
  ProjectileSnapshot,
  UnitSnapshot,
} from '../src/types/snapshot';
import type { ArenaConfig } from '../src/types/spatial';

/* ------------------------------------------------------------------ */
/* 公共工具                                                             */
/* ------------------------------------------------------------------ */

const TEST_SEED = 20260101;

function mixSeed(base: number, salt: number): number {
  let h = (base >>> 0) ^ Math.imul(salt + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** 复刻 CLI 单场回放口径：WARRIOR vs MAGE，x=140/660，y=250，开启性格。 */
function runReplay(seed: number, recordSnapshots?: boolean): BattleReplayResult {
  const normalized = Math.trunc(seed) >>> 0;
  const buildA = generateHeroBuild(
    'WARRIOR',
    createMulberry32(mixSeed(normalized, 1)),
    {
      unitId: 'warrior-a',
      teamId: 'team-a',
      x: 140,
      y: 250,
      personality: true,
    },
  );
  const buildB = generateHeroBuild(
    'MAGE',
    createMulberry32(mixSeed(normalized, 2)),
    {
      unitId: 'mage-b',
      teamId: 'team-b',
      x: 660,
      y: 250,
      personality: true,
    },
  );

  const profiles: Record<string, PersonalityProfile> = {};
  if (buildA.personality) profiles[buildA.setup.id] = buildA.personality;
  if (buildB.personality) profiles[buildB.setup.id] = buildB.personality;

  return runBattle({
    seed: normalized,
    units: [buildA.setup, buildB.setup],
    decisionProvider: createUtilityAi(profiles),
    recordEvents: true,
    ...(recordSnapshots === undefined ? {} : { recordSnapshots }),
  });
}

function assertPlainData(value: unknown, path: string): void {
  if (value === null) return;
  const valueType = typeof value;
  if (valueType === 'number') {
    expect(Number.isFinite(value as number), `${path} 必须是有限数值`).toBe(true);
    return;
  }
  if (valueType === 'string' || valueType === 'boolean') return;
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertPlainData(entry, `${path}[${index}]`),
    );
    return;
  }
  if (valueType === 'object') {
    const proto = Object.getPrototypeOf(value);
    expect(proto === Object.prototype || proto === null, `${path} 必须是 POJO`).toBe(
      true,
    );
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      assertPlainData(entry, `${path}.${key}`);
    }
    return;
  }
  throw new Error(`非可序列化快照字段 @ ${path}: ${valueType}`);
}

function makeUnit(id: string, overrides: Partial<UnitSnapshot> = {}): UnitSnapshot {
  return {
    id,
    teamId: 'team-a',
    archetypeId: 'WARRIOR',
    x: 100,
    y: 100,
    vx: 0,
    vy: 0,
    facing: 0,
    z: 0,
    hp: 100,
    maxHp: 100,
    shield: 0,
    trauma: 0,
    energy: 50,
    maxEnergy: 100,
    actionState: 'idle',
    actionId: null,
    actionProgress: 0,
    teleported: false,
    statusIds: [],
    ...overrides,
  };
}

function makeProjectile(
  id: string,
  overrides: Partial<ProjectileSnapshot> = {},
): ProjectileSnapshot {
  return {
    id,
    ownerId: 'warrior-a',
    kind: 'basic_bolt',
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: 6,
    ...overrides,
  };
}

function makeFrame(
  tick: number,
  units: readonly UnitSnapshot[],
  projectiles: readonly ProjectileSnapshot[] = [],
): BattleFrameSnapshot {
  return {
    tick,
    timeMs: tick * 50,
    units,
    projectiles,
  };
}

function makeCastEvent(tick: number): BattleEvent {
  return {
    tick,
    timeMs: tick * 50,
    type: 'CAST_ACTIVATE',
    casterId: 'a',
    skillId: `skill-${tick}`,
  };
}

/* ------------------------------------------------------------------ */
/* 1. 内核快照开关：默认关闭零分配 + 开启不影响战果                       */
/* ------------------------------------------------------------------ */

describe('runBattle snapshot switch', () => {
  it('defaults recordSnapshots to false and shares the frozen empty frame list', () => {
    const defaulted = runReplay(TEST_SEED);
    const explicitOff = runReplay(TEST_SEED, false);

    expect(defaulted.frames).toEqual([]);
    expect(explicitOff.frames).toEqual([]);
    expect(defaulted.frames).toBe(explicitOff.frames);
    expect(Object.isFrozen(defaulted.frames)).toBe(true);
  });

  it('keeps winner, stats, finalUnits and event stream identical with snapshots on (seed=20260101)', () => {
    const off = runReplay(TEST_SEED, false);
    const on = runReplay(TEST_SEED, true);

    expect(on.winnerTeamId).toBe(off.winnerTeamId);
    expect(on.outcome).toBe(off.outcome);
    expect(on.elapsedTicks).toBe(off.elapsedTicks);
    expect(on.elapsedMs).toBe(off.elapsedMs);
    expect(on.stats).toEqual(off.stats);
    expect(on.finalUnits).toEqual(off.finalUnits);
    expect(on.events).toEqual(off.events);

    // 确定性：同 seed 再跑一次快照逐字段深等。
    const again = runReplay(TEST_SEED, true);
    expect(again.frames).toEqual(on.frames);
  });

  it('records one read-only POJO frame per logic tick and flags dash teleport frames', () => {
    const result = runReplay(TEST_SEED, true);

    expect(result.frames.length).toBe(result.elapsedTicks);
    result.frames.forEach((frame, index) => {
      expect(frame.tick).toBe(index);
      expect(frame.timeMs).toBe(index * BALANCE.time.tickMs);
      expect(frame.units.length).toBeGreaterThan(0);
      for (const unit of frame.units) {
        expect(typeof unit.teleported).toBe('boolean');
        expect(unit.maxHp).toBeGreaterThan(0);
      }
    });

    // 真实对局含位移技能，至少存在一帧带 teleported 标记。
    const teleportFrames = result.frames.filter((frame) =>
      frame.units.some((unit) => unit.teleported),
    );
    expect(teleportFrames.length).toBeGreaterThan(0);

    assertPlainData(result.frames, 'frames');
    expect(() => JSON.stringify(result.frames)).not.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* 2. 瞬移标记：前摇为 0（即时激活）与前摇 > 0（延迟激活）两条路径         */
/* ------------------------------------------------------------------ */

describe('snapshot teleported flag on dash activation', () => {
  const FIVE = { con: 40, str: 20, agi: 20, int: 10, spi: 10 };
  const OPEN_ARENA: ArenaConfig = { ...BALANCE.arena, pillarsEnabled: false };

  function makeBackstepSkill(windupMs: number): SkillDef {
    return {
      id: 'step_back',
      windupMs,
      recoveryMs: 100,
      energyCost: 0,
      cooldownMs: 1000,
      ignoresGcd: true,
      effect: { kind: 'dash', mode: 'BACKSTEP', distance: 100 },
    };
  }

  function runDashBattle(windupMs: number, castTick: number): BattleReplayResult {
    const provider: DecisionProvider = {
      decide(context) {
        if (context.tick === castTick) {
          return [{ unitId: 'caster', castSkillId: 'step_back' }];
        }
        return [];
      },
    };

    return runBattle({
      seed: 7,
      units: [
        {
          id: 'caster',
          teamId: 'team-a',
          five: FIVE,
          x: 300,
          y: 250,
          skills: [makeBackstepSkill(windupMs)],
        },
        {
          id: 'dummy',
          teamId: 'team-b',
          five: FIVE,
          x: 500,
          y: 250,
          skills: [],
        },
      ],
      arena: OPEN_ARENA,
      decisionProvider: provider,
      recordEvents: true,
      recordSnapshots: true,
    });
  }

  function casterAt(result: BattleReplayResult, tick: number): UnitSnapshot {
    const frame = result.frames[tick];
    expect(frame).toBeDefined();
    const unit = frame?.units.find((entry) => entry.id === 'caster');
    if (!unit) throw new Error(`tick ${tick} 缺少 caster 快照`);
    return unit;
  }

  it('marks the instant-activation tick (windup=0) and snaps interpolation instead of lerping', () => {
    const result = runDashBattle(0, 2);

    expect(casterAt(result, 1).x).toBe(300);
    expect(casterAt(result, 1).teleported).toBe(false);

    const teleportFrame = casterAt(result, 2);
    expect(teleportFrame.x).toBe(200);
    expect(teleportFrame.teleported).toBe(true);
    expect(teleportFrame.facing).toBeCloseTo(Math.PI, 10);

    const after = casterAt(result, 3);
    expect(after.x).toBe(200);
    expect(after.teleported).toBe(false);

    // 区间 [tick1, tick2) 的中点直接采用 tick2 坐标（不出现 250 的拖影）。
    const mid = interpolateFrames(result.frames, 75);
    expect(mid).not.toBeNull();
    const midCaster = mid?.units.find((unit) => unit.id === 'caster');
    expect(midCaster?.x).toBe(200);
    expect(midCaster?.teleported).toBe(true);
  });

  it('marks the delayed-activation tick (windup=100ms) reached through stepActionState', () => {
    const result = runDashBattle(100, 1);

    // tick1 启动读条，tick2 前摇剩余 50ms，tick3 踏入 ACTIVE 并瞬移。
    expect(casterAt(result, 1).x).toBe(300);
    expect(casterAt(result, 1).actionState).toBe('windup');
    expect(casterAt(result, 1).teleported).toBe(false);

    expect(casterAt(result, 2).x).toBe(300);
    expect(casterAt(result, 2).teleported).toBe(false);

    const teleportFrame = casterAt(result, 3);
    expect(teleportFrame.x).toBe(200);
    expect(teleportFrame.teleported).toBe(true);
    expect(teleportFrame.actionState).toBe('active');

    const after = casterAt(result, 4);
    expect(after.x).toBe(200);
    expect(after.teleported).toBe(false);

    const activateEvents = result.events.filter(
      (event) => event.type === 'CAST_ACTIVATE' && event.skillId === 'step_back',
    );
    expect(activateEvents.length).toBe(1);
    expect(activateEvents[0]?.tick).toBe(3);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 插值器                                                            */
/* ------------------------------------------------------------------ */

describe('interpolator', () => {
  it('interpolates scalar fields linearly and keeps discrete action fields from frame A', () => {
    const frames: BattleFrameSnapshot[] = [
      makeFrame(0, [
        makeUnit('a', {
          x: 100,
          y: 200,
          z: 0,
          facing: 0.5,
          hp: 100,
          shield: 0,
          actionState: 'windup',
          actionId: 'slash',
          actionProgress: 0.2,
        }),
      ]),
      makeFrame(1, [
        makeUnit('a', {
          x: 200,
          y: 300,
          z: 10,
          facing: 1.5,
          hp: 60,
          shield: 20,
          actionState: 'recover',
          actionId: 'slash',
          actionProgress: 1,
        }),
      ]),
    ];

    const mid = interpolateFrames(frames, 25);
    expect(mid).not.toBeNull();
    expect(mid?.alpha).toBeCloseTo(0.5, 10);
    expect(mid?.tick).toBe(0);
    const unit = mid?.units[0];
    expect(unit?.x).toBeCloseTo(150, 10);
    expect(unit?.y).toBeCloseTo(250, 10);
    expect(unit?.z).toBeCloseTo(5, 10);
    expect(unit?.facing).toBeCloseTo(1.0, 10);
    expect(unit?.hp).toBeCloseTo(80, 10);
    expect(unit?.shield).toBeCloseTo(10, 10);
    // 动作状态/技能 id 离散取 A；状态切换时不插值 progress。
    expect(unit?.actionState).toBe('windup');
    expect(unit?.actionId).toBe('slash');
    expect(unit?.actionProgress).toBeCloseTo(0.2, 10);
    expect(unit?.teleported).toBe(false);

    const early = interpolateFrames(frames, 10);
    expect(early?.alpha).toBeCloseTo(0.2, 10);
    expect(early?.units[0]?.x).toBeCloseTo(120, 10);
    expect(early?.units[0]?.y).toBeCloseTo(220, 10);

    const start = interpolateFrames(frames, 0);
    expect(start?.alpha).toBe(0);
    expect(start?.units[0]?.x).toBeCloseTo(100, 10);
  });

  it('interpolates actionProgress when state and actionId stay the same', () => {
    const frames: BattleFrameSnapshot[] = [
      makeFrame(0, [
        makeUnit('a', {
          actionState: 'windup',
          actionId: 'slash',
          actionProgress: 0.2,
        }),
      ]),
      makeFrame(1, [
        makeUnit('a', {
          actionState: 'windup',
          actionId: 'slash',
          actionProgress: 0.6,
        }),
      ]),
    ];

    const mid = interpolateFrames(frames, 25);
    expect(mid?.units[0]?.actionProgress).toBeCloseTo(0.4, 10);
  });

  it('takes the shortest arc when facing wraps across ±π', () => {
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(Object.is(normalizeAngle(-0), 0)).toBe(true);
    expect(lerpAngleShortest(3, -3, 0.5)).toBeCloseTo(Math.PI, 10);

    const frames: BattleFrameSnapshot[] = [
      makeFrame(0, [makeUnit('a', { facing: 3.0 })]),
      makeFrame(1, [makeUnit('a', { facing: -3.0 })]),
    ];
    const mid = interpolateFrames(frames, 25);
    const facing = mid?.units[0]?.facing ?? 0;
    expect(facing).toBeCloseTo(Math.PI, 10);
    expect(Math.abs(facing)).toBeLessThanOrEqual(Math.PI + 1e-9);
  });

  it('snaps coordinates and facing when the next frame is marked teleported', () => {
    const frames: BattleFrameSnapshot[] = [
      makeFrame(0, [makeUnit('a', { x: 300, y: 250, facing: 0, hp: 100 })]),
      makeFrame(1, [
        makeUnit('a', {
          x: 200,
          y: 250,
          facing: Math.PI,
          hp: 80,
          teleported: true,
        }),
      ]),
    ];

    for (const timeMs of [0, 10, 25, 49]) {
      const sample = interpolateFrames(frames, timeMs);
      const unit = sample?.units[0];
      expect(unit?.x).toBe(200);
      expect(unit?.y).toBe(250);
      expect(unit?.facing).toBeCloseTo(Math.PI, 10);
      expect(unit?.hp).toBe(80);
      expect(unit?.teleported).toBe(true);
    }
  });

  it('hides units and projectiles that only exist in the next frame until the boundary', () => {
    const frames: BattleFrameSnapshot[] = [
      makeFrame(
        0,
        [makeUnit('a', { x: 0 }), makeUnit('old', { x: 50 })],
        [makeProjectile('p0', { x: 10, y: 20 })],
      ),
      makeFrame(
        1,
        [makeUnit('a', { x: 100 }), makeUnit('summon-1', { x: 80, archetypeId: 'SUMMON' })],
        [
          makeProjectile('p0', { x: 30, y: 60 }),
          makeProjectile('p1', { x: 200, y: 200 }),
        ],
      ),
    ];

    const mid = interpolateFrames(frames, 25);
    expect(mid?.units.map((unit) => unit.id)).toEqual(['a', 'old']);
    expect(mid?.units.find((unit) => unit.id === 'old')?.x).toBe(50);
    expect(mid?.projectiles.map((projectile) => projectile.id)).toEqual(['p0']);
    const projectile = mid?.projectiles[0];
    expect(projectile?.x).toBeCloseTo(20, 10);
    expect(projectile?.y).toBeCloseTo(40, 10);
    expect(projectile?.radius).toBe(6);

    const boundary = interpolateFrames(frames, 50);
    expect(boundary?.alpha).toBe(0);
    expect(boundary?.units.map((unit) => unit.id)).toEqual(['a', 'summon-1']);
    expect(boundary?.projectiles.map((projectile) => projectile.id)).toEqual([
      'p0',
      'p1',
    ]);
    expect(boundary?.units.find((unit) => unit.id === 'a')?.x).toBe(100);
  });

  it('clamps to the final frame after the end and handles empty/degenerate input', () => {
    expect(interpolateFrames([], 100)).toBeNull();

    const frames: BattleFrameSnapshot[] = [
      makeFrame(0, [makeUnit('a', { x: 0 })]),
      makeFrame(1, [makeUnit('a', { x: 100 })]),
    ];

    for (const timeMs of [50, 100, 5000]) {
      const sample = interpolateFrames(frames, timeMs);
      expect(sample?.alpha).toBe(0);
      expect(sample?.units[0]?.x).toBe(100);
      expect(sample?.tick).toBe(1);
    }

    const negative = interpolateFrames(frames, -100);
    expect(negative?.alpha).toBe(0);
    expect(negative?.units[0]?.x).toBe(0);

    const nan = interpolateFrames(frames, Number.NaN);
    expect(nan?.units[0]?.x).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* 4. BattlePlayer 播放驱动                                             */
/* ------------------------------------------------------------------ */

function makeLinearFrames(count: number): BattleFrameSnapshot[] {
  const frames: BattleFrameSnapshot[] = [];
  for (let tick = 0; tick < count; tick++) {
    frames.push(makeFrame(tick, [makeUnit('a', { x: tick * 10 })]));
  }
  return frames;
}

describe('BattlePlayer', () => {
  it('does not advance while paused and advances by real dt * speed while playing', () => {
    const player = new BattlePlayer({ frames: makeLinearFrames(3) });

    expect(player.getDurationMs()).toBe(150);
    expect(player.isPlaying()).toBe(false);
    expect(player.isFinished()).toBe(false);

    player.advance(16);
    expect(player.getProgressMs()).toBe(0);
    expect(player.sample()?.units[0]?.x).toBe(0);

    player.play();
    expect(player.isPlaying()).toBe(true);
    player.advance(16);
    expect(player.getProgressMs()).toBeCloseTo(16, 10);
    const sampled = player.sample();
    expect(sampled?.units[0]?.x).toBeCloseTo(3.2, 10);

    player.pause();
    expect(player.isPlaying()).toBe(false);
    player.advance(1000);
    expect(player.getProgressMs()).toBeCloseTo(16, 10);
  });

  it('supports speed multipliers and clamps to finished at the end', () => {
    const player = new BattlePlayer({
      frames: makeLinearFrames(3),
      speed: 2,
      autoPlay: true,
    });

    expect(PLAYBACK_SPEEDS).toEqual([0.5, 1, 2, 4]);
    player.advance(30);
    expect(player.getProgressMs()).toBeCloseTo(60, 10);

    player.setSpeed(4);
    expect(player.getSpeed()).toBe(4);
    player.advance(30);
    expect(player.getProgressMs()).toBe(150);
    expect(player.isFinished()).toBe(true);
    expect(player.isPlaying()).toBe(false);
    expect(player.sample()?.units[0]?.x).toBe(20);

    // 终局后继续 advance 不再变化；非法倍速被忽略。
    player.advance(100);
    expect(player.getProgressMs()).toBe(150);
    player.setSpeed(3 as PlaybackSpeed);
    expect(player.getSpeed()).toBe(4);
  });

  it('restarts from zero and seeks with clamping, skipping past events', () => {
    const events: BattleEvent[] = [0, 1, 2, 3].map(makeCastEvent);
    const player = new BattlePlayer({
      frames: makeLinearFrames(4),
      events,
      autoPlay: true,
    });

    player.advance(1000);
    expect(player.isFinished()).toBe(true);
    expect(player.getProgressMs()).toBe(200);

    player.restart();
    expect(player.getProgressMs()).toBe(0);
    expect(player.isPlaying()).toBe(true);
    expect(player.isFinished()).toBe(false);

    player.seek(-20);
    expect(player.getProgressMs()).toBe(0);
    player.seek(75);
    expect(player.getProgressMs()).toBe(75);
    player.seek(Number.NaN);
    expect(player.getProgressMs()).toBe(75);
    player.seek(9999);
    expect(player.getProgressMs()).toBe(200);
    expect(player.isFinished()).toBe(true);
    expect(player.isPlaying()).toBe(false);
  });

  it('dispatches each event once in time order, skips past events on seek, and replays on restart', () => {
    const events: BattleEvent[] = [0, 1, 2, 3].map(makeCastEvent);

    const first = new BattlePlayer({
      frames: makeLinearFrames(4),
      events,
      autoPlay: true,
    });
    const firstIds: string[] = [];
    const firstTimes: number[] = [];
    first.onEvent((event) => {
      firstIds.push(event.type === 'CAST_ACTIVATE' ? event.skillId : '');
      firstTimes.push(event.timeMs);
    });

    for (let i = 0; i < 50 && !first.isFinished(); i++) {
      first.advance(16);
    }
    expect(first.isFinished()).toBe(true);
    expect(firstIds).toEqual(['skill-0', 'skill-1', 'skill-2', 'skill-3']);
    expect(firstTimes).toEqual([0, 50, 100, 150]);

    first.advance(1000);
    expect(firstIds.length).toBe(4);

    // seek 跳过已经过去的事件（<= 75ms 的 0/50 不再派发）。
    const second = new BattlePlayer({
      frames: makeLinearFrames(4),
      events,
      autoPlay: true,
    });
    const secondIds: string[] = [];
    second.onEvent((event) => {
      secondIds.push(event.type === 'CAST_ACTIVATE' ? event.skillId : '');
    });
    second.seek(75);
    second.advance(1000);
    expect(secondIds).toEqual(['skill-2', 'skill-3']);

    // restart 重置事件游标，全部事件重新派发一次。
    second.restart();
    second.advance(1000);
    expect(secondIds).toEqual([
      'skill-2',
      'skill-3',
      'skill-0',
      'skill-1',
      'skill-2',
      'skill-3',
    ]);
  });

  it('notifies state listeners only on control/finish transitions (never per frame)', () => {
    const player = new BattlePlayer({
      frames: makeLinearFrames(3),
      autoPlay: true,
    });
    let notifications = 0;
    let lastProgress = -1;
    const unsubscribe = player.subscribe((state) => {
      notifications += 1;
      lastProgress = state.progressMs;
    });

    player.advance(10);
    expect(notifications).toBe(0);

    player.advance(1000);
    expect(notifications).toBe(1);
    expect(lastProgress).toBe(150);

    player.advance(10);
    expect(notifications).toBe(1);

    player.restart();
    expect(notifications).toBe(2);
    expect(lastProgress).toBe(0);

    player.setSpeed(2);
    expect(notifications).toBe(3);
    player.setSpeed(2);
    expect(notifications).toBe(3);

    player.pause();
    expect(notifications).toBe(4);
    player.toggle();
    expect(notifications).toBe(5);
    player.toggle();
    expect(notifications).toBe(6);
    player.seek(30);
    expect(notifications).toBe(7);

    unsubscribe();
    player.play();
    expect(notifications).toBe(7);
  });

  it('replays identical samples and event streams for the same seed (seed=20260101)', () => {
    const result = runReplay(TEST_SEED, true);
    expect(result.frames.length).toBeGreaterThan(0);

    const playerA = new BattlePlayer({
      frames: result.frames,
      events: result.events,
      autoPlay: true,
    });
    const playerB = new BattlePlayer({
      frames: result.frames,
      events: result.events,
      autoPlay: true,
    });

    const emittedA: BattleEvent[] = [];
    const emittedB: BattleEvent[] = [];
    playerA.onEvent((event) => emittedA.push(event));
    playerB.onEvent((event) => emittedB.push(event));

    const frameMs = 1000 / 60;
    let steps = 0;
    while (!playerA.isFinished() && steps < 20000) {
      playerA.advance(frameMs);
      playerB.advance(frameMs);
      const sampleA = playerA.sample();
      const sampleB = playerB.sample();
      expect(sampleA).not.toBeNull();
      expect(sampleA).toEqual(sampleB);
      expect(sampleB?.units.length).toBeGreaterThan(0);
      steps += 1;
    }

    expect(playerA.isFinished()).toBe(true);
    expect(playerB.isFinished()).toBe(true);
    expect(playerA.getProgressMs()).toBe(result.elapsedMs);
    expect(playerA.getDurationMs()).toBe(result.elapsedMs);
    expect(emittedA).toEqual(emittedB);
    expect(emittedA).toEqual(result.events);
    expect(emittedA.length).toBe(result.events.length);
  });
});
