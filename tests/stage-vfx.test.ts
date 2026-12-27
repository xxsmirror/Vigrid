import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { createMulberry32 } from '../src/core/prng';
import { ARCHETYPE_THEMES, NEUTRAL_THEME } from '../src/client/stage/assets/archetypeTheme';
import type {
  InterpolatedFrame,
  InterpolatedUnit,
} from '../src/client/playback/interpolator';
import {
  HitFeelDirector,
  classifyCastVisualStyle,
} from '../src/client/stage/vfx/hitFeelDirector';
import {
  AfterimageSystem,
  afterimageAlpha,
  type AfterimageUnitState,
} from '../src/client/stage/vfx/afterimage';
import {
  CrossStarSystem,
  crossStarAlpha,
  crossStarScale,
} from '../src/client/stage/vfx/crossStar';
import {
  LandingDustSystem,
  LandingTracker,
  computeGroundShadow,
  detectLanding,
  dustAlpha,
} from '../src/client/stage/vfx/landingDust';
import {
  SlashArcSystem,
  slashArcAlpha,
  slashArcScale,
} from '../src/client/stage/vfx/slashArc';
import { VFX_CONFIG } from '../src/client/stage/vfx/vfxConfig';
import type { DamageHooks, DamageResult } from '../src/types/combat';
import type { BattleEvent, DamageEvent } from '../src/types/events';
import type { SnapshotActionState } from '../src/types/snapshot';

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

function makeCastEvent(casterId: string, skillId = 'warrior_cleave'): BattleEvent {
  return {
    tick: 0,
    timeMs: 0,
    type: 'CAST_ACTIVATE',
    casterId,
    skillId,
  };
}

function makeInterpolatedUnit(
  id: string,
  overrides: Partial<InterpolatedUnit> = {},
): InterpolatedUnit {
  return {
    id,
    teamId: 'team-a',
    archetypeId: 'WARRIOR',
    x: 100,
    y: 250,
    z: 0,
    vx: 0,
    vy: 0,
    facing: 0,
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

function makeInterpolatedFrame(
  tick: number,
  units: readonly InterpolatedUnit[],
): InterpolatedFrame {
  return { tick, timeMs: tick * 50, alpha: 0, units, projectiles: [] };
}

function makeAfterimageUnit(
  overrides: Partial<AfterimageUnitState> = {},
): AfterimageUnitState {
  return {
    unitId: 'mage-b',
    archetypeId: 'MAGE',
    x: 100,
    y: 250,
    vx: 0,
    vy: 0,
    facing: 0,
    teleported: false,
    z: 0,
    actionState: 'idle' as SnapshotActionState,
    ...overrides,
  };
}

function makeDirector(): HitFeelDirector {
  return new HitFeelDirector({
    arena: BALANCE.arena,
    seed: 424242,
    onHitstopRequest: () => undefined,
  });
}

/* ------------------------------------------------------------------ */
/* 1. 巨型新月刀光                                                      */
/* ------------------------------------------------------------------ */

describe('SlashArcSystem', () => {
  it('expands outward and fades over its lifetime, then expires', () => {
    const system = new SlashArcSystem();
    const arc = system.spawn({
      x: 120,
      y: 200,
      angleRad: 0.5,
      color: ARCHETYPE_THEMES.WARRIOR.slash,
    });
    expect(arc).not.toBeNull();
    if (!arc) return;

    expect(slashArcAlpha(arc)).toBe(1);
    expect(slashArcScale(arc)).toBeCloseTo(VFX_CONFIG.slashArc.startScale, 10);

    system.update(VFX_CONFIG.slashArc.lifetimeMs * 0.5);
    expect(arc.ageMs).toBeGreaterThan(0);
    expect(slashArcScale(arc)).toBeGreaterThan(VFX_CONFIG.slashArc.startScale);
    expect(slashArcAlpha(arc)).toBeLessThan(1);
    expect(slashArcAlpha(arc)).toBeGreaterThan(0);

    system.update(VFX_CONFIG.slashArc.lifetimeMs);
    expect(system.isActive()).toBe(false);
    expect(system.getArcs()).toHaveLength(0);
  });

  it('ignores invalid spawns, enforces active cap, and clears', () => {
    const system = new SlashArcSystem();
    expect(system.spawn({ x: Number.NaN, y: 0, angleRad: 0, color: 0xffffff })).toBeNull();
    expect(system.spawn({ x: 0, y: 0, angleRad: Number.NaN, color: 0xffffff })).toBeNull();
    expect(system.spawn({ x: 0, y: 0, angleRad: 0, color: Number.NaN })).toBeNull();
    expect(
      system.spawn({ x: 0, y: 0, angleRad: 0, color: 0xffffff, lifetimeMs: 0 }),
    ).toBeNull();

    for (let i = 0; i < VFX_CONFIG.slashArc.maxActive + 4; i++) {
      system.spawn({ x: i, y: 0, angleRad: 0, color: 0xffffff });
    }
    expect(system.getArcs()).toHaveLength(VFX_CONFIG.slashArc.maxActive);
    system.clear();
    expect(system.isActive()).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 十字星芒                                                          */
/* ------------------------------------------------------------------ */

describe('CrossStarSystem', () => {
  it('pops to peak scale, fades quadratically and expires', () => {
    const system = new CrossStarSystem();
    const star = system.spawn({
      x: 200,
      y: 180,
      sizePx: VFX_CONFIG.crossStar.critSizePx,
      lifetimeMs: VFX_CONFIG.crossStar.critLifetimeMs,
    });
    expect(star).not.toBeNull();
    if (!star) return;

    expect(crossStarAlpha(star)).toBe(1);
    expect(crossStarScale(star)).toBeCloseTo(VFX_CONFIG.crossStar.startScale, 10);

    system.update(star.lifetimeMs * 0.35);
    expect(crossStarScale(star)).toBeCloseTo(VFX_CONFIG.crossStar.peakScale, 5);
    expect(crossStarAlpha(star)).toBeGreaterThan(0);
    expect(crossStarAlpha(star)).toBeLessThan(1);

    system.update(star.lifetimeMs);
    expect(system.isActive()).toBe(false);
  });

  it('rejects invalid spawn values and caps active stars', () => {
    const system = new CrossStarSystem();
    expect(system.spawn({ x: Number.NaN, y: 0, sizePx: 10, lifetimeMs: 60 })).toBeNull();
    expect(system.spawn({ x: 0, y: 0, sizePx: 0, lifetimeMs: 60 })).toBeNull();
    expect(system.spawn({ x: 0, y: 0, sizePx: 10, lifetimeMs: -1 })).toBeNull();
    for (let i = 0; i < VFX_CONFIG.crossStar.maxActive + 3; i++) {
      system.spawn({ x: i, y: 0, sizePx: 40, lifetimeMs: 60 });
    }
    expect(system.getStars()).toHaveLength(VFX_CONFIG.crossStar.maxActive);
    system.clear();
    expect(system.isActive()).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 位移残影                                                          */
/* ------------------------------------------------------------------ */

describe('AfterimageSystem', () => {
  it('builds a baseline on first observe, then leaves 4 trail images on teleport', () => {
    const system = new AfterimageSystem();
    system.observe([makeAfterimageUnit({ x: 100, y: 250 })]);
    expect(system.getImages()).toHaveLength(0);

    system.observe([makeAfterimageUnit({ x: 300, y: 250, teleported: true })]);
    const images = system.getImages();
    expect(images).toHaveLength(VFX_CONFIG.afterimage.teleportCount);
    expect(images.every((image) => image.unitId === 'mage-b')).toBe(true);
    expect(images.every((image) => image.color === ARCHETYPE_THEMES.MAGE.afterimage)).toBe(true);
    expect(images.every((image) => image.lifetimeMs === VFX_CONFIG.afterimage.teleportLifetimeMs)).toBe(true);

    const xs = images.map((image) => image.x);
    expect(Math.min(...xs)).toBeGreaterThan(100);
    expect(Math.max(...xs)).toBeLessThan(300);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);

    const first = images[0]!;
    expect(afterimageAlpha(first)).toBeCloseTo(VFX_CONFIG.afterimage.maxAlpha, 10);
    system.update(first.lifetimeMs / 2);
    expect(afterimageAlpha(first)).toBeLessThan(VFX_CONFIG.afterimage.maxAlpha);
    expect(afterimageAlpha(first)).toBeGreaterThan(0);
    system.update(first.lifetimeMs);
    expect(system.isActive()).toBe(false);
  });

  it('emits speed trails only when fast and caps images per unit / globally', () => {
    const system = new AfterimageSystem();
    let x = 100;
    system.observe([makeAfterimageUnit({ x, vx: 400 })]);

    // 高速移动累计步长触发残影。
    for (let i = 0; i < 10; i++) {
      x += 30;
      system.observe([makeAfterimageUnit({ x, vx: 400 })]);
    }
    expect(system.getImages().length).toBeGreaterThan(0);
    expect(system.getImages().length).toBeLessThanOrEqual(VFX_CONFIG.afterimage.maxPerUnit);

    // 低速移动不触发。
    system.clear();
    const slow = new AfterimageSystem();
    let sx = 100;
    slow.observe([makeAfterimageUnit({ x: sx, vx: 40 })]);
    for (let i = 0; i < 10; i++) {
      sx += 5;
      slow.observe([makeAfterimageUnit({ x: sx, vx: 40 })]);
    }
    expect(slow.getImages()).toHaveLength(0);

    // 清场后首次观察重新建基线，不会误触发瞬移残影。
    system.clear();
    system.observe([makeAfterimageUnit({ x: 0, teleported: true })]);
    expect(system.getImages()).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* 4. 伪 Z 轴地面阴影与落地烟尘                                          */
/* ------------------------------------------------------------------ */

describe('landing dust and ground shadow', () => {
  it('detects landing only on a positive-to-zero z transition', () => {
    expect(detectLanding(40, 0)).toBe(true);
    expect(detectLanding(0.5, 0)).toBe(true);
    expect(detectLanding(0, 0)).toBe(false);
    expect(detectLanding(40, 2)).toBe(false);
    expect(detectLanding(40, 40)).toBe(false);
    expect(detectLanding(Number.NaN, 0)).toBe(false);
    expect(detectLanding(40, Number.NaN)).toBe(false);
  });

  it('shrinks and fades the ground shadow as z rises', () => {
    const ground = computeGroundShadow(0);
    expect(ground.scale).toBeCloseTo(1, 10);
    expect(ground.alpha).toBeCloseTo(VFX_CONFIG.groundShadow.baseAlpha, 10);

    const high = computeGroundShadow(VFX_CONFIG.groundShadow.maxHeightPx);
    expect(high.scale).toBeCloseTo(VFX_CONFIG.groundShadow.minScale, 10);
    expect(high.alpha).toBeCloseTo(VFX_CONFIG.groundShadow.minAlpha, 10);

    const mid = computeGroundShadow(VFX_CONFIG.groundShadow.maxHeightPx / 2);
    expect(mid.scale).toBeLessThan(ground.scale);
    expect(mid.scale).toBeGreaterThan(high.scale);
    expect(computeGroundShadow(-5)).toEqual(ground);
    expect(computeGroundShadow(Number.NaN)).toEqual(ground);
  });

  it('tracker emits once per actual landing and resets baseline silently', () => {
    const tracker = new LandingTracker();
    expect(tracker.observe([{ id: 'a', x: 10, y: 20, z: 30 }])).toEqual([]);
    expect(tracker.observe([{ id: 'a', x: 12, y: 20, z: 0 }])).toEqual([
      { unitId: 'a', x: 12, y: 20 },
    ]);
    // 停留在地面不重复触发。
    expect(tracker.observe([{ id: 'a', x: 14, y: 20, z: 0 }])).toEqual([]);

    tracker.reset();
    // reset 后首帧只建基线，不把 z=30→0 跨帧误判为落地。
    expect(tracker.observe([{ id: 'a', x: 0, y: 0, z: 0 }])).toEqual([]);
    expect(tracker.observe([{ id: 'a', x: 0, y: 0, z: 25 }])).toEqual([]);
    expect(tracker.observe([{ id: 'a', x: 5, y: 5, z: 0 }])).toEqual([
      { unitId: 'a', x: 5, y: 5 },
    ]);
  });

  it('spawns a horizontally spreading ring of dust that drags and expires', () => {
    const dust = new LandingDustSystem(createMulberry32(77));
    dust.spawnLanding(200, 300);
    const particles = dust.getParticles();
    expect(particles).toHaveLength(VFX_CONFIG.landingDust.count);

    const maxAbsVx = Math.max(...particles.map((p) => Math.abs(p.vx)));
    const maxAbsVy = Math.max(...particles.map((p) => Math.abs(p.vy)));
    expect(maxAbsVx).toBeGreaterThan(maxAbsVy);

    const sample = particles[0]!;
    const startSpeed = Math.hypot(sample.vx, sample.vy);
    expect(dustAlpha(sample)).toBe(1);
    dust.update(16);
    expect(Math.hypot(sample.vx, sample.vy)).toBeLessThan(startSpeed);
    expect(dustAlpha(sample)).toBeGreaterThan(0);
    expect(dustAlpha(sample)).toBeLessThan(1);

    dust.update(VFX_CONFIG.landingDust.lifeMaxMs + 1);
    expect(dust.isActive()).toBe(false);

    dust.spawnLanding(Number.NaN, 0);
    expect(dust.getParticles()).toHaveLength(0);
    dust.spawnLanding(10, 10);
    expect(dust.isActive()).toBe(true);
    dust.clear();
    expect(dust.isActive()).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* 5. 打击感总导演接入：刀光 / 星芒 / 残影 / 烟尘 / 清场                  */
/* ------------------------------------------------------------------ */

describe('HitFeelDirector stage vfx integration', () => {
  it('spawns a themed slash arc in front of the caster on CAST_ACTIVATE', () => {
    const director = makeDirector();
    director.setFrame(
      makeInterpolatedFrame(0, [
        makeInterpolatedUnit('warrior-a', { x: 100, y: 250, facing: 0.4 }),
        makeInterpolatedUnit('summon-a', {
          id: 'summon-a',
          archetypeId: 'SUMMON',
          x: 200,
          y: 200,
          facing: Math.PI,
        }),
      ]),
    );

    director.handleEvent(makeCastEvent('warrior-a', 'warrior_cleave'));
    const arcs = director.getSlashArcs();
    expect(arcs).toHaveLength(1);
    const arc = arcs[0]!;
    expect(arc.color).toBe(ARCHETYPE_THEMES.WARRIOR.slash);
    expect(arc.sizePx).toBe(VFX_CONFIG.slashArc.baseSizePx);
    expect(arc.lifetimeMs).toBe(VFX_CONFIG.slashArc.lifetimeMs);
    expect(arc.x).toBeCloseTo(100, 10);
    expect(arc.y).toBeCloseTo(250 - VFX_CONFIG.slashArc.offsetY, 10);
    expect(Math.abs(arc.angleRad - 0.4)).toBeLessThanOrEqual(
      VFX_CONFIG.slashArc.angleJitterRad + 1e-9,
    );

    director.handleEvent(makeCastEvent('summon-a', 'summon_basic_strike'));
    const summonArc = director.getSlashArcs()[1]!;
    expect(summonArc.sizePx).toBe(VFX_CONFIG.slashArc.summonSizePx);
    expect(summonArc.color).toBe(NEUTRAL_THEME.slash);
    expect(Math.abs(summonArc.angleRad - Math.PI)).toBeLessThanOrEqual(
      VFX_CONFIG.slashArc.angleJitterRad + 1e-9,
    );

    // 未知施法者不生成刀光，也不抛错。
    director.handleEvent(makeCastEvent('ghost', 'x'));
    expect(director.getSlashArcs()).toHaveLength(2);

    for (let i = 0; i < 5; i++) director.update(100);
    expect(director.getSlashArcs()).toHaveLength(0);
  });

  it('splits melee crescent slashes from ranged cast/hit star flashes', () => {
    expect(classifyCastVisualStyle('WARRIOR', 'warrior_cleave')).toBe('melee');
    expect(classifyCastVisualStyle('WARRIOR', 'warrior_charge')).toBe('melee');
    expect(classifyCastVisualStyle('WARRIOR', 'warrior_iron_guard')).toBe('ranged');
    expect(classifyCastVisualStyle('MAGE', 'mage_arcane_bolt')).toBe('ranged');
    expect(classifyCastVisualStyle('PRIEST', 'priest_smite')).toBe('ranged');
    expect(classifyCastVisualStyle('NECROMANCER', 'necro_bone_bolt')).toBe('ranged');
    expect(classifyCastVisualStyle('SUMMON', 'summon_basic_strike')).toBe('melee');
    expect(classifyCastVisualStyle('MAGE', 'unknown_skill')).toBe('ranged');

    const director = makeDirector();
    director.setFrame(
      makeInterpolatedFrame(0, [
        makeInterpolatedUnit('warrior-a', { x: 100, y: 250, facing: 0 }),
        makeInterpolatedUnit('mage-b', {
          id: 'mage-b',
          teamId: 'team-b',
          archetypeId: 'MAGE',
          x: 300,
          y: 250,
          facing: Math.PI,
        }),
      ]),
    );

    // 远程投射物 / 位移 / 区域法术：绝不生成新月刀光，改为施法星芒闪光。
    for (const skillId of ['mage_arcane_bolt', 'mage_blink', 'mage_frost_nova']) {
      director.handleEvent(makeCastEvent('mage-b', skillId));
    }
    expect(director.getSlashArcs()).toHaveLength(0);
    const castStars = director.getCrossStars();
    expect(castStars).toHaveLength(3);
    expect(castStars[0]?.color).toBe(ARCHETYPE_THEMES.MAGE.glow);
    expect(castStars[0]?.sizePx).toBe(VFX_CONFIG.crossStar.castSizePx);
    expect(castStars[0]?.lifetimeMs).toBe(VFX_CONFIG.crossStar.castLifetimeMs);
    expect(castStars[0]?.x).toBeCloseTo(
      300 + Math.cos(Math.PI) * VFX_CONFIG.crossStar.castForwardPx,
      10,
    );

    // 近战突进带伤害仍触发新月刀光。
    director.handleEvent(makeCastEvent('warrior-a', 'warrior_charge'));
    expect(director.getSlashArcs()).toHaveLength(1);

    // 远程能量弹普通命中也有 hit_star 闪光（替代剑气）。
    director.handleEvent(
      makeDamageEvent({
        sourceId: 'mage-b',
        targetId: 'warrior-a',
        skillId: 'mage_arcane_bolt',
        sourceKind: 'projectile',
        result: makeDamageResult({ postMitDmg: 20, hpLoss: 20, actualHpLoss: 20 }),
      }),
    );
    const hitStar = director
      .getCrossStars()
      .find((star) => star.sizePx === VFX_CONFIG.crossStar.rangedHitSizePx);
    expect(hitStar?.color).toBe(ARCHETYPE_THEMES.MAGE.glow);
    expect(hitStar?.lifetimeMs).toBe(VFX_CONFIG.crossStar.rangedHitLifetimeMs);
    expect(hitStar?.x).toBeCloseTo(100, 10);
    expect(hitStar?.y).toBeCloseTo(250 - VFX_CONFIG.crossStar.offsetY, 10);
  });

  it('adds a 90ms crit / 60ms heavy white cross star only on crit or heavy hits', () => {
    const frames = makeInterpolatedFrame(0, [
      makeInterpolatedUnit('warrior-a', { x: 100, y: 250 }),
      makeInterpolatedUnit('mage-b', {
        id: 'mage-b',
        teamId: 'team-b',
        archetypeId: 'MAGE',
        x: 300,
        y: 250,
      }),
    ]);

    const crit = makeDirector();
    crit.setFrame(frames);
    crit.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({ hitType: 'crit', postMitDmg: 80, hpLoss: 80, actualHpLoss: 80 }),
      }),
    );
    expect(crit.getCrossStars()).toHaveLength(1);
    const critStar = crit.getCrossStars()[0]!;
    expect(critStar.lifetimeMs).toBe(VFX_CONFIG.crossStar.critLifetimeMs);
    expect(critStar.sizePx).toBe(VFX_CONFIG.crossStar.critSizePx);
    expect(critStar.color).toBe(VFX_CONFIG.crossStar.color);
    expect(critStar.x).toBe(300);
    expect(critStar.y).toBe(250 - VFX_CONFIG.crossStar.offsetY);
    crit.update(VFX_CONFIG.crossStar.critLifetimeMs + 1);
    expect(crit.getCrossStars()).toHaveLength(0);

    const heavy = makeDirector();
    heavy.setFrame(frames);
    heavy.handleEvent(
      makeDamageEvent({
        skillId: 'warrior_charge',
        sourceKind: 'skill',
        result: makeDamageResult({ postMitDmg: 44, hpLoss: 44, actualHpLoss: 44 }),
      }),
    );
    expect(heavy.getCrossStars()).toHaveLength(1);
    expect(heavy.getCrossStars()[0]?.lifetimeMs).toBe(VFX_CONFIG.crossStar.heavyLifetimeMs);
    expect(heavy.getCrossStars()[0]?.sizePx).toBe(VFX_CONFIG.crossStar.heavySizePx);

    const normal = makeDirector();
    normal.setFrame(frames);
    normal.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({ postMitDmg: 22, hpLoss: 22, actualHpLoss: 22 }),
      }),
    );
    expect(normal.getCrossStars()).toHaveLength(0);
  });

  it('tracks teleport afterimages and landing dust from interpolated frames', () => {
    const director = makeDirector();
    director.setFrame(
      makeInterpolatedFrame(0, [
        makeInterpolatedUnit('mage-b', {
          archetypeId: 'MAGE',
          teamId: 'team-b',
          x: 100,
          y: 250,
          z: 40,
        }),
      ]),
    );
    expect(director.getAfterimages()).toHaveLength(0);
    expect(director.getDustParticles()).toHaveLength(0);

    director.setFrame(
      makeInterpolatedFrame(1, [
        makeInterpolatedUnit('mage-b', {
          archetypeId: 'MAGE',
          teamId: 'team-b',
          x: 340,
          y: 250,
          z: 0,
          teleported: true,
        }),
      ]),
    );
    expect(director.getAfterimages()).toHaveLength(VFX_CONFIG.afterimage.teleportCount);
    expect(director.getAfterimages().every((image) => image.color === ARCHETYPE_THEMES.MAGE.afterimage)).toBe(true);
    expect(director.getDustParticles()).toHaveLength(VFX_CONFIG.landingDust.count);

    director.update(VFX_CONFIG.afterimage.teleportLifetimeMs + 1);
    expect(director.getAfterimages()).toHaveLength(0);
    director.update(VFX_CONFIG.landingDust.lifeMaxMs + 1);
    expect(director.getDustParticles()).toHaveLength(0);
  });

  it('clears slash arcs, stars, afterimages and dust instantly on silent reset', () => {
    const director = makeDirector();
    director.setFrame(
      makeInterpolatedFrame(0, [
        makeInterpolatedUnit('warrior-a', { x: 100, y: 250, z: 30 }),
        makeInterpolatedUnit('mage-b', {
          id: 'mage-b',
          teamId: 'team-b',
          archetypeId: 'MAGE',
          x: 300,
          y: 250,
        }),
      ]),
    );
    director.setFrame(
      makeInterpolatedFrame(1, [
        makeInterpolatedUnit('warrior-a', { x: 100, y: 250, z: 0 }),
        makeInterpolatedUnit('mage-b', {
          id: 'mage-b',
          teamId: 'team-b',
          archetypeId: 'MAGE',
          x: 300,
          y: 250,
          teleported: true,
        }),
      ]),
    );
    director.handleEvent(makeCastEvent('warrior-a'));
    director.handleEvent(
      makeDamageEvent({
        result: makeDamageResult({ hitType: 'crit', postMitDmg: 90, hpLoss: 90, actualHpLoss: 90 }),
      }),
    );
    expect(director.getSlashArcs().length).toBeGreaterThan(0);
    expect(director.getCrossStars().length).toBeGreaterThan(0);
    expect(director.getAfterimages().length).toBeGreaterThan(0);
    expect(director.getDustParticles().length).toBeGreaterThan(0);

    director.reset();
    expect(director.getSlashArcs()).toHaveLength(0);
    expect(director.getCrossStars()).toHaveLength(0);
    expect(director.getAfterimages()).toHaveLength(0);
    expect(director.getDustParticles()).toHaveLength(0);

    // reset 后首帧重建基线，不误触发残影与烟尘。
    director.setFrame(
      makeInterpolatedFrame(2, [
        makeInterpolatedUnit('mage-b', {
          archetypeId: 'MAGE',
          teamId: 'team-b',
          x: 500,
          y: 250,
          z: 0,
          teleported: true,
        }),
      ]),
    );
    expect(director.getAfterimages()).toHaveLength(0);
    expect(director.getDustParticles()).toHaveLength(0);
  });
});
