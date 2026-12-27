import type { SnapshotActionState } from '../../../types/snapshot';
import {
  FacingFlipController,
  type FacingSign,
} from './facingFlip';

/**
 * 二段式像素骨架的纯 TS 运动学层（零 PixiJS / React / DOM 依赖）。
 *
 * 职责：
 * - 由快照动作状态（idle / move / windup / active / recover / stunned / dead）
 *   与视觉时间推导躯干弹性、前倾/后仰、武器挥扫角与蓄力光晕；
 * - 身体只允许水平镜像翻转（facingSign = ±1）与小角度倒地/后仰，
 *   绝不随 facing 做 360° 旋转；
 * - 所有动作曲线均为确定性闭式函数，可直接单测，
 *   且完全由传入的视觉时间驱动（暂停/顿帧时自动冻结，reset 可清场）。
 */

export type RigStyle = 'melee' | 'caster';

const CASTER_ARCHETYPES: ReadonlySet<string> = new Set([
  'MAGE',
  'PRIEST',
  'NECROMANCER',
]);

/** 远程施法职业（法杖前推 / 抬举发光）与近战挥砍职业的动作风格。 */
export function resolveRigStyle(archetypeId: string): RigStyle {
  return CASTER_ARCHETYPES.has(archetypeId) ? 'caster' : 'melee';
}

/** 骨架可调参数集中表（仅客户端演出，不影响无头内核）。 */
export const RIG_TUNING = {
  /** 待机呼吸：微幅起伏（以脚底为锚点向上缩放）。 */
  breath: {
    periodMs: 1400,
    scaleX: 0.022,
    scaleY: 0.03,
  },
  /** 移动：节奏颠簸 + 极轻微前倾。 */
  move: {
    bobPeriodMs: 430,
    bobAmplitudePx: 2.6,
    speedThresholdPxPerSec: 18,
    leanRad: 0.055,
  },
  /** 前摇：蓄力下压（Squash）+ 后拉 + 光晕上升。 */
  windup: {
    squashX: 0.12,
    squashY: 0.16,
    pullBackPx: 4.2,
    windupSwingRad: 1.35,
    casterRaiseRad: 1.1,
    casterPullBackPx: 2.6,
  },
  /** 爆发：前冲拉伸（Stretch）+ 大角度挥扫 / 法杖前推。 */
  active: {
    stretchX: 0.18,
    stretchY: 0.14,
    lungePx: 5,
    decayMs: 160,
    swingMs: 120,
    swingFollowThroughRad: 1.05,
    casterPushRad: 0.18,
    casterPushPx: 5,
  },
  /** 后摇：从挥扫终点平滑回到瞄准姿态。 */
  recover: {
    swingReturnRad: 1.05,
    casterReturnRad: 0.18,
    casterPushPx: 4,
    mildSquashX: 0.05,
    mildSquashY: 0.04,
  },
  /** 受击闪白驱动的短促后仰抖动。 */
  hit: {
    recoilPx: 3.2,
    recoilRad: 0.14,
    jitterRad: 0.08,
    jitterRadPerMs: 0.09,
    squash: 0.03,
  },
  /** 眩晕：后仰 + 持续小幅抖动。 */
  stunned: {
    leanRad: 0.12,
    jitterRad: 0.05,
    jitterRadPerMs: 0.05,
    liftPx: 1.4,
    recoilPx: 2.4,
    weaponDroopRad: 0.35,
  },
  /** 死亡：倒地变暗（以脚底为轴向后倒下，不是持续旋转）。 */
  dead: {
    fallMs: 320,
    fallRad: 1.35,
    endAlpha: 0.45,
    endBrightness: 0.55,
    weaponDropRad: 0.9,
  },
} as const;

export interface BreathPose {
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface MoveBobPose {
  /** 纵向颠簸位移（px，负值为向上抬起）。 */
  readonly liftPx: number;
  /** 前倾角幅度（正值，渲染时乘 facingSign 得到镜像后的方向）。 */
  readonly leanForwardRad: number;
  /** 0~1 颠簸相位强度（可用于调试/测试）。 */
  readonly bob: number;
}

export interface WindupPose {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly forwardPx: number;
  readonly chargeGlow: number;
}

export interface ActivePose {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly forwardPx: number;
  readonly stretch: number;
}

export interface DeadPose {
  readonly progress: number;
  readonly rotationRad: number;
  readonly alpha: number;
  readonly brightness: number;
}

export interface RigPose {
  readonly facingSign: FacingSign;
  readonly isCaster: boolean;
  /** 归一化后的世界朝向（弧度）。 */
  readonly facing: number;
  readonly bodyScaleX: number;
  readonly bodyScaleY: number;
  /** 沿朝向方向的前冲/后拉位移（px）。 */
  readonly bodyForwardPx: number;
  /** 垂直位移（px，负值向上颠簸）。 */
  readonly bodyLiftPx: number;
  /** 躯干倾角（弧度，仅小角度前倾/后仰与死亡倒地）。 */
  readonly bodyRotation: number;
  readonly bodyAlpha: number;
  readonly bodyBrightness: number;
  /** 武器本地旋转角（已按 facingSign 镜像换算，渲染层直接赋值）。 */
  readonly weaponAngle: number;
  readonly weaponForwardPx: number;
  readonly weaponLiftPx: number;
  readonly weaponSidePx: number;
  readonly weaponGlow: number;
  readonly chargeGlow: number;
  readonly deadProgress: number;
}

export interface RigUpdateInput {
  readonly archetypeId: string;
  readonly actionState: SnapshotActionState;
  readonly actionProgress: number;
  readonly facing: number;
  readonly vx: number;
  readonly vy: number;
  readonly hitFlash: number;
  readonly hp: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

function normalizeRadians(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const tau = Math.PI * 2;
  let value = angle % tau;
  if (value <= -Math.PI) value += tau;
  else if (value > Math.PI) value -= tau;
  return value === 0 ? 0 : value;
}

/** 待机呼吸：轻微压缩/拉伸，脚底锚定向上起伏。 */
export function computeIdleBreath(visualTimeMs: number): BreathPose {
  const time = Number.isFinite(visualTimeMs) ? visualTimeMs : 0;
  const phase = Math.sin(
    (time / RIG_TUNING.breath.periodMs) * Math.PI * 2,
  );
  return {
    scaleX: 1 - RIG_TUNING.breath.scaleX * phase,
    scaleY: 1 + RIG_TUNING.breath.scaleY * phase,
  };
}

/** 移动颠簸：节奏性上下起伏 + 恒定微小前倾。 */
export function computeMoveBob(visualTimeMs: number): MoveBobPose {
  const time = Number.isFinite(visualTimeMs) ? visualTimeMs : 0;
  const phase = (time / RIG_TUNING.move.bobPeriodMs) * Math.PI * 2;
  const bob = Math.abs(Math.sin(phase));
  return {
    liftPx: -RIG_TUNING.move.bobAmplitudePx * bob,
    leanForwardRad: RIG_TUNING.move.leanRad,
    bob,
  };
}

/** 前摇蓄力：下压（Squash）+ 后拉 + 蓄力光晕 0→1。 */
export function computeWindupPose(progress: number): WindupPose {
  const p = clamp01(progress);
  const charge = Math.sin(p * Math.PI * 0.5);
  const cfg = RIG_TUNING.windup;
  return {
    scaleX: 1 + cfg.squashX * charge,
    scaleY: 1 - cfg.squashY * charge,
    forwardPx: -cfg.pullBackPx * charge,
    chargeGlow: clamp01(charge),
  };
}

/** 爆发拉伸：进入 active 瞬间达到峰值，160ms 内平滑回落到常态。 */
export function computeActivePose(activeAgeMs: number): ActivePose {
  const age = Number.isFinite(activeAgeMs) ? Math.max(0, activeAgeMs) : 0;
  const remaining = 1 - clamp01(age / RIG_TUNING.active.decayMs);
  const stretch = remaining * remaining * (3 - 2 * remaining);
  const cfg = RIG_TUNING.active;
  return {
    scaleX: 1 + cfg.stretchX * stretch,
    scaleY: 1 - cfg.stretchY * stretch,
    forwardPx: cfg.lungePx * stretch,
    stretch,
  };
}

/** 死亡倒地：以脚底为轴向后倒下（方向随镜像翻转）、变暗并降低不透明度。 */
export function computeDeadPose(
  deadAgeMs: number,
  facingSign: FacingSign,
): DeadPose {
  const age = Number.isFinite(deadAgeMs) ? Math.max(0, deadAgeMs) : 0;
  const t = clamp01(age / RIG_TUNING.dead.fallMs);
  const eased = t * t * (3 - 2 * t);
  return {
    progress: eased,
    rotationRad: -facingSign * RIG_TUNING.dead.fallRad * eased,
    alpha: lerp(1, RIG_TUNING.dead.endAlpha, eased),
    brightness: lerp(1, RIG_TUNING.dead.endBrightness, eased),
  };
}

/**
 * 将世界朝向换算为武器在「水平镜像本地坐标系」中的旋转角：
 * - 朝右 (sign=1)：local = facing；
 * - 朝左 (sign=-1) 且武器 Sprite 做了 scale.x=-1 镜像：视觉朝向 = π - local，
 *   因此 local = π - facing，保证武器像素不上下颠倒。
 */
export function resolveLocalAimAngle(
  facingRadians: number,
  facingSign: FacingSign,
): number {
  const facing = normalizeRadians(facingRadians);
  return facingSign === 1 ? facing : normalizeRadians(Math.PI - facing);
}

/** 镜像坐标系中的本地角 → 屏幕视觉角（用于测试验证瞄准方向）。 */
export function resolveVisualWeaponAngle(
  localAngle: number,
  facingSign: FacingSign,
): number {
  const local = normalizeRadians(localAngle);
  return facingSign === 1 ? local : normalizeRadians(Math.PI - local);
}

/**
 * 单角色动作状态机（纯 TS）。
 * - 仅按视觉时间推进 active / dead 等相位计时；
 * - reset() 清空朝向迟滞与相位计时，配合 seek / replay 静默清场。
 */
export class RigAnimator {
  private readonly facingFlip = new FacingFlipController();
  private lastVisualTimeMs: number | null = null;
  private prevActionState: SnapshotActionState | null = null;
  private activeAgeMs = 0;
  private deadAgeMs = 0;
  private wasDead = false;

  update(input: RigUpdateInput, visualTimeMs: number): RigPose {
    const time = Number.isFinite(visualTimeMs) ? visualTimeMs : 0;
    const dt =
      this.lastVisualTimeMs === null
        ? 0
        : clamp(time - this.lastVisualTimeMs, 0, 200);
    this.lastVisualTimeMs = time;

    const state = input.actionState;
    const stateChanged = state !== this.prevActionState;
    this.prevActionState = state;

    const isDead = state === 'dead' || input.hp <= 0;
    const becameDead = isDead && !this.wasDead;
    this.wasDead = isDead;
    if (becameDead) {
      this.deadAgeMs = 0;
    } else if (isDead) {
      this.deadAgeMs += dt;
    }

    if (stateChanged) {
      if (state === 'active') this.activeAgeMs = 0;
    } else if (state === 'active') {
      this.activeAgeMs += dt;
    }

    const facingSign = this.facingFlip.update(input.facing);
    const facing = normalizeRadians(input.facing);
    const localAim = resolveLocalAimAngle(facing, facingSign);
    const isCaster = resolveRigStyle(input.archetypeId) === 'caster';

    const breath = computeIdleBreath(time);
    let scaleX = breath.scaleX;
    let scaleY = breath.scaleY;
    let forwardPx = 0;
    let liftPx = 0;
    let rotation = 0;
    let chargeGlow = 0;
    let weaponGlow = 0;
    let weaponAngle = localAim;
    let weaponForwardPx = 0;
    let weaponLiftPx = 0;
    let deadProgress = 0;
    let bodyAlpha = 1;
    let bodyBrightness = 1;

    const speed = Math.hypot(input.vx, input.vy);
    const moving =
      state === 'move' ||
      (state === 'idle' && speed >= RIG_TUNING.move.speedThresholdPxPerSec);

    if (!isDead) {
      if (moving) {
        const bob = computeMoveBob(time);
        liftPx += bob.liftPx;
        rotation += facingSign * bob.leanForwardRad;
      }

      if (state === 'windup') {
        const windup = computeWindupPose(input.actionProgress);
        scaleX = windup.scaleX;
        scaleY = windup.scaleY;
        forwardPx = windup.forwardPx;
        chargeGlow = windup.chargeGlow;
        if (isCaster) {
          const cfg = RIG_TUNING.windup;
          weaponAngle = localAim - cfg.casterRaiseRad * windup.chargeGlow;
          weaponForwardPx = -cfg.casterPullBackPx * windup.chargeGlow;
          weaponLiftPx = -3 * windup.chargeGlow;
          weaponGlow = windup.chargeGlow * 0.85;
        } else {
          const cfg = RIG_TUNING.windup;
          weaponAngle = localAim - cfg.windupSwingRad * windup.chargeGlow;
          weaponForwardPx = -1.5 * windup.chargeGlow;
          weaponLiftPx = -1.5 * windup.chargeGlow;
        }
      } else if (state === 'active') {
        const active = computeActivePose(this.activeAgeMs);
        scaleX = active.scaleX;
        scaleY = active.scaleY;
        forwardPx = active.forwardPx;
        chargeGlow = active.stretch * 0.5;
        const swingT = clamp01(this.activeAgeMs / RIG_TUNING.active.swingMs);
        if (isCaster) {
          const cfg = RIG_TUNING.active;
          const push = Math.min(1, swingT * 2);
          weaponAngle = localAim + cfg.casterPushRad * push;
          weaponForwardPx = cfg.casterPushPx * push;
          weaponLiftPx = -2;
          weaponGlow = 1;
        } else {
          const cfg = RIG_TUNING.active;
          // 从 windup 后拉极限瞬间大角度扫到前下方过冲位。
          const eased = 1 - (1 - swingT) * (1 - swingT);
          weaponAngle = localAim + lerp(-RIG_TUNING.windup.windupSwingRad, cfg.swingFollowThroughRad, eased);
          weaponForwardPx = lerp(-1.5, 3.5, eased);
          weaponLiftPx = lerp(-1.5, 1.5, eased);
        }
      } else if (state === 'recover') {
        // 后摇进度 1→0：从过冲位平滑回到常规瞄准位。
        const p = clamp01(input.actionProgress);
        const cfg = RIG_TUNING.recover;
        scaleX = 1 + cfg.mildSquashX * p;
        scaleY = 1 - cfg.mildSquashY * p;
        if (isCaster) {
          weaponAngle = localAim + cfg.casterReturnRad * p;
          weaponForwardPx = cfg.casterPushPx * p;
          weaponGlow = p * 0.8;
        } else {
          weaponAngle = localAim + cfg.swingReturnRad * p;
          weaponForwardPx = 3.5 * p;
        }
      } else if (state === 'stunned') {
        const cfg = RIG_TUNING.stunned;
        rotation = -facingSign * cfg.leanRad;
        rotation += Math.sin(time * cfg.jitterRadPerMs) * cfg.jitterRad;
        forwardPx = -cfg.recoilPx;
        liftPx += Math.sin(time * cfg.jitterRadPerMs * 1.3) * cfg.liftPx;
        weaponAngle = localAim + cfg.weaponDroopRad;
        chargeGlow = 0;
      }
    }

    if (isDead) {
      const dead = computeDeadPose(this.deadAgeMs, facingSign);
      deadProgress = dead.progress;
      rotation = dead.rotationRad;
      bodyAlpha = dead.alpha;
      bodyBrightness = dead.brightness;
      scaleX = 1;
      scaleY = 1;
      forwardPx = 0;
      liftPx = 0;
      chargeGlow = 0;
      weaponGlow = 0;
      weaponForwardPx = 0;
      weaponLiftPx = 0;
      weaponAngle = localAim + RIG_TUNING.dead.weaponDropRad * dead.progress;
    } else {
      const flash = Number.isFinite(input.hitFlash) ? clamp01(input.hitFlash) : 0;
      if (flash > 0) {
        const cfg = RIG_TUNING.hit;
        forwardPx -= cfg.recoilPx * flash;
        rotation -= facingSign * cfg.recoilRad * flash;
        rotation += Math.sin(time * cfg.jitterRadPerMs) * cfg.jitterRad * flash;
        scaleX += cfg.squash * flash;
        scaleY -= cfg.squash * flash;
      }
    }

    scaleX = clamp(scaleX, 0.6, 1.6);
    scaleY = clamp(scaleY, 0.6, 1.6);

    return {
      facingSign,
      isCaster,
      facing,
      bodyScaleX: scaleX,
      bodyScaleY: scaleY,
      bodyForwardPx: forwardPx,
      bodyLiftPx: liftPx,
      bodyRotation: rotation,
      bodyAlpha,
      bodyBrightness,
      weaponAngle,
      weaponForwardPx,
      weaponLiftPx,
      weaponSidePx: 0,
      weaponGlow: clamp01(weaponGlow),
      chargeGlow: clamp01(chargeGlow),
      deadProgress,
    };
  }

  reset(): void {
    this.facingFlip.reset();
    this.lastVisualTimeMs = null;
    this.prevActionState = null;
    this.activeAgeMs = 0;
    this.deadAgeMs = 0;
    this.wasDead = false;
  }
}
