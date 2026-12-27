import { describe, expect, it } from 'vitest';
import { ARCHETYPE_THEMES, NEUTRAL_THEME } from '../src/client/stage/assets/archetypeTheme';
import { PROJECTILE_ORB_DISPLAY } from '../src/client/stage/assets/assetManifest';
import {
  TEAM_RING_ALPHA,
  TEAM_RING_STROKE_WIDTH,
} from '../src/client/stage/rig/UnitRig';
import { WEAPON_MOUNT } from '../src/client/stage/rig/rigMount';
import { VFX_CONFIG } from '../src/client/stage/vfx/vfxConfig';
import {
  computeProjectileDisplaySize,
  computeProjectileScale,
  resolveProjectileRotation,
  resolveProjectileTint,
} from '../src/client/stage/vfx/projectileView';

describe('projectile orb presentation', () => {
  it('rotates the right-facing orb along the (vx, vy) velocity vector', () => {
    expect(resolveProjectileRotation(100, 0)).toBeCloseTo(0, 10);
    expect(resolveProjectileRotation(-100, 0)).toBeCloseTo(Math.PI, 10);
    expect(resolveProjectileRotation(0, 100)).toBeCloseTo(Math.PI / 2, 10);
    expect(resolveProjectileRotation(0, -100)).toBeCloseTo(-Math.PI / 2, 10);
    expect(resolveProjectileRotation(100, 100)).toBeCloseTo(Math.PI / 4, 10);
    expect(resolveProjectileRotation(0, 0)).toBe(0);
    expect(resolveProjectileRotation(Number.NaN, 10)).toBe(0);
  });

  it('tints orbs by caster archetype theme and scales uniformly by radius', () => {
    for (const [archetype, theme] of Object.entries(ARCHETYPE_THEMES)) {
      expect(resolveProjectileTint(archetype)).toBe(theme.glow);
    }
    expect(resolveProjectileTint('SUMMON')).toBe(NEUTRAL_THEME.glow);
    expect(resolveProjectileTint(null)).toBe(NEUTRAL_THEME.glow);
    expect(resolveProjectileTint('UNKNOWN')).toBe(NEUTRAL_THEME.glow);

    expect(computeProjectileDisplaySize(8)).toBe(PROJECTILE_ORB_DISPLAY.width);
    expect(computeProjectileDisplaySize(16)).toBeCloseTo(
      PROJECTILE_ORB_DISPLAY.width * 2,
      10,
    );
    expect(computeProjectileDisplaySize(0)).toBeGreaterThan(0);
    expect(computeProjectileDisplaySize(Number.NaN)).toBe(PROJECTILE_ORB_DISPLAY.width);
    expect(computeProjectileScale(8, 16)).toBeCloseTo(
      PROJECTILE_ORB_DISPLAY.width / 16,
      10,
    );
  });
});

describe('unit rig polish', () => {
  it('keeps a soft dark ground shadow and a thin ~0.65 team ring', () => {
    expect(TEAM_RING_ALPHA).toBeCloseTo(0.65, 10);
    expect(TEAM_RING_STROKE_WIDTH).toBeLessThanOrEqual(1.8);
    expect(VFX_CONFIG.groundShadow.baseAlpha).toBeGreaterThan(0);
    expect(VFX_CONFIG.groundShadow.baseAlpha).toBeLessThan(TEAM_RING_ALPHA);
    expect(WEAPON_MOUNT.handHeightRatio).toBeLessThan(0.4);
  });
});

describe('ranged vs melee vfx budget', () => {
  it('declares dedicated cast / ranged-hit star flashes without touching impact tiers', () => {
    expect(VFX_CONFIG.crossStar.castSizePx).toBeGreaterThan(0);
    expect(VFX_CONFIG.crossStar.castLifetimeMs).toBeGreaterThan(0);
    expect(VFX_CONFIG.crossStar.rangedHitSizePx).toBeGreaterThan(0);
    expect(VFX_CONFIG.crossStar.rangedHitLifetimeMs).toBeGreaterThan(0);
    expect(VFX_CONFIG.impacts.normal.hitstopMs).toBe(20);
    expect(VFX_CONFIG.impacts.crit.hitstopMs).toBe(75);
  });
});
