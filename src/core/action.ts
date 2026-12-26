import { BALANCE } from '../config/balance';
import type {
  ActionStepResult,
  ActionUnit,
  CastContext,
  InterruptResult,
  SkillCastSpec,
  StartCastResult,
} from '../types/action';
import { computeGcdMs, roundTo50 } from './stats';

/** 单位是否存在生效中的硬控眩晕状态。 */
function hasActiveStun(unit: ActionUnit): boolean {
  return unit.statuses.some(
    (status) => status.kind === 'stun' && status.remainingMs > 0,
  );
}

/** 同步递减所有技能冷却、充能恢复与 GCD。 */
function tickCooldowns(unit: ActionUnit, tickMs: number): void {
  for (const skillId of Object.keys(unit.cooldowns)) {
    const remaining = unit.cooldowns[skillId] ?? 0;
    unit.cooldowns[skillId] = Math.max(0, remaining - tickMs);
  }

  unit.gcdRemainingMs = Math.max(0, unit.gcdRemainingMs - tickMs);

  for (const slot of Object.values(unit.charges)) {
    if (slot.current >= slot.max) {
      slot.rechargeRemainingMs = 0;
      continue;
    }
    if (slot.rechargeMs <= 0) {
      slot.current = slot.max;
      slot.rechargeRemainingMs = 0;
      continue;
    }
    if (slot.rechargeRemainingMs <= 0) {
      slot.rechargeRemainingMs = slot.rechargeMs;
    }
    slot.rechargeRemainingMs -= tickMs;

    let guard = 0;
    while (slot.rechargeRemainingMs <= 0 && slot.current < slot.max) {
      slot.current += 1;
      if (slot.current < slot.max) {
        slot.rechargeRemainingMs += slot.rechargeMs;
      } else {
        slot.rechargeRemainingMs = 0;
      }
      guard += 1;
      if (guard > slot.max + 1) break;
    }
  }
}

/**
 * 判定帧资源结算：扣除完整能量消耗、进入完整实际冷却、触发 GCD、消耗一层充能。
 * 仅在踏入 ACTIVE 判定帧的那一刻调用（前摇为 0 时在 startCast 内立即调用）。
 */
function performActivation(unit: ActionUnit): void {
  const cast = unit.currentCast;
  if (!cast) return;

  unit.energy = Math.max(0, unit.energy - Math.max(0, cast.energyCost));
  unit.cooldowns[cast.skillId] = Math.max(0, cast.cooldownMs);
  if (cast.gcdMs > 0) {
    unit.gcdRemainingMs = Math.max(unit.gcdRemainingMs, cast.gcdMs);
  }

  const charge = unit.charges[cast.skillId];
  if (charge && charge.current > 0) {
    const wasFull = charge.current >= charge.max;
    charge.current -= 1;
    if (wasFull && charge.current < charge.max) {
      charge.rechargeRemainingMs = Math.max(0, charge.rechargeMs);
    }
  }
}

/**
 * 启动施法：
 * - 仅 IDLE / MOVE（且非 STUNNED / DEAD）可施法；
 * - 校验能量、技能冷却、充能层数与 GCD；
 * - 前摇 > 0 进入 WINDUP；前摇为 0 直接进入 ACTIVE 并立即结算资源与冷却。
 */
export function startCast(
  unit: ActionUnit,
  spec: SkillCastSpec,
): StartCastResult {
  if (unit.hp <= 0 || unit.actionState === 'DEAD') {
    return { started: false, reason: 'dead', activated: false };
  }
  if (unit.actionState === 'STUNNED' || hasActiveStun(unit)) {
    return { started: false, reason: 'stunned', activated: false };
  }
  if (unit.actionState !== 'IDLE' && unit.actionState !== 'MOVE') {
    return { started: false, reason: 'state', activated: false };
  }

  const energyCost = Math.max(0, spec.energyCost);
  if (unit.energy < energyCost) {
    return { started: false, reason: 'energy', activated: false };
  }

  const existingCd = unit.cooldowns[spec.skillId] ?? 0;
  if (existingCd > 0) {
    return { started: false, reason: 'cooldown', activated: false };
  }

  const charge = unit.charges[spec.skillId];
  if (charge && charge.current <= 0) {
    return { started: false, reason: 'charges', activated: false };
  }

  const ignoresGcd = spec.ignoresGcd === true;
  if (!ignoresGcd && unit.gcdRemainingMs > 0) {
    return { started: false, reason: 'gcd', activated: false };
  }

  const windupMs = Math.max(0, roundTo50(spec.windupMs));
  const recoveryMs = Math.max(0, roundTo50(spec.recoveryMs));
  const cooldownMs = Math.max(0, roundTo50(spec.cooldownMs));
  const gcdMs = ignoresGcd ? 0 : computeGcdMs(unit.derived.haste);

  const context: CastContext = {
    skillId: spec.skillId,
    windupRemainingMs: windupMs,
    recoveryRemainingMs: recoveryMs,
    interrupted: false,
    energyCost,
    cooldownMs,
    gcdMs,
  };
  unit.currentCast = context;

  if (windupMs <= 0) {
    // 前摇为 0：直接进入 ACTIVE 判定帧并立即结算资源与冷却
    performActivation(unit);
    unit.actionState = 'ACTIVE';
    return { started: true, reason: null, activated: true };
  }

  unit.actionState = 'WINDUP';
  return { started: true, reason: null, activated: false };
}

/**
 * 按 50ms 推进动作状态机：
 * - WINDUP -> ACTIVE（返回触发判定信号，并在踏入 ACTIVE 的此刻扣除完整资源与进入完整 CD）
 *   -> RECOVERY -> IDLE；
 * - 同步递减所有技能 CD、充能恢复与 GCD；
 * - STUNNED 在眩晕结束后回到 IDLE；
 * - hp <= 0 强制切入终态 DEAD。
 */
export function stepActionState(
  unit: ActionUnit,
  tickMs: number = BALANCE.time.tickMs,
): ActionStepResult {
  const step = Math.max(0, tickMs);

  // hp <= 0 强制终态 DEAD（取消未结算的施法，不踏入 ACTIVE）
  if (unit.hp <= 0) {
    if (unit.actionState !== 'DEAD') {
      if (unit.currentCast) unit.currentCast.interrupted = true;
      unit.currentCast = null;
      unit.actionState = 'DEAD';
      return {
        activated: false,
        activatedSkillId: null,
        state: 'DEAD',
        died: true,
        stunEnded: false,
      };
    }
    return {
      activated: false,
      activatedSkillId: null,
      state: 'DEAD',
      died: false,
      stunEnded: false,
    };
  }

  if (unit.actionState === 'DEAD') {
    return {
      activated: false,
      activatedSkillId: null,
      state: 'DEAD',
      died: false,
      stunEnded: false,
    };
  }

  tickCooldowns(unit, step);

  let activated = false;
  let activatedSkillId: string | null = null;
  let stunEnded = false;

  switch (unit.actionState) {
    case 'STUNNED': {
      if (!hasActiveStun(unit)) {
        unit.actionState = 'IDLE';
        unit.currentCast = null;
        stunEnded = true;
      }
      break;
    }
    case 'WINDUP': {
      const cast = unit.currentCast;
      if (!cast) {
        unit.actionState = 'IDLE';
        break;
      }
      cast.windupRemainingMs = Math.max(0, cast.windupRemainingMs - step);
      if (cast.windupRemainingMs <= 0) {
        performActivation(unit);
        unit.actionState = 'ACTIVE';
        activated = true;
        activatedSkillId = cast.skillId;
      }
      break;
    }
    case 'ACTIVE': {
      // 判定帧在踏入后的下一个 Tick 转入 RECOVERY，并从该 Tick 起消耗后摇
      const cast = unit.currentCast;
      unit.actionState = 'RECOVERY';
      if (!cast) {
        unit.actionState = 'IDLE';
        break;
      }
      cast.recoveryRemainingMs = Math.max(0, cast.recoveryRemainingMs - step);
      if (cast.recoveryRemainingMs <= 0) {
        unit.actionState = 'IDLE';
        unit.currentCast = null;
      }
      break;
    }
    case 'RECOVERY': {
      const cast = unit.currentCast;
      if (!cast) {
        unit.actionState = 'IDLE';
        break;
      }
      cast.recoveryRemainingMs = Math.max(0, cast.recoveryRemainingMs - step);
      if (cast.recoveryRemainingMs <= 0) {
        unit.actionState = 'IDLE';
        unit.currentCast = null;
      }
      break;
    }
    case 'IDLE':
    case 'MOVE':
    default:
      break;
  }

  return {
    activated,
    activatedSkillId,
    state: unit.actionState,
    died: false,
    stunEnded,
  };
}

/**
 * 前摇打断：硬控命中处于 WINDUP 的单位时触发。
 * - 取消施法（永不踏入 ACTIVE）；
 * - 扣除 50% 能量消耗；
 * - 该技能进入 50% 实际冷却（对齐 50ms）；
 * - 单位切入 STUNNED。
 * 非 WINDUP 状态调用返回 interrupted: false，不做任何修改。
 */
export function interruptCast(unit: ActionUnit): InterruptResult {
  const cast = unit.currentCast;
  if (unit.actionState !== 'WINDUP' || !cast) {
    return {
      interrupted: false,
      skillId: cast?.skillId ?? null,
      energyPenalty: 0,
      cooldownPenaltyMs: 0,
      state: unit.actionState,
    };
  }

  const energyPenalty =
    Math.max(0, cast.energyCost) * BALANCE.action.interruptEnergyPenaltyRatio;
  unit.energy = Math.max(0, unit.energy - energyPenalty);

  const cooldownPenaltyMs = Math.max(
    0,
    roundTo50(
      Math.max(0, cast.cooldownMs) * BALANCE.action.interruptCdPenaltyRatio,
    ),
  );
  unit.cooldowns[cast.skillId] = cooldownPenaltyMs;

  cast.interrupted = true;
  unit.actionState = 'STUNNED';

  return {
    interrupted: true,
    skillId: cast.skillId,
    energyPenalty,
    cooldownPenaltyMs,
    state: unit.actionState,
  };
}
