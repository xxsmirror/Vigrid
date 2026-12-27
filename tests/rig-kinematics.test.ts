import { describe, expect, it } from 'vitest';
import {
  FACING_FLIP_DEADZONE_COS,
  FacingFlipController,
} from '../src/client/stage/rig/facingFlip';
import {
  RIG_TUNING,
  RigAnimator,
  computeActivePose,
  computeDeadPose,
  computeIdleBreath,
  computeMoveBob,
  computeWindupPose,
  resolveLocalAimAngle,
  resolveRigStyle,
  resolveVisualWeaponAngle,
  type RigUpdateInput,
} from '../src/client/stage/rig/rigKinematics';
import {
  WEAPON_MOUNT,
  computeWeaponMountPosition,
} from '../src/client/stage/rig/rigMount';
import type { SnapshotActionState } from '../src/types/snapshot';

function makeInput(overrides: Partial<RigUpdateInput> = {}): RigUpdateInput {
  return {
    archetypeId: 'WARRIOR',
    actionState: 'idle',
    actionProgress: 0,
    facing: 0,
    vx: 0,
    vy: 0,
    hitFlash: 0,
    hp: 100,
    ...overrides,
  };
}

function normalizeRadians(angle: number): number {
  const tau = Math.PI * 2;
  let value = angle % tau;
  if (value <= -Math.PI) value += tau;
  else if (value > Math.PI) value -= tau;
  return value === 0 ? 0 : value;
}

describe('FacingFlipController (facing debounce)', () => {
  it('initializes from the first facing and mirrors only beyond the cosine deadzone', () => {
    const flip = new FacingFlipController();
    expect(flip.update(0)).toBe(1);
    expect(flip.update(Math.PI)).toBe(-1);

    const fresh = new FacingFlipController();
    expect(fresh.update(Math.PI * 0.75)).toBe(-1);

    const right = new FacingFlipController();
    expect(right.update(0)).toBe(1);
    // 接近 +90°（cos 落入死区）保持原朝向，不翻转。
    expect(right.update(Math.PI / 2 - 0.1)).toBe(1);
    expect(right.update(Math.PI / 2 + 0.1)).toBe(1);
    expect(right.update(-Math.PI / 2)).toBe(1);
    // 越过死区转向左侧才翻转。
    expect(right.update(Math.PI * 0.8)).toBe(-1);
    // 回到垂直附近仍保持左侧。
    expect(right.update(-Math.PI / 2 + 0.05)).toBe(-1);
    expect(right.update(0)).toBe(1);
  });

  it('keeps the previous sign for non-finite facing, exposes sign, and resets', () => {
    const flip = new FacingFlipController();
    flip.update(Math.PI);
    expect(flip.getSign()).toBe(-1);
    expect(flip.update(Number.NaN)).toBe(-1);
    expect(flip.update(Number.POSITIVE_INFINITY)).toBe(-1);

    flip.reset();
    expect(flip.getSign()).toBe(1);
    // reset 后重新初始化：垂直朝上默认右。
    expect(flip.update(Math.PI / 2)).toBe(1);
    expect(FACING_FLIP_DEADZONE_COS).toBeGreaterThan(0);
    expect(FACING_FLIP_DEADZONE_COS).toBeLessThan(1);
  });
});

describe('rig motion curves', () => {
  it('computes subtle idle breathing around 1 with vertical rise', () => {
    expect(computeIdleBreath(0)).toEqual({ scaleX: 1, scaleY: 1 });
    const quarter = RIG_TUNING.breath.periodMs / 4;
    const inhale = computeIdleBreath(quarter);
    expect(inhale.scaleY).toBeGreaterThan(1);
    expect(inhale.scaleX).toBeLessThan(1);
    expect(inhale.scaleY - 1).toBeCloseTo(RIG_TUNING.breath.scaleY, 10);
    expect(computeIdleBreath(Number.NaN)).toEqual({ scaleX: 1, scaleY: 1 });
  });

  it('computes rhythmic move bob (negative = lift) with slight forward lean', () => {
    const atRest = computeMoveBob(0);
    expect(atRest.liftPx).toBeCloseTo(0, 10);
    expect(atRest.bob).toBeCloseTo(0, 10);
    expect(atRest.leanForwardRad).toBeCloseTo(RIG_TUNING.move.leanRad, 10);

    const peak = computeMoveBob(RIG_TUNING.move.bobPeriodMs / 4);
    expect(peak.liftPx).toBeCloseTo(-RIG_TUNING.move.bobAmplitudePx, 10);
    expect(peak.bob).toBeCloseTo(1, 10);

    const half = computeMoveBob(RIG_TUNING.move.bobPeriodMs / 2);
    expect(half.liftPx).toBeCloseTo(0, 10);
  });

  it('squashes and pulls back during windup, stretches and lunges during active', () => {
    const start = computeWindupPose(0);
    expect(start.scaleX).toBeCloseTo(1, 10);
    expect(start.scaleY).toBeCloseTo(1, 10);
    expect(start.forwardPx).toBeCloseTo(0, 10);
    expect(start.chargeGlow).toBeCloseTo(0, 10);

    const full = computeWindupPose(1);
    expect(full.scaleX).toBeCloseTo(1 + RIG_TUNING.windup.squashX, 10);
    expect(full.scaleY).toBeCloseTo(1 - RIG_TUNING.windup.squashY, 10);
    expect(full.forwardPx).toBeCloseTo(-RIG_TUNING.windup.pullBackPx, 10);
    expect(full.chargeGlow).toBeCloseTo(1, 10);
    // 越界进度被钳位。
    expect(computeWindupPose(3)).toEqual(full);
    expect(computeWindupPose(-1)).toEqual(start);

    const burst = computeActivePose(0);
    expect(burst.stretch).toBeCloseTo(1, 10);
    expect(burst.scaleX).toBeCloseTo(1 + RIG_TUNING.active.stretchX, 10);
    expect(burst.scaleY).toBeCloseTo(1 - RIG_TUNING.active.stretchY, 10);
    expect(burst.forwardPx).toBeCloseTo(RIG_TUNING.active.lungePx, 10);

    const mid = computeActivePose(RIG_TUNING.active.decayMs / 2);
    expect(mid.stretch).toBeGreaterThan(0);
    expect(mid.stretch).toBeLessThan(1);

    const settled = computeActivePose(RIG_TUNING.active.decayMs);
    expect(settled.stretch).toBeCloseTo(0, 10);
    expect(settled.scaleX).toBeCloseTo(1, 10);
    expect(settled.forwardPx).toBeCloseTo(0, 10);
  });

  it('falls backward on death with mirrored rotation, darkening and fading', () => {
    const initial = computeDeadPose(0, 1);
    expect(initial.progress).toBeCloseTo(0, 10);
    expect(initial.rotationRad).toBeCloseTo(0, 10);
    expect(initial.alpha).toBeCloseTo(1, 10);
    expect(initial.brightness).toBeCloseTo(1, 10);

    const right = computeDeadPose(RIG_TUNING.dead.fallMs, 1);
    expect(right.progress).toBeCloseTo(1, 10);
    expect(right.rotationRad).toBeCloseTo(-RIG_TUNING.dead.fallRad, 10);
    expect(right.alpha).toBeCloseTo(RIG_TUNING.dead.endAlpha, 10);
    expect(right.brightness).toBeCloseTo(RIG_TUNING.dead.endBrightness, 10);

    const left = computeDeadPose(RIG_TUNING.dead.fallMs, -1);
    expect(left.rotationRad).toBeCloseTo(RIG_TUNING.dead.fallRad, 10);
  });

  it('resolves melee/caster styles and keeps mirrored weapon aiming on target', () => {
    expect(resolveRigStyle('MAGE')).toBe('caster');
    expect(resolveRigStyle('PRIEST')).toBe('caster');
    expect(resolveRigStyle('WARRIOR')).toBe('melee');
    expect(resolveRigStyle('ASSASSIN')).toBe('melee');
    // 死灵以骨弹/召唤/区域远程施法为主，与法师/神官共用抬举发光动作。
    expect(resolveRigStyle('NECROMANCER')).toBe('caster');
    expect(resolveRigStyle('SUMMON')).toBe('melee');

    expect(resolveLocalAimAngle(0, 1)).toBeCloseTo(0, 10);
    expect(resolveLocalAimAngle(Math.PI, -1)).toBeCloseTo(0, 10);
    expect(resolveVisualWeaponAngle(0, -1)).toBeCloseTo(Math.PI, 10);

    const facings = [-2.6, -1.2, 0.4, 2.3, Math.PI];
    for (const facing of facings) {
      for (const sign of [1, -1] as const) {
        const local = resolveLocalAimAngle(facing, sign);
        const visual = resolveVisualWeaponAngle(local, sign);
        expect(
          Math.abs(normalizeRadians(visual - normalizeRadians(facing))),
        ).toBeLessThan(1e-9);
      }
    }
  });

  it('lowers the weapon mount to hand/waist height and mirrors it symmetrically', () => {
    // 握柄锚点落在柄身而非剑尖/柄尾；挂点高度明显低于下巴/嘴角。
    expect(WEAPON_MOUNT.gripAnchorX).toBeGreaterThanOrEqual(0.12);
    expect(WEAPON_MOUNT.gripAnchorX).toBeLessThanOrEqual(0.22);
    expect(WEAPON_MOUNT.handHeightRatio).toBeLessThan(0.42);
    expect(WEAPON_MOUNT.handHeightRatio).toBeGreaterThan(0.28);

    const right = computeWeaponMountPosition({
      bodyWidth: 42,
      bodyHeight: 50,
      facing: 0,
      facingSign: 1,
      weaponForwardPx: 0,
      weaponLiftPx: 0,
      weaponSidePx: 0,
    });
    expect(right.y).toBeCloseTo(-50 * WEAPON_MOUNT.handHeightRatio, 10);
    expect(right.x).toBeGreaterThan(0);

    // 左右镜像（facing 0 vs π）：纵向高度一致，横向严格对称。
    const left = computeWeaponMountPosition({
      bodyWidth: 42,
      bodyHeight: 50,
      facing: Math.PI,
      facingSign: -1,
      weaponForwardPx: 0,
      weaponLiftPx: 0,
      weaponSidePx: 0,
    });
    expect(left.y).toBeCloseTo(right.y, 10);
    expect(left.x).toBeCloseTo(-right.x, 10);
  });
});

describe('RigAnimator', () => {
  it('mirrors the body without 360° rotation and debounces near-vertical facings', () => {
    const animator = new RigAnimator();
    const poses = [0, 0.3, -0.2, Math.PI / 2, Math.PI / 2 - 0.1, Math.PI / 2 + 0.1].map(
      (facing, index) => animator.update(makeInput({ facing }), index * 16),
    );
    expect(poses.every((pose) => pose.facingSign === 1)).toBe(true);
    for (const pose of poses) {
      expect(Math.abs(pose.bodyRotation)).toBeLessThan(0.2);
    }
    const turned = animator.update(makeInput({ facing: Math.PI }), 200);
    expect(turned.facingSign).toBe(-1);
    expect(Math.abs(turned.bodyRotation)).toBeLessThan(0.2);
  });

  it('applies windup squash / charge glow and active stretch / lunge', () => {
    const animator = new RigAnimator();
    const windup = animator.update(
      makeInput({ actionState: 'windup', actionProgress: 1 }),
      0,
    );
    expect(windup.bodyScaleX).toBeGreaterThan(1);
    expect(windup.bodyScaleY).toBeLessThan(1);
    expect(windup.bodyForwardPx).toBeLessThan(0);
    expect(windup.chargeGlow).toBeCloseTo(1, 5);
    // 近战前摇：武器向后蓄力（本地角远小于瞄准角）。
    expect(windup.weaponAngle).toBeLessThan(-1);
    expect(windup.weaponGlow).toBe(0);

    const activeStart = animator.update(
      makeInput({ actionState: 'active', actionProgress: 1 }),
      16,
    );
    expect(activeStart.bodyScaleX).toBeGreaterThan(1);
    expect(activeStart.bodyScaleY).toBeLessThan(1);
    expect(activeStart.bodyForwardPx).toBeGreaterThan(0);
    // 进入 active 首帧衔接 windup 后拉极限，随后瞬间大角度挥扫到前方。
    expect(activeStart.weaponAngle).toBeCloseTo(windup.weaponAngle, 10);
    const swinging = animator.update(
      makeInput({ actionState: 'active', actionProgress: 1 }),
      40,
    );
    expect(swinging.weaponAngle).toBeGreaterThan(windup.weaponAngle + 0.3);
    expect(swinging.weaponAngle).toBeGreaterThan(activeStart.weaponAngle);

    // active 拉伸随视觉时间衰减。
    animator.update(makeInput({ actionState: 'active', actionProgress: 1 }), 100);
    const later = animator.update(
      makeInput({ actionState: 'active', actionProgress: 1 }),
      400,
    );
    expect(later.bodyScaleX).toBeLessThan(activeStart.bodyScaleX);
  });

  it('raises and lights up the weapon for casters, and recoils on hit flash', () => {
    const animator = new RigAnimator();
    const windup = animator.update(
      makeInput({
        archetypeId: 'MAGE',
        actionState: 'windup',
        actionProgress: 1,
      }),
      0,
    );
    expect(windup.isCaster).toBe(true);
    expect(windup.weaponGlow).toBeGreaterThan(0.5);
    expect(windup.weaponAngle).toBeLessThan(0);
    expect(windup.weaponLiftPx).toBeLessThan(0);

    animator.update(
      makeInput({ archetypeId: 'MAGE', actionState: 'active', actionProgress: 1 }),
      16,
    );
    const active = animator.update(
      makeInput({ archetypeId: 'MAGE', actionState: 'active', actionProgress: 1 }),
      40,
    );
    expect(active.weaponGlow).toBe(1);
    expect(active.weaponForwardPx).toBeGreaterThan(0);
    expect(active.weaponAngle).toBeGreaterThan(0);

    const calmer = new RigAnimator();
    const idle = calmer.update(makeInput(), 0);
    const hit = calmer.update(makeInput({ hitFlash: 1 }), 16);
    expect(hit.bodyForwardPx).toBeLessThan(idle.bodyForwardPx);
    expect(Math.abs(hit.bodyRotation)).toBeGreaterThan(0.05);
  });

  it('knocks the unit down on death and restores clean state on reset', () => {
    const animator = new RigAnimator();
    animator.update(makeInput(), 0);
    const deadStart = animator.update(
      makeInput({ actionState: 'dead', hp: 0 }),
      16,
    );
    expect(deadStart.deadProgress).toBeCloseTo(0, 10);
    expect(deadStart.bodyAlpha).toBeCloseTo(1, 10);

    let pose = deadStart;
    for (let i = 0; i < 30; i++) {
      pose = animator.update(makeInput({ actionState: 'dead', hp: 0 }), 32 + i * 16);
    }
    expect(pose.deadProgress).toBeCloseTo(1, 5);
    expect(pose.bodyAlpha).toBeCloseTo(RIG_TUNING.dead.endAlpha, 5);
    expect(pose.bodyBrightness).toBeCloseTo(RIG_TUNING.dead.endBrightness, 5);
    expect(pose.bodyRotation).toBeCloseTo(-RIG_TUNING.dead.fallRad, 5);

    animator.reset();
    const fresh = animator.update(
      makeInput({ facing: Math.PI, actionState: 'idle' as SnapshotActionState }),
      0,
    );
    expect(fresh.facingSign).toBe(-1);
    expect(fresh.bodyAlpha).toBe(1);
    expect(fresh.deadProgress).toBe(0);
  });
});
