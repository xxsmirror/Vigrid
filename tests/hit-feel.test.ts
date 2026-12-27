import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { createUtilityAi } from '../src/core/ai';
import { runBattle } from '../src/core/engine';
import { createMulberry32 } from '../src/core/prng';
import { generateHeroBuild } from '../src/core/roster';
import {
  BattlePlayer,
  MAX_HITSTOP_MS,
  scaleHitstopMs,
  type BattlePlayerResetReason,
} from '../src/client/playback/BattlePlayer';
import {
  FloatingTextModel,
  computeTextAlpha,
  computeTextScale,
  floatingTextZonePx,
  laneOffsetPx,
} from '../src/client/stage/vfx/floatingText';
import { HitFlashTracker } from '../src/client/stage/vfx/hitFlash';
import {
  HitFeelDirector,
  classifyDamageTier,
  isBasicSkillId,
  isShieldBrokenResult,
  type HitFeelDirectorOptions,
} from '../src/client/stage/vfx/hitFeelDirector';
import {
  ParticleSystem,
  ringAlpha,
  ringRadius,
  type BurstSpawnOptions,
} from '../src/client/stage/vfx/particles';
import { DirectionalShake } from '../src/client/stage/vfx/screenShake';
import { VFX_CONFIG } from '../src/client/stage/vfx/vfxConfig';
import type { PersonalityProfile } from '../src/types/ai';
import type { CcResolution, DamageHooks, DamageResult } from '../src/types/combat';
import type {
  BattleEvent,
  DamageEvent,
  HealEvent,
  UnitDeathEvent,
  WallSlamEvent,
} from '../src/types/events';
import type { BattleFrameSnapshot, BattleReplayResult, UnitSnapshot } from '../src/types/snapshot';
import type { ArenaConfig } from '../src/types/spatial';

/* ------------------------------------------------------------------ */
/* 公共测试夹具                                                         */
/* ------------------------------------------------------------------ */

const TEST_SEED = 20260101;

const ZERO_HOOKS: DamageHooks = {
  lifestealAmount: 0,
  lifestealActual: 0,
  thornsAmount: 0,
  thornsShieldAbsorb: 0,
  thornsActualHpLoss: 0,
  thornsTraumaAdd: 0,
  rageGain: 0,
};

function makeDamageResult(overrides: Partial<DamageResult> = {}): DamageResult {
  const postMitDmg = overrides.postMitDmg ?? 40;
  return {
    dodged: false,
    invulnerable: false,
    dodgeRoll: null,
    varianceRoll: null,
    hitTypeRoll: null,
    hitType: 'normal',
    variance: 1,
    rawDamage: 50,
    hitTypeMult: 1,
    blockMult: 1,
    suddenDeathDmgMult: 1,
    preMitDmg: 50,
    mitigation: 0.2,
    postMitDmg,
    effectiveShieldAbsorb: 0,
    shieldLoss: 0,
    hpLoss: postMitDmg,
    actualHpLoss: postMitDmg,
    traumaAdd: 0,
    effectiveMaxHp: 200,
    killed: false,
    hooks: ZERO_HOOKS,
    ...overrides,
  };
}

function makeDamageEvent(overrides: Partial<DamageEvent> = {}): DamageEvent {
  return {
    tick: 0,
    timeMs: 0,
    type: 'DAMAGE',
    sourceId: 'warrior-a',
    sourceTeamId: 'team-a',
    skillId: 'warrior_cleave',
    sourceKind: 'skill',
    isSecondary: false,
    targetId: 'mage-b',
    result: makeDamageResult(),
    ...overrides,
  };
}

function makeCcResolution(): CcResolution {
  return {
    appliedDurationMs: 500,
    multiplier: 1,
    immune: false,
    triggeredImmunity: false,
    priorCountInWindow: 0,
    nextState: { applied: [], immunityUntilMs: 0 },
  };
}

function makeWallSlamEvent(overrides: Partial<WallSlamEvent> = {}): WallSlamEvent {
  return {
    tick: 0,
    timeMs: 0,
    type: 'WALL_SLAM',
    sourceId: 'warrior-a',
    sourceTeamId: 'team-a',
    skillId: 'warrior_charge',
    targetId: 'mage-b',
    impact: { kind: 'boundary', pillarIndex: null, x: 0, y: 250 },
    damage: makeDamageResult({ postMitDmg: 16, hpLoss: 16, actualHpLoss: 16 }),
    cc: makeCcResolution(),
    stunAppliedMs: 500,
    ...overrides,
  };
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

function makeFrame(tick: number, units: readonly UnitSnapshot[]): BattleFrameSnapshot {
  return { tick, timeMs: tick * 50, units, projectiles: [] };
}

function makeLinearFrames(count: number): BattleFrameSnapshot[] {
  const frames: BattleFrameSnapshot[] = [];
  for (let tick = 0; tick < count; tick++) {
    frames.push(makeFrame(tick, [makeUnit('a', { x: tick * 10 })]));
  }
  return frames;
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

/** 攻击者(100,250) -> 受击者(300,250)，用于断言方向性震屏沿 +x 推出。 */
const DIRECTOR_FRAMES: BattleFrameSnapshot[] = [
  makeFrame(0, [
    makeUnit('warrior-a', { x: 100, y: 250 }),
    makeUnit('mage-b', { x: 300, y: 250, teamId: 'team-b', shield: 0 }),
  ]),
  makeFrame(1, [
    makeUnit('warrior-a', { x: 100, y: 250 }),
    makeUnit('mage-b', { x: 300, y: 250, teamId: 'team-b', shield: 0 }),
  ]),
];

function makeDirector(options: {
  readonly frames?: readonly BattleFrameSnapshot[];
  readonly arena?: ArenaConfig;
  readonly onHitstopRequest?: (durationMs: number) => void;
} = {}): HitFeelDirector {
  const base: HitFeelDirectorOptions = {
    arena: options.arena ?? BALANCE.arena,
    frames: options.frames ?? DIRECTOR_FRAMES,
    seed: TEST_SEED,
  };
  if (options.onHitstopRequest) {
    return new HitFeelDirector({ ...base, onHitstopRequest: options.onHitstopRequest });
  }
  return new HitFeelDirector(base);
}

function mixSeed(base: number, salt: number): number {
  let h = (base >>> 0) ^ Math.imul(salt + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** 与 App 一致的 WARRIOR vs MAGE 单场回放口径（seed=20260101）。 */
function runReplay(seed: number): BattleReplayResult {
  const normalized = Math.trunc(seed) >>> 0;
  const buildA = generateHeroBuild(
    'WARRIOR',
    createMulberry32(mixSeed(normalized, 1)),
    { unitId: 'warrior-a', teamId: 'team-a', x: 140, y: 250, personality: true },
  );
  const buildB = generateHeroBuild(
    'MAGE',
    createMulberry32(mixSeed(normalized, 2)),
    { unitId: 'mage-b', teamId: 'team-b', x: 660, y: 250, personality: true },
  );
  const profiles: Record<string, PersonalityProfile> = {};
  if (buildA.personality) profiles[buildA.setup.id] = buildA.personality;
  if (buildB.personality) profiles[buildB.setup.id] = buildB.personality;

  return runBattle({
    seed: normalized,
    units: [buildA.setup, buildB.setup],
    decisionProvider: createUtilityAi(profiles),
    recordEvents: true,
    recordSnapshots: true,
  });
}

/* ------------------------------------------------------------------ */
/* 1. 顿帧基准与倍速缩放                                                */
/* ------------------------------------------------------------------ */

describe('hitstop scaling', () => {
  it('keeps base duration at 0.5x/1x, halves at 2x, disables at 4x and clamps to MAX_HITSTOP_MS', () => {
    expect(scaleHitstopMs(75, 0.5)).toBe(75);
    expect(scaleHitstopMs(75, 1)).toBe(75);
    expect(scaleHitstopMs(75, 2)).toBe(38);
    expect(scaleHitstopMs(75, 4)).toBe(0);

    expect(scaleHitstopMs(20, 2)).toBe(10);
    expect(scaleHitstopMs(500, 1)).toBe(MAX_HITSTOP_MS);
    expect(scaleHitstopMs(500, 0.5)).toBe(MAX_HITSTOP_MS);
    expect(scaleHitstopMs(300, 2)).toBe(MAX_HITSTOP_MS);

    expect(scaleHitstopMs(0, 1)).toBe(0);
    expect(scaleHitstopMs(-30, 1)).toBe(0);
    expect(scaleHitstopMs(Number.NaN, 1)).toBe(0);
  });

  it('applies speed-scaled hitstop inside BattlePlayer (2x halves, 4x disables)', () => {
    const frames = makeLinearFrames(4);

    const double = new BattlePlayer({ frames, speed: 2, autoPlay: true });
    double.requestHitstop(80);
    expect(double.getHitstopRemainingMs()).toBe(40);
    double.advance(40);
    expect(double.getProgressMs()).toBe(0);
    expect(double.isHitstopped()).toBe(false);
    double.advance(10);
    expect(double.getProgressMs()).toBeCloseTo(20, 10);

    const quad = new BattlePlayer({ frames, speed: 4, autoPlay: true });
    quad.requestHitstop(150);
    expect(quad.isHitstopped()).toBe(false);
    expect(quad.getHitstopRemainingMs()).toBe(0);
    quad.advance(20);
    expect(quad.getProgressMs()).toBeCloseTo(80, 10);
  });

  it('keeps the larger of overlapping requests (never stacks) and freezes while paused', () => {
    const player = new BattlePlayer({ frames: makeLinearFrames(4), autoPlay: true });
    player.requestHitstop(40);
    player.requestHitstop(20);
    expect(player.getHitstopRemainingMs()).toBe(40);
    player.requestHitstop(75);
    expect(player.getHitstopRemainingMs()).toBe(75);

    player.pause();
    player.advance(100);
    expect(player.getHitstopRemainingMs()).toBe(75);
    expect(player.getProgressMs()).toBe(0);

    player.play();
    player.advance(30);
    expect(player.getHitstopRemainingMs()).toBe(45);
    expect(player.getProgressMs()).toBe(0);
    expect(player.isHitstopped()).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 双时钟分离：顿帧冻结视觉时钟，特效按真实时间继续推进                  */
/* ------------------------------------------------------------------ */

describe('dual-clock hitstop', () => {
  it('freezes visual time during hitstop while director effects keep advancing on real dt', () => {
    const frames = [0, 1, 2, 3, 4, 5].map((tick) =>
      makeFrame(tick, [
        makeUnit('warrior-a', { x: 100 + tick * 5, y: 250 }),
        makeUnit('mage-b', { x: 300, y: 250, teamId: 'team-b' }),
      ]),
    );
    const damage = makeDamageEvent({
      result: makeDamageResult({ postMitDmg: 30, hpLoss: 30, actualHpLoss: 30 }),
    });
    const player = new BattlePlayer({ frames, events: [damage], autoPlay: true });
    let hitstopRequests = 0;
    const director = new HitFeelDirector({
      arena: BALANCE.arena,
      frames,
      seed: 7,
      onHitstopRequest: (durationMs) => {
        hitstopRequests += 1;
        player.requestHitstop(durationMs);
      },
    });
    const emitted: BattleEvent[] = [];
    player.onEvent((event) => {
      emitted.push(event);
      director.handleEvent(event);
    });

    // 首帧推进触发 0ms 伤害事件（normal = 20ms 轻顿）。
    player.advance(16);
    expect(hitstopRequests).toBe(1);
    expect(player.getProgressMs()).toBeCloseTo(16, 10);
    expect(player.getHitstopRemainingMs()).toBe(VFX_CONFIG.impacts.normal.hitstopMs);
    expect(emitted.length).toBe(1);

    const textBefore = director.getFloatingTexts()[0];
    expect(textBefore).toBeDefined();
    const ageBefore = textBefore?.ageMs ?? 0;
    const flashBefore = director.getFlashStrength('mage-b');
    const shakeBefore = director.getShakeOffset().x;

    // 顿帧期间：视觉时钟冻结，但特效按真实 16ms 继续播放。
    director.update(16);
    player.advance(16);
    expect(player.getProgressMs()).toBeCloseTo(16, 10);
    expect(player.getHitstopRemainingMs()).toBe(4);
    expect(emitted.length).toBe(1);
    expect(director.getFloatingTexts()[0]?.ageMs).toBe(ageBefore + 16);
    expect(director.getFlashStrength('mage-b')).toBeLessThan(flashBefore);
    expect(director.getShakeOffset().x).not.toBe(shakeBefore);

    // 顿帧余额耗尽后的剩余真实帧才推进视觉时钟（16 - 4 = 12ms）。
    director.update(16);
    player.advance(16);
    expect(player.getHitstopRemainingMs()).toBe(0);
    expect(player.getProgressMs()).toBeCloseTo(28, 10);
    expect(emitted.length).toBe(1);
  });

  it('does not alter battle outcome, event stream or final sample on the real replay (seed=20260101)', () => {
    const result = runReplay(TEST_SEED);
    const frameMs = 1000 / 60;

    const control = new BattlePlayer({
      frames: result.frames,
      events: result.events,
      autoPlay: true,
    });
    let controlSteps = 0;
    while (!control.isFinished() && controlSteps < 40000) {
      control.advance(frameMs);
      controlSteps += 1;
    }
    expect(control.isFinished()).toBe(true);

    const player = new BattlePlayer({
      frames: result.frames,
      events: result.events,
      autoPlay: true,
    });
    let hitstopRequests = 0;
    const director = new HitFeelDirector({
      arena: BALANCE.arena,
      frames: result.frames,
      seed: result.seed,
      onHitstopRequest: (durationMs) => {
        hitstopRequests += 1;
        player.requestHitstop(durationMs);
      },
    });
    const emitted: BattleEvent[] = [];
    player.onEvent((event) => {
      emitted.push(event);
      director.handleEvent(event);
    });

    let steps = 0;
    while (!player.isFinished() && steps < 60000) {
      director.update(frameMs);
      player.advance(frameMs);
      director.setFrame(player.sample());
      steps += 1;
    }

    expect(player.isFinished()).toBe(true);
    expect(hitstopRequests).toBeGreaterThan(0);
    expect(steps).toBeGreaterThan(controlSteps);
    expect(player.getProgressMs()).toBe(control.getProgressMs());
    expect(player.getProgressMs()).toBe(result.elapsedMs);
    expect(player.sample()).toEqual(control.sample());
    expect(emitted).toEqual(result.events);
    expect(emitted.length).toBe(result.events.length);
  });
});

/* ------------------------------------------------------------------ */
/* 3. seek / replay 静默重置（不派发历史事件、清空残留特效与顿帧）           */
/* ------------------------------------------------------------------ */

describe('silent reset on seek / replay', () => {
  it('seek clears hitstop and repositions the cursor without dispatching skipped events', () => {
    const events: BattleEvent[] = [0, 1, 2, 3].map(makeCastEvent);
    const player = new BattlePlayer({
      frames: makeLinearFrames(4),
      events,
      autoPlay: true,
    });
    const emitted: number[] = [];
    const resets: BattlePlayerResetReason[] = [];
    player.onEvent((event) => emitted.push(event.timeMs));
    player.onReset((reason) => resets.push(reason));

    player.advance(70);
    expect(emitted).toEqual([0, 50]);
    player.requestHitstop(75);
    expect(player.isHitstopped()).toBe(true);

    player.seek(75);
    expect(resets).toEqual(['seek']);
    expect(player.isHitstopped()).toBe(false);
    expect(player.getHitstopRemainingMs()).toBe(0);
    // seek 本身静默：不补发被跨过的历史事件，也不重发之前的事件。
    expect(emitted).toEqual([0, 50]);

    player.advance(1000);
    expect(emitted).toEqual([0, 50, 100, 150]);
  });

  it('replay / restart / play-after-finish reset silently and dispatch each event exactly once', () => {
    const events: BattleEvent[] = [0, 1, 2].map(makeCastEvent);
    const player = new BattlePlayer({
      frames: makeLinearFrames(3),
      events,
      autoPlay: true,
    });
    const emitted: number[] = [];
    const resets: BattlePlayerResetReason[] = [];
    player.onEvent((event) => emitted.push(event.timeMs));
    player.onReset((reason) => resets.push(reason));

    player.advance(40);
    expect(emitted).toEqual([0]);
    player.requestHitstop(60);

    player.replay();
    expect(resets).toEqual(['replay']);
    expect(player.getProgressMs()).toBe(0);
    expect(player.isPlaying()).toBe(true);
    expect(player.isHitstopped()).toBe(false);
    // 重播动作本身不派发任何事件。
    expect(emitted).toEqual([0]);

    player.advance(1000);
    expect(emitted).toEqual([0, 0, 50, 100]);
    expect(player.isFinished()).toBe(true);

    // 终局后再次 play：静默重置并从头重播，顿帧不残留。
    player.requestHitstop(30);
    player.play();
    expect(resets).toEqual(['replay', 'replay']);
    expect(player.getProgressMs()).toBe(0);
    expect(player.isHitstopped()).toBe(false);
    expect(emitted).toEqual([0, 0, 50, 100]);

    player.advance(1000);
    expect(emitted).toEqual([0, 0, 50, 100, 0, 50, 100]);
  });

  it('wiring onReset clears residual director effects and does not replay crossed events after seek', () => {
    const frames = [0, 1, 2, 3, 4, 5].map((tick) =>
      makeFrame(tick, [
        makeUnit('warrior-a', { x: 100, y: 250 }),
        makeUnit('mage-b', { x: 300, y: 250, teamId: 'team-b' }),
      ]),
    );
    const damageResult = makeDamageResult({ postMitDmg: 30, hpLoss: 30, actualHpLoss: 30 });
    const events: BattleEvent[] = [
      makeDamageEvent({ tick: 0, timeMs: 0, result: damageResult }),
      makeDamageEvent({ tick: 2, timeMs: 100, result: damageResult }),
    ];
    const player = new BattlePlayer({ frames, events, autoPlay: true });
    const director = new HitFeelDirector({
      arena: BALANCE.arena,
      frames,
      seed: 9,
      onHitstopRequest: (durationMs) => player.requestHitstop(durationMs),
    });
    player.onEvent((event) => director.handleEvent(event));
    player.onReset(() => director.reset());

    player.advance(16);
    expect(director.getFloatingTexts().length).toBeGreaterThan(0);
    expect(director.getParticles().length).toBeGreaterThan(0);
    expect(director.getShakeOffset().x).toBeGreaterThan(0);
    expect(director.getFlashStrength('mage-b')).toBeGreaterThan(0);
    expect(player.isHitstopped()).toBe(true);

    player.seek(50);
    expect(director.getFloatingTexts().length).toBe(0);
    expect(director.getParticles().length).toBe(0);
    expect(director.getRings().length).toBe(0);
    expect(director.getShakeOffset()).toEqual({ x: 0, y: 0 });
    expect(director.getFlashStrength('mage-b')).toBe(0);
    expect(player.isHitstopped()).toBe(false);

    player.advance(1000);
    const damageTexts = director
      .getFloatingTexts()
      .filter((item) => item.text === '-30');
    expect(damageTexts.length).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* 4. 方向性震屏                                                        */
/* ------------------------------------------------------------------ */

describe('DirectionalShake', () => {
  it('pushes along the impulse vector, rebounds opposite and decays to zero', () => {
    const shake = new DirectionalShake();
    expect(shake.sample()).toEqual({ x: 0, y: 0 });
    expect(shake.isActive()).toBe(false);

    shake.addImpulse(1, 0, 8, 160);
    expect(shake.isActive()).toBe(true);
    const initial = shake.sample();
    expect(initial.x).toBeCloseTo(8, 10);
    expect(initial.y).toBeCloseTo(0, 10);

    // 中点：cos 波为负 → 反向回弹且幅度衰减。
    shake.update(80);
    const mid = shake.sample();
    expect(mid.x).toBeLessThan(0);
    expect(Math.abs(mid.x)).toBeLessThan(8);
    expect(mid.y).toBeCloseTo(0, 10);

    shake.update(80);
    expect(shake.isActive()).toBe(false);
    expect(shake.sample()).toEqual({ x: 0, y: 0 });
  });

  it('follows the given direction, ignores invalid impulses, clamps amplitude and resets', () => {
    const shake = new DirectionalShake();
    shake.addImpulse(0, 1, 6, 100);
    expect(shake.sample().x).toBeCloseTo(0, 10);
    expect(shake.sample().y).toBeCloseTo(6, 10);

    shake.addImpulse(0, 0, 10, 100);
    shake.addImpulse(1, 0, 0, 100);
    shake.addImpulse(1, 0, 10, 0);
    shake.addImpulse(Number.NaN, 0, 10, 100);
    expect(shake.sample().x).toBeCloseTo(0, 10);
    expect(shake.sample().y).toBeCloseTo(6, 10);

    shake.reset();
    expect(shake.isActive()).toBe(false);
    shake.addImpulse(1, 0, 100, 200);
    expect(shake.sample().x).toBeCloseTo(VFX_CONFIG.shake.maxAmplitudePx, 10);
  });
});

/* ------------------------------------------------------------------ */
/* 5. 受击闪白                                                          */
/* ------------------------------------------------------------------ */

describe('HitFlashTracker', () => {
  it('decays linearly with real dt, expires, and keeps the stronger re-trigger', () => {
    const flash = new HitFlashTracker();
    flash.trigger('a', 100, 0.8);
    expect(flash.getStrength('a')).toBeCloseTo(0.8, 10);
    flash.update(50);
    expect(flash.getStrength('a')).toBeCloseTo(0.4, 10);
    flash.update(60);
    expect(flash.getStrength('a')).toBe(0);
    expect(flash.isActive()).toBe(false);

    flash.trigger('a', 100, 0.5);
    flash.trigger('a', 60, 0.9);
    expect(flash.getStrength('a')).toBeCloseTo(0.9, 10);
    flash.update(50);
    expect(flash.getStrength('a')).toBeCloseTo(0.45, 10);

    // 衰减中的再次触发会刷新剩余时长与峰值强度。
    flash.update(40);
    expect(flash.getStrength('a')).toBeCloseTo(0.09, 10);
    flash.trigger('a', 60, 0.9);
    expect(flash.getStrength('a')).toBeCloseTo(0.9, 10);
    flash.update(30);
    expect(flash.getStrength('a')).toBeCloseTo(0.45, 10);

    flash.trigger('b', 100000, 1);
    flash.update(VFX_CONFIG.flash.maxDurationMs);
    expect(flash.getStrength('b')).toBe(0);

    flash.trigger('', 100, 1);
    flash.trigger('c', Number.NaN, 1);
    flash.trigger('c', 100, 0);
    expect(flash.getStrength('c')).toBe(0);

    flash.trigger('d', 100, 1);
    flash.remove('d');
    expect(flash.getStrength('d')).toBe(0);
    flash.trigger('e', 100, 1);
    flash.clear();
    expect(flash.isActive()).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* 6. 粒子与冲击波环                                                    */
/* ------------------------------------------------------------------ */

const BASE_BURST: BurstSpawnOptions = {
  kind: 'spark',
  x: 10,
  y: 10,
  count: 5,
  speedMinPxPerSec: 50,
  speedMaxPxPerSec: 100,
  lifeMinMs: 200,
  lifeMaxMs: 400,
  sizeMinPx: 1,
  sizeMaxPx: 2,
  colors: [0xffffff],
  dragPerSec: 3,
};

describe('ParticleSystem', () => {
  it('spawns deterministic bursts and confines fan particles to the requested cone', () => {
    const a = new ParticleSystem(createMulberry32(7));
    const b = new ParticleSystem(createMulberry32(7));
    a.spawnBurst({ ...BASE_BURST, count: 12 });
    b.spawnBurst({ ...BASE_BURST, count: 12 });
    expect(a.getParticles()).toEqual(b.getParticles());
    expect(a.getParticles().length).toBe(12);

    const fan = new ParticleSystem(createMulberry32(3));
    fan.spawnBurst({
      ...BASE_BURST,
      kind: 'debris',
      count: 24,
      baseAngleRad: 0,
      spreadRad: Math.PI,
    });
    const minCos = Math.cos(Math.PI / 2) - 1e-9;
    for (const particle of fan.getParticles()) {
      const speed = Math.hypot(particle.vx, particle.vy);
      expect(speed).toBeGreaterThan(0);
      expect(particle.vx / speed).toBeGreaterThanOrEqual(minCos);
    }
  });

  it('applies exponential drag and cleans up particles after lifetime', () => {
    const system = new ParticleSystem(createMulberry32(11));
    system.spawnBurst({
      ...BASE_BURST,
      kind: 'debris',
      x: 50,
      y: 50,
      count: 1,
      speedMinPxPerSec: 200,
      speedMaxPxPerSec: 200,
      lifeMinMs: 100,
      lifeMaxMs: 100,
      sizeMinPx: 3,
      sizeMaxPx: 3,
      dragPerSec: 5,
    });
    const particle = system.getParticles()[0];
    expect(particle).toBeDefined();
    if (!particle) return;

    const initialSpeed = Math.hypot(particle.vx, particle.vy);
    expect(initialSpeed).toBeCloseTo(200, 6);
    const startX = particle.x;
    const startY = particle.y;

    system.update(16);
    const speedAfter = Math.hypot(particle.vx, particle.vy);
    expect(speedAfter).toBeLessThan(initialSpeed);
    expect(speedAfter).toBeCloseTo(initialSpeed * Math.exp(-5 * 0.016), 6);
    expect(Math.hypot(particle.x - startX, particle.y - startY)).toBeGreaterThan(0);
    expect(system.isActive()).toBe(true);

    system.update(90);
    expect(system.isActive()).toBe(false);
    expect(system.getParticles().length).toBe(0);
  });

  it('expands and fades rings, enforces caps, ignores invalid spawns and clears', () => {
    const system = new ParticleSystem(createMulberry32(5));
    system.spawnRing({
      x: 10,
      y: 20,
      startRadiusPx: 8,
      endRadiusPx: 62,
      lifetimeMs: 320,
      color: 0xffffff,
      lineWidthPx: 3,
    });
    const ring = system.getRings()[0];
    expect(ring).toBeDefined();
    if (!ring) return;

    expect(ringRadius(ring)).toBeCloseTo(8, 10);
    expect(ringAlpha(ring)).toBe(1);
    system.update(160);
    expect(ringRadius(ring)).toBeGreaterThan(8);
    expect(ringRadius(ring)).toBeLessThan(62);
    expect(ringAlpha(ring)).toBeCloseTo(0.5, 10);
    system.update(200);
    expect(system.getRings().length).toBe(0);

    system.spawnBurst({ ...BASE_BURST, count: VFX_CONFIG.particles.maxCount + 30 });
    expect(system.getParticles().length).toBe(VFX_CONFIG.particles.maxCount);

    const ringCount = VFX_CONFIG.particles.maxRings + 4;
    for (let i = 0; i < ringCount; i++) {
      system.spawnRing({
        x: i,
        y: 0,
        startRadiusPx: 8,
        endRadiusPx: 40,
        lifetimeMs: 250,
        color: 0xffffff,
        lineWidthPx: 2,
      });
    }
    expect(system.getRings().length).toBe(VFX_CONFIG.particles.maxRings);

    system.spawnBurst({ ...BASE_BURST, x: Number.NaN });
    system.spawnBurst({ ...BASE_BURST, count: 0 });
    system.spawnRing({
      x: 0,
      y: 0,
      startRadiusPx: 8,
      endRadiusPx: 0,
      lifetimeMs: 250,
      color: 0xffffff,
      lineWidthPx: 2,
    });
    system.clear();
    expect(system.isActive()).toBe(false);
    expect(system.getParticles().length).toBe(0);
    expect(system.getRings().length).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* 7. 分层飘字                                                          */
/* ------------------------------------------------------------------ */

describe('FloatingTextModel', () => {
  it('staggers consecutive texts on the same anchor and resets lanes after the window', () => {
    const model = new FloatingTextModel();
    const config = VFX_CONFIG.floatingText;
    const base = {
      anchorId: 'mage-b',
      x: 300,
      y: 250,
      text: '-10',
      kind: 'normal' as const,
    };

    const first = model.spawn(base);
    expect(first.x).toBe(300);
    expect(first.y).toBe(250);

    const second = model.spawn(base);
    expect(second.x).toBe(300 + config.laneOffsetX);
    expect(second.y).toBe(250 - config.laneOffsetY);

    const third = model.spawn(base);
    expect(third.x).toBe(300 - config.laneOffsetX);
    expect(third.y).toBe(250 - config.laneOffsetY);

    const fourth = model.spawn(base);
    expect(fourth.x).toBe(300 + config.laneOffsetX * 2);
    expect(fourth.y).toBe(250 - config.laneOffsetY * 2);

    model.update(config.laneStepMs + 1);
    const afterWindow = model.spawn(base);
    expect(afterWindow.x).toBe(300);
    expect(afterWindow.y).toBe(250);
  });

  it('caps active texts, evicts oldest, and plays crit pop/rise/fade lifecycle', () => {
    const model = new FloatingTextModel();
    const maxActive = VFX_CONFIG.floatingText.maxActive;
    for (let i = 0; i < maxActive + 6; i++) {
      model.spawn({
        anchorId: `u-${i}`,
        x: 10,
        y: 100,
        text: `-${i}`,
        kind: 'normal',
      });
    }
    expect(model.getActiveCount()).toBe(maxActive);
    expect(model.getItems()[0]?.text).toBe('-6');

    model.clear();
    expect(model.getActiveCount()).toBe(0);

    const critStyle = VFX_CONFIG.floatingText.styles.crit;
    const crit = model.spawn({
      anchorId: 'a',
      x: 100,
      y: 100,
      text: '-99',
      kind: 'crit',
    });
    expect(crit.scale).toBeCloseTo(critStyle.popStartScale, 10);
    expect(crit.alpha).toBe(1);
    const yBefore = crit.y;

    model.update(86);
    const peak = model.getItems()[0];
    expect(peak).toBeDefined();
    expect(peak?.scale).toBeGreaterThan(1.3);
    expect(peak?.y).toBeLessThan(yBefore);

    model.update(104);
    const settled = model.getItems()[0];
    expect(settled).toBeDefined();
    expect(settled?.scale).toBeCloseTo(1, 5);

    const remaining = critStyle.lifetimeMs - (settled?.ageMs ?? 0);
    model.update(remaining + 1);
    expect(model.getActiveCount()).toBe(0);
    expect(model.getItems()).toEqual([]);
  });

  it('exposes pure pop / alpha / lane helpers', () => {
    expect(computeTextScale('crit', 0)).toBeCloseTo(0.35, 10);
    expect(computeTextAlpha('normal', 0)).toBe(1);
    expect(
      computeTextAlpha('normal', VFX_CONFIG.floatingText.styles.normal.lifetimeMs),
    ).toBe(0);
    expect(laneOffsetPx(0)).toEqual({ x: 0, y: 0 });
    expect(laneOffsetPx(1)).toEqual({ x: 14, y: -16 });
    expect(laneOffsetPx(2)).toEqual({ x: -14, y: -16 });
    expect(laneOffsetPx(3)).toEqual({ x: 28, y: -32 });
    expect(laneOffsetPx(4)).toEqual({ x: 0, y: 0 });
  });

  it('assigns fixed category zones so same-frame damage, trauma, shield and heal never overlap', () => {
    const zones = VFX_CONFIG.floatingText.zones;
    expect(floatingTextZonePx('normal')).toEqual({ x: 0, y: 0 });
    expect(floatingTextZonePx('trauma').x).toBeGreaterThan(20);
    expect(floatingTextZonePx('shield').x).toBeLessThan(-20);
    expect(floatingTextZonePx('heal').y).toBeLessThan(-20);

    const model = new FloatingTextModel();
    const anchor = {
      anchorId: 'mage-b',
      x: 300,
      y: 250,
    };
    const damage = model.spawn({ ...anchor, text: '-48', kind: 'normal' });
    const trauma = model.spawn({ ...anchor, text: '创伤+6', kind: 'trauma' });
    const shield = model.spawn({ ...anchor, text: '盾-22', kind: 'shield' });
    const heal = model.spawn({ ...anchor, text: '+30', kind: 'heal' });

    expect(damage.x).toBe(300 + zones.normal.x);
    expect(damage.y).toBe(250 + zones.normal.y);
    expect(trauma.x).toBe(300 + zones.trauma.x);
    expect(trauma.y).toBe(250 + zones.trauma.y);
    expect(shield.x).toBe(300 + zones.shield.x);
    expect(shield.y).toBe(250 + zones.shield.y);
    expect(heal.x).toBe(300 + zones.heal.x);
    expect(heal.y).toBe(250 + zones.heal.y);

    // 同帧四项彼此保持足够间距（不同类别互不挤占错位 lane）。
    const items = [damage, trauma, shield, heal];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        expect(Math.hypot(items[i]!.x - items[j]!.x, items[i]!.y - items[j]!.y))
          .toBeGreaterThanOrEqual(25);
      }
    }

    // 同类别短窗口内继续递增错位，且不影响其它类别的分区起点。
    const secondDamage = model.spawn({ ...anchor, text: '-12', kind: 'normal' });
    expect(secondDamage.x).toBe(300 + zones.normal.x + VFX_CONFIG.floatingText.laneOffsetX);
    expect(secondDamage.y).toBe(250 + zones.normal.y - VFX_CONFIG.floatingText.laneOffsetY);
    const secondTrauma = model.spawn({ ...anchor, text: '创伤+2', kind: 'trauma' });
    expect(secondTrauma.x).toBe(300 + zones.trauma.x + VFX_CONFIG.floatingText.laneOffsetX);
  });
});

/* ------------------------------------------------------------------ */
/* 8. 事件分类与打击感导演                                               */
/* ------------------------------------------------------------------ */

describe('hit feel classification', () => {
  it('recognizes basic skills and shield-break results', () => {
    expect(isBasicSkillId('warrior_cleave')).toBe(true);
    expect(isBasicSkillId('summon_basic_strike')).toBe(true);
    expect(isBasicSkillId('warrior_charge')).toBe(false);
    expect(isBasicSkillId(null)).toBe(false);

    const absorbedOnly = makeDamageResult({
      effectiveShieldAbsorb: 10,
      shieldLoss: 10,
      postMitDmg: 8,
      hpLoss: 0,
      actualHpLoss: 0,
    });
    expect(isShieldBrokenResult(absorbedOnly, 20)).toBe(false);
    expect(isShieldBrokenResult(absorbedOnly, null)).toBe(false);

    const broken = makeDamageResult({
      effectiveShieldAbsorb: 10,
      shieldLoss: 12,
      postMitDmg: 30,
      hpLoss: 20,
      actualHpLoss: 20,
    });
    expect(isShieldBrokenResult(broken, 0)).toBe(true);
    expect(isShieldBrokenResult(broken, null)).toBe(true);
    expect(isShieldBrokenResult(broken, 10)).toBe(false);
  });

  it('classifies damage tiers with the expected priority', () => {
    const crit = makeDamageEvent({
      result: makeDamageResult({ hitType: 'crit', postMitDmg: 80, hpLoss: 80, actualHpLoss: 80 }),
    });
    expect(classifyDamageTier(crit, null)).toBe('crit');

    const brokenCrit = makeDamageEvent({
      result: makeDamageResult({
        hitType: 'crit',
        effectiveShieldAbsorb: 10,
        shieldLoss: 12,
        postMitDmg: 80,
        hpLoss: 70,
        actualHpLoss: 70,
      }),
    });
    expect(classifyDamageTier(brokenCrit, 0)).toBe('crit');

    const shieldBreak = makeDamageEvent({
      result: makeDamageResult({
        effectiveShieldAbsorb: 10,
        shieldLoss: 12,
        postMitDmg: 30,
        hpLoss: 20,
        actualHpLoss: 20,
      }),
    });
    expect(classifyDamageTier(shieldBreak, 0)).toBe('shieldBreak');

    const graze = makeDamageEvent({ result: makeDamageResult({ hitType: 'graze' }) });
    expect(classifyDamageTier(graze, null)).toBe('graze');

    expect(
      classifyDamageTier(
        makeDamageEvent({ skillId: 'warrior_cleave', sourceKind: 'skill' }),
        null,
      ),
    ).toBe('normal');
    expect(
      classifyDamageTier(
        makeDamageEvent({ skillId: 'warrior_charge', sourceKind: 'skill' }),
        null,
      ),
    ).toBe('heavy');
    expect(
      classifyDamageTier(
        makeDamageEvent({ skillId: 'mage_arcane_bolt', sourceKind: 'projectile' }),
        null,
      ),
    ).toBe('normal');
    expect(
      classifyDamageTier(
        makeDamageEvent({ skillId: 'warrior_charge', sourceKind: 'projectile' }),
        null,
      ),
    ).toBe('heavy');

    expect(
      classifyDamageTier(makeDamageEvent({ skillId: null, sourceKind: 'dot' }), null),
    ).toBe('graze');
    expect(
      classifyDamageTier(makeDamageEvent({ skillId: null, sourceKind: 'splash' }), null),
    ).toBe('graze');
    expect(classifyDamageTier(makeDamageEvent({ isSecondary: true }), null)).toBe(
      'graze',
    );

    expect(
      classifyDamageTier(
        makeDamageEvent({ result: makeDamageResult({ dodged: true }) }),
        null,
      ),
    ).toBeNull();
    expect(
      classifyDamageTier(
        makeDamageEvent({ result: makeDamageResult({ invulnerable: true }) }),
        null,
      ),
    ).toBeNull();
  });
});

describe('HitFeelDirector', () => {
  it('emits crit feedback: 75ms hitstop, strong flash, +x shake, sparks and crit/trauma texts', () => {
    const requests: number[] = [];
    const director = makeDirector({ onHitstopRequest: (ms) => requests.push(ms) });
    director.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({
          hitType: 'crit',
          postMitDmg: 88,
          hpLoss: 88,
          actualHpLoss: 88,
          traumaAdd: 4,
        }),
      }),
    );

    expect(requests).toEqual([VFX_CONFIG.impacts.crit.hitstopMs]);
    expect(requests[0]).toBe(75);
    expect(director.getFlashStrength('mage-b')).toBeCloseTo(
      VFX_CONFIG.impacts.crit.flashStrength,
      10,
    );

    const shake = director.getShakeOffset();
    expect(shake.x).toBeCloseTo(VFX_CONFIG.impacts.crit.shakeAmplitudePx, 10);
    expect(shake.y).toBeCloseTo(0, 10);

    const sparks = director.getParticles().filter((p) => p.kind === 'spark');
    expect(sparks.length).toBe(VFX_CONFIG.impacts.crit.sparkCount);
    expect(director.getRings().length).toBe(0);

    const texts = director.getFloatingTexts();
    expect(texts.find((t) => t.text === '-88')?.kind).toBe('crit');
    expect(texts.find((t) => t.text === '创伤+4')?.kind).toBe('trauma');
    expect(texts.length).toBe(2);
  });

  it('differentiates normal / heavy / graze / dodge / invulnerable feedback', () => {
    const normalReq: number[] = [];
    const normal = makeDirector({ onHitstopRequest: (ms) => normalReq.push(ms) });
    normal.handleEvent(
      makeDamageEvent({
        skillId: 'warrior_cleave',
        sourceKind: 'skill',
        result: makeDamageResult({ postMitDmg: 25, hpLoss: 25, actualHpLoss: 25 }),
      }),
    );
    expect(normalReq).toEqual([VFX_CONFIG.impacts.normal.hitstopMs]);
    expect(normal.getShakeOffset().x).toBeCloseTo(
      VFX_CONFIG.impacts.normal.shakeAmplitudePx,
      10,
    );
    expect(normal.getParticles().length).toBe(VFX_CONFIG.impacts.normal.sparkCount);
    expect(normal.getFloatingTexts().find((t) => t.text === '-25')?.kind).toBe('normal');

    const heavyReq: number[] = [];
    const heavy = makeDirector({ onHitstopRequest: (ms) => heavyReq.push(ms) });
    heavy.handleEvent(
      makeDamageEvent({
        skillId: 'warrior_charge',
        sourceKind: 'skill',
        result: makeDamageResult({ postMitDmg: 44, hpLoss: 44, actualHpLoss: 44 }),
      }),
    );
    expect(heavyReq).toEqual([VFX_CONFIG.impacts.heavy.hitstopMs]);
    expect(heavy.getShakeOffset().x).toBeCloseTo(
      VFX_CONFIG.impacts.heavy.shakeAmplitudePx,
      10,
    );
    expect(heavy.getParticles().length).toBe(VFX_CONFIG.impacts.heavy.sparkCount);

    const grazeReq: number[] = [];
    const graze = makeDirector({ onHitstopRequest: (ms) => grazeReq.push(ms) });
    graze.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({ hitType: 'graze', postMitDmg: 9, hpLoss: 9, actualHpLoss: 9 }),
      }),
    );
    expect(grazeReq).toEqual([]);
    expect(graze.getShakeOffset().x).toBeCloseTo(
      VFX_CONFIG.impacts.graze.shakeAmplitudePx,
      10,
    );
    expect(graze.getFloatingTexts().find((t) => t.text === '-9')?.kind).toBe('graze');

    const dodge = makeDirector({ onHitstopRequest: (ms) => grazeReq.push(ms) });
    dodge.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({ dodged: true, postMitDmg: 0, hpLoss: 0, actualHpLoss: 0 }),
      }),
    );
    expect(dodge.getFloatingTexts().map((t) => t.text)).toEqual(['闪避']);
    expect(dodge.getFloatingTexts()[0]?.kind).toBe('graze');
    expect(dodge.getShakeOffset()).toEqual({ x: 0, y: 0 });
    expect(dodge.getFlashStrength('mage-b')).toBe(0);

    dodge.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({
          invulnerable: true,
          postMitDmg: 0,
          hpLoss: 0,
          actualHpLoss: 0,
        }),
      }),
    );
    expect(dodge.getFloatingTexts().map((t) => t.text)).toContain('免疫');
    expect(grazeReq).toEqual([]);
  });

  it('handles shield break with 55ms hitstop, cyan ring and shards, and keeps extras on crit breaks', () => {
    const frames: BattleFrameSnapshot[] = [
      makeFrame(0, [
        makeUnit('warrior-a', { x: 100, y: 250 }),
        makeUnit('mage-b', { x: 300, y: 250, teamId: 'team-b', shield: 10 }),
      ]),
      makeFrame(1, [
        makeUnit('warrior-a', { x: 100, y: 250 }),
        makeUnit('mage-b', { x: 300, y: 250, teamId: 'team-b', shield: 0 }),
      ]),
    ];
    const requests: number[] = [];
    const director = makeDirector({
      frames,
      onHitstopRequest: (ms) => requests.push(ms),
    });
    director.handleEvent(
      makeDamageEvent({
        tick: 1,
        timeMs: 50,
        result: makeDamageResult({
          postMitDmg: 32,
          effectiveShieldAbsorb: 10,
          shieldLoss: 12,
          hpLoss: 22,
          actualHpLoss: 22,
        }),
      }),
    );

    expect(requests).toEqual([55]);
    expect(director.getRings().length).toBe(1);
    expect(director.getRings()[0]?.color).toBe(
      VFX_CONFIG.particles.ringShieldColor,
    );
    expect(
      director.getParticles().filter((p) => p.kind === 'shard').length,
    ).toBe(VFX_CONFIG.impacts.shieldBreak.shardCount);
    const texts = director.getFloatingTexts();
    expect(texts.find((t) => t.text === '盾-12')?.kind).toBe('shield');
    expect(texts.find((t) => t.text === '-22')?.kind).toBe('normal');

    const critBreaker = makeDirector({ frames });
    critBreaker.handleEvent(
      makeDamageEvent({
        tick: 1,
        timeMs: 50,
        result: makeDamageResult({
          hitType: 'crit',
          postMitDmg: 60,
          effectiveShieldAbsorb: 10,
          shieldLoss: 12,
          hpLoss: 50,
          actualHpLoss: 50,
        }),
      }),
    );
    expect(critBreaker.getRings().length).toBe(1);
    expect(
      critBreaker.getParticles().filter((p) => p.kind === 'shard').length,
    ).toBe(VFX_CONFIG.impacts.shieldBreak.shardCount);
  });

  it('drives wall slam feedback along the boundary normal with ring and damped debris', () => {
    const requests: number[] = [];
    const director = makeDirector({ onHitstopRequest: (ms) => requests.push(ms) });
    director.handleEvent(
      makeWallSlamEvent({
        damage: makeDamageResult({
          postMitDmg: 16,
          hpLoss: 16,
          actualHpLoss: 16,
          traumaAdd: 2,
        }),
      }),
    );

    expect(requests).toEqual([VFX_CONFIG.impacts.wallSlam.hitstopMs]);
    expect(requests[0]).toBe(70);
    // 左边界撞击：法线指向竞技场内部 (+x)。
    const shake = director.getShakeOffset();
    expect(shake.x).toBeCloseTo(VFX_CONFIG.impacts.wallSlam.shakeAmplitudePx, 10);
    expect(shake.y).toBeCloseTo(0, 10);

    expect(director.getRings().length).toBe(1);
    expect(director.getRings()[0]?.color).toBe(VFX_CONFIG.particles.ringWallColor);

    const debris = director.getParticles().filter((p) => p.kind === 'debris');
    expect(debris.length).toBe(VFX_CONFIG.impacts.wallSlam.debrisCount);
    expect(debris.length).toBeGreaterThanOrEqual(6);
    expect(debris.length).toBeLessThanOrEqual(10);
    // 碎石朝竞技场内部半平面迸溅，且带阻尼。
    const minCos = Math.cos((Math.PI * 1.05) / 2) - 1e-9;
    for (const piece of debris) {
      const speed = Math.hypot(piece.vx, piece.vy);
      expect(piece.vx / speed).toBeGreaterThanOrEqual(minCos);
      expect(piece.dragPerSec).toBeGreaterThan(0);
    }

    const texts = director.getFloatingTexts();
    const damageText = texts.find((t) => t.text === '-16');
    expect(damageText?.kind).toBe('normal');
    expect(damageText?.x).toBe(0);
    expect(damageText?.y).toBe(250 - 26);
    expect(texts.find((t) => t.text === '创伤+2')?.kind).toBe('trauma');
  });

  it('uses the pillar radial normal for pillar impacts', () => {
    const arena: ArenaConfig = {
      ...BALANCE.arena,
      pillars: [{ x: 400, y: 250, radius: 40 }],
      pillarsEnabled: true,
    };
    const director = makeDirector({ arena });
    director.handleEvent(
      makeWallSlamEvent({
        impact: { kind: 'pillar', pillarIndex: 0, x: 360, y: 250 },
      }),
    );
    // 撞击点在柱心左侧：柱心 -> 撞击点 = (-1, 0)。
    expect(director.getShakeOffset().x).toBeCloseTo(
      -VFX_CONFIG.impacts.wallSlam.shakeAmplitudePx,
      10,
    );
  });

  it('emits death, summon death and heal feedback with the right tiers', () => {
    const requests: number[] = [];
    const director = makeDirector({ onHitstopRequest: (ms) => requests.push(ms) });
    const death: UnitDeathEvent = {
      tick: 0,
      timeMs: 0,
      type: 'UNIT_DEATH',
      unitId: 'mage-b',
      teamId: 'team-b',
      isSummon: false,
      ownerId: null,
      killerId: 'warrior-a',
      skillId: null,
    };
    director.handleEvent(death);
    expect(requests).toEqual([90]);
    expect(director.getShakeOffset().x).toBeCloseTo(
      VFX_CONFIG.impacts.death.shakeAmplitudePx,
      10,
    );
    expect(director.getRings().length).toBe(1);
    expect(director.getRings()[0]?.color).toBe(VFX_CONFIG.particles.ringDeathColor);

    const summonDeath: UnitDeathEvent = {
      ...death,
      unitId: 'warrior-a',
      isSummon: true,
    };
    director.handleEvent(summonDeath);
    expect(requests).toEqual([90, VFX_CONFIG.impacts.summonDeath.hitstopMs]);
    expect(director.getRings().length).toBe(2);

    const heal: HealEvent = {
      tick: 0,
      timeMs: 0,
      type: 'HEAL',
      sourceId: 'priest-a',
      targetId: 'warrior-a',
      sourceKind: 'skill',
      result: {
        requestedHeal: 20,
        actualHeal: 14,
        blockedByCap: 6,
        effectiveMaxHp: 120,
        hpAfter: 94,
      },
    };
    director.handleEvent(heal);
    expect(director.getFloatingTexts().find((t) => t.text === '+14')?.kind).toBe(
      'heal',
    );

    const healTextsBefore = director
      .getFloatingTexts()
      .filter((t) => t.text.startsWith('+')).length;
    director.handleEvent({
      tick: 0,
      timeMs: 0,
      type: 'HEAL',
      sourceId: null,
      targetId: 'warrior-a',
      sourceKind: 'heartbeat',
      result: {
        requestedHeal: 5,
        actualHeal: 5,
        blockedByCap: 0,
        effectiveMaxHp: 120,
        hpAfter: 99,
      },
    });
    expect(
      director.getFloatingTexts().filter((t) => t.text.startsWith('+')).length,
    ).toBe(healTextsBefore);
  });

  it('advances all effects on real dt, lets them expire, and clears everything on reset', () => {
    const director = makeDirector();
    const result = makeDamageResult({
      hitType: 'crit',
      postMitDmg: 60,
      hpLoss: 60,
      actualHpLoss: 60,
    });
    director.handleEvent(makeDamageEvent({ result }));

    expect(director.getFloatingTexts().length).toBe(1);
    expect(director.getParticles().length).toBeGreaterThan(0);
    expect(director.getFlashStrength('mage-b')).toBeGreaterThan(0);
    const initialShake = director.getShakeOffset().x;
    expect(initialShake).not.toBe(0);

    director.update(40);
    expect(director.getShakeOffset().x).not.toBe(initialShake);
    expect(director.getFlashStrength('mage-b')).toBeLessThan(
      VFX_CONFIG.impacts.crit.flashStrength,
    );
    expect(director.getFloatingTexts()[0]?.ageMs).toBe(40);

    for (let i = 0; i < 20; i++) director.update(100);
    expect(director.getFloatingTexts().length).toBe(0);
    expect(director.getParticles().length).toBe(0);
    expect(director.getRings().length).toBe(0);
    expect(director.getFlashStrength('mage-b')).toBe(0);
    expect(director.getShakeOffset()).toEqual({ x: 0, y: 0 });

    director.handleEvent(makeDamageEvent({ result }));
    expect(director.getFloatingTexts().length).toBeGreaterThan(0);
    director.reset();
    expect(director.getFloatingTexts().length).toBe(0);
    expect(director.getParticles().length).toBe(0);
    expect(director.getRings().length).toBe(0);
    expect(director.getFlashStrength('mage-b')).toBe(0);
    expect(director.getShakeOffset()).toEqual({ x: 0, y: 0 });
    director.update(16);
    expect(director.getParticles().length).toBe(0);
  });
});
