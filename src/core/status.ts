import { BALANCE } from '../config/balance';
import type {
  ApplyStatusOptions,
  CleanseResult,
  HardControlInput,
  HardControlResult,
  HeartbeatResult,
  StatusEffect,
  StatusInput,
  StatusKind,
  StatusTickResult,
  ActionUnit,
} from '../types/action';
import type {
  CcResolution,
  CombatantSlice,
  DamageResult,
  DrState,
  HealResult,
  Prng,
} from '../types/combat';
import { interruptCast } from './action';
import { resolveDamage, resolveHeal } from './damage';
import { computeSuddenDeath, resolveHardCc, roundTo50 } from './stats';

/** 心跳 DoT 合成攻击者：无暴击、破盾倍率 1（护盾 1:1 吸收）、无吸血/反伤。 */
const HEARTBEAT_DOT_ATTACKER: CombatantSlice = {
  hp: 1,
  maxHp: 1,
  shield: 0,
  trauma: 0,
  energy: 0,
  pDef: 0,
  mDef: 0,
  shieldBreakMult: 1,
  dodgeRate: 0,
  critRate: 0,
  lifestealRate: 0,
  thornsRate: 0,
  healShieldMult: 1,
  blocking: false,
  invulnerable: false,
};

/** 固定 0.5：使方差为 1.0 且单骰表落在普通命中区间（DoT 无随机）。 */
const FIXED_HALF_PRNG: Prng = { next: () => 0.5 };

/** 增益类 Buff 判定：其持续时间支持按施法者 buffDurationMult 缩放。 */
function isBuffStatus(input: StatusInput): boolean {
  switch (input.kind) {
    case 'shield':
    case 'hot':
    case 'invulnerable':
    case 'block':
    case 'unstoppable':
      return true;
    case 'statMod':
      return input.buff === true;
    case 'dot':
    case 'stun':
      return false;
  }
}

/** 默认是否可被净化：DoT / 眩晕 / 非增益属性修正可净化，其余增益不可净化。 */
function defaultCleanseable(input: StatusInput): boolean {
  if (input.kind === 'dot' || input.kind === 'stun') return true;
  if (input.kind === 'statMod') return input.buff !== true;
  return false;
}

/** 计算对齐 50ms 后的状态时长（增益 Buff 支持按施法者 buffDurationMult 缩放）。 */
function computeDurationMs(
  input: StatusInput,
  options: ApplyStatusOptions,
): number {
  const base = Math.max(0, input.durationMs);
  const mult = isBuffStatus(input)
    ? Math.max(0, options.casterBuffDurationMult ?? 1)
    : 1;
  return Math.max(0, roundTo50(base * mult));
}

/** 由输入构造状态实例（payload 浅拷贝，防止外部引用污染）。 */
function buildStatus(
  input: StatusInput,
  durationMs: number,
  id: string,
): StatusEffect {
  const cleanseable = input.cleanseable ?? defaultCleanseable(input);
  const common = {
    id,
    remainingMs: durationMs,
    durationMs,
    cleanseable,
    ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
  };

  switch (input.kind) {
    case 'shield':
      return {
        ...common,
        kind: 'shield',
        shieldAmount: Math.max(0, input.shieldAmount),
      };
    case 'dot':
      return {
        ...common,
        kind: 'dot',
        damagePerHeartbeat: Math.max(0, input.damagePerHeartbeat),
        school: input.school ?? 'true',
      };
    case 'hot':
      return {
        ...common,
        kind: 'hot',
        healPerHeartbeat: Math.max(0, input.healPerHeartbeat),
      };
    case 'invulnerable':
      return { ...common, kind: 'invulnerable' };
    case 'block':
      return { ...common, kind: 'block' };
    case 'unstoppable':
      return { ...common, kind: 'unstoppable' };
    case 'stun':
      return { ...common, kind: 'stun' };
    case 'statMod':
      return {
        ...common,
        kind: 'statMod',
        modifiers: input.modifiers.map((mod) => ({ ...mod })),
      };
  }
}

/** 状态施加时的副作用（护盾叠加、标记同步）。 */
function onStatusAdded(unit: ActionUnit, status: StatusEffect): void {
  if (status.kind === 'shield') {
    unit.shield = Math.round(Math.max(0, unit.shield) + status.shieldAmount);
  } else if (status.kind === 'invulnerable') {
    unit.invulnerable = true;
  } else if (status.kind === 'block') {
    unit.blocking = true;
  }
}

/**
 * 状态移除时的副作用回收：
 * - 护盾到期/被覆盖时同步清零对应护盾值；
 * - 无敌/格挡标记仅在没有其他同种生效状态时回落。
 * 返回本次清零的护盾值。
 */
function cleanupRemovedStatus(unit: ActionUnit, status: StatusEffect): number {
  let shieldCleared = 0;

  if (status.kind === 'shield') {
    const current = Math.max(0, unit.shield);
    shieldCleared = Math.min(current, status.shieldAmount);
    unit.shield = Math.max(0, current - status.shieldAmount);
  }

  if (
    status.kind === 'invulnerable' &&
    !unit.statuses.some(
      (entry) => entry.kind === 'invulnerable' && entry.remainingMs > 0,
    )
  ) {
    unit.invulnerable = false;
  }

  if (
    status.kind === 'block' &&
    !unit.statuses.some(
      (entry) => entry.kind === 'block' && entry.remainingMs > 0,
    )
  ) {
    unit.blocking = false;
  }

  return shieldCleared;
}

/** 是否存在指定种类的生效中状态。 */
export function hasActiveStatus(unit: ActionUnit, kind: StatusKind): boolean {
  return unit.statuses.some(
    (status) => status.kind === kind && status.remainingMs > 0,
  );
}

/**
 * 施加状态效果：
 * - 增益类 Buff 时长按施法者 buffDurationMult 缩放并对齐 50ms；
 * - 同 id 状态按 refresh 策略处理：'replace' 覆盖清理旧副作用后重新挂载，
 *   'extend' 取较长剩余时长与总时长（用于眩晕刷新）；
 * - 限时护盾会立刻叠加到单位 shield，到期由 tickStatuses 同步清零。
 */
export function applyStatus(
  unit: ActionUnit,
  input: StatusInput,
  options: ApplyStatusOptions = {},
): StatusEffect {
  const durationMs = computeDurationMs(input, options);
  const id = input.id ?? input.kind;
  const refresh = options.refresh ?? 'replace';

  const index = unit.statuses.findIndex(
    (status) => status.id === id && status.remainingMs > 0,
  );

  if (index >= 0) {
    const existing = unit.statuses[index]!;
    if (refresh === 'extend') {
      const updated = {
        ...existing,
        remainingMs: Math.max(existing.remainingMs, durationMs),
        durationMs: Math.max(existing.durationMs, durationMs),
      } as StatusEffect;
      unit.statuses[index] = updated;
      return updated;
    }
    // replace：先移除旧实例并回收其副作用
    unit.statuses.splice(index, 1);
    cleanupRemovedStatus(unit, existing);
  }

  const status = buildStatus(input, durationMs, id);
  unit.statuses.push(status);
  onStatusAdded(unit, status);
  return status;
}

/**
 * 每 Tick（默认 50ms）递减所有 Buff/Debuff 剩余时长：
 * - 到期自动移除；
 * - 护盾到期同步清零对应护盾值；
 * - 无敌/格挡标记在对应状态全部到期后回落。
 */
export function tickStatuses(
  unit: ActionUnit,
  tickMs: number = BALANCE.time.tickMs,
): StatusTickResult {
  const step = Math.max(0, tickMs);
  const expired: StatusEffect[] = [];
  const survivors: StatusEffect[] = [];

  for (const status of unit.statuses) {
    const remaining = status.remainingMs - step;
    if (remaining <= 0) {
      expired.push(status);
    } else {
      status.remainingMs = remaining;
      survivors.push(status);
    }
  }

  unit.statuses = survivors;

  let shieldCleared = 0;
  for (const status of expired) {
    shieldCleared += cleanupRemovedStatus(unit, status);
  }

  return {
    expiredIds: expired.map((status) => status.id),
    shieldCleared,
  };
}

/** 构造“直接免疫”占位结果：原样返回传入 DR 状态，不写入连控链。 */
function directImmuneResolution(drState: DrState): CcResolution {
  return {
    appliedDurationMs: 0,
    multiplier: 0,
    immune: true,
    triggeredImmunity: false,
    priorCountInWindow: 0,
    nextState: drState,
  };
}

/**
 * 硬控与连控 DR 驱动：
 * - 单位处于 DEAD、invulnerable 或 unstoppable 霸体态：直接免疫且不写 DR 链；
 * - 否则串联 Slice 1 resolveHardCc 结算递减时长；
 * - 第 4 次触发 4000ms 霸体并清空 DR 链（自动挂载 unstoppable 状态）；
 * - 生效时刷新眩晕剩余时长（取较长者）；
 * - 命中 WINDUP 触发前摇打断；RECOVERY/ACTIVE 吃硬控直接切入 STUNNED，不回滚已触发的 ACTIVE。
 */
export function applyHardControl(
  unit: ActionUnit,
  input: HardControlInput,
): HardControlResult {
  const resist = input.statusResist ?? unit.derived.statusResist;
  const baseDurationMs = Math.max(0, input.baseDurationMs);

  // 终态 / 无敌 / 霸体：直接免疫且不写入 DR 链
  if (
    unit.hp <= 0 ||
    unit.actionState === 'DEAD' ||
    unit.invulnerable ||
    hasActiveStatus(unit, 'invulnerable') ||
    hasActiveStatus(unit, 'unstoppable')
  ) {
    return {
      cc: directImmuneResolution(unit.drState),
      appliedDurationMs: 0,
      immune: true,
      applied: false,
      triggeredImmunity: false,
      interrupt: null,
      stunRemainingMs: hasActiveStunStatus(unit) ? currentStunRemaining(unit) : 0,
    };
  }

  const cc = resolveHardCc(
    unit.drState,
    input.nowMs,
    baseDurationMs,
    resist,
  );
  unit.drState = cc.nextState;

  if (cc.triggeredImmunity) {
    applyStatus(
      unit,
      {
        kind: 'unstoppable',
        id: 'unstoppable',
        durationMs: BALANCE.dr.immunityDurationMs,
      },
      { refresh: 'extend' },
    );
    return {
      cc,
      appliedDurationMs: 0,
      immune: true,
      applied: false,
      triggeredImmunity: true,
      interrupt: null,
      stunRemainingMs: 0,
    };
  }

  if (cc.immune || cc.appliedDurationMs <= 0) {
    return {
      cc,
      appliedDurationMs: 0,
      immune: true,
      applied: false,
      triggeredImmunity: false,
      interrupt: null,
      stunRemainingMs: 0,
    };
  }

  // 生效：前摇施法被打断；其余非死亡态直接切入 STUNNED（不回滚已触发的 ACTIVE）
  let interrupt = null as HardControlResult['interrupt'];
  if (unit.actionState === 'WINDUP') {
    interrupt = interruptCast(unit);
  } else if (unit.actionState !== 'STUNNED') {
    unit.actionState = 'STUNNED';
    unit.currentCast = null;
  }

  // 挂载/刷新眩晕（剩余时长取较长者）
  const stunStatus = applyStatus(
    unit,
    {
      kind: 'stun',
      id: 'stun',
      durationMs: cc.appliedDurationMs,
    },
    { refresh: 'extend' },
  );

  return {
    cc,
    appliedDurationMs: cc.appliedDurationMs,
    immune: false,
    applied: true,
    triggeredImmunity: false,
    interrupt,
    stunRemainingMs: stunStatus.remainingMs,
  };
}

/** 当前是否存在生效中的眩晕状态。 */
function hasActiveStunStatus(unit: ActionUnit): boolean {
  return hasActiveStatus(unit, 'stun');
}

/** 取当前最长剩余眩晕时长。 */
function currentStunRemaining(unit: ActionUnit): number {
  let max = 0;
  for (const status of unit.statuses) {
    if (status.kind === 'stun' && status.remainingMs > max) {
      max = status.remainingMs;
    }
  }
  return max;
}

/**
 * 净化：清除所有可净化 Debuff 与硬控眩晕；
 * 若当前处于 STUNNED 且未死亡，恢复 IDLE 并清空施法上下文。
 */
export function cleanseDebuffs(unit: ActionUnit): CleanseResult {
  const removed: StatusEffect[] = [];
  const kept: StatusEffect[] = [];

  for (const status of unit.statuses) {
    const isDebuff = status.cleanseable || status.kind === 'stun';
    if (isDebuff) {
      removed.push(status);
    } else {
      kept.push(status);
    }
  }

  unit.statuses = kept;
  for (const status of removed) {
    cleanupRemovedStatus(unit, status);
  }

  let restoredIdle = false;
  if (unit.actionState === 'STUNNED' && unit.hp > 0) {
    unit.actionState = 'IDLE';
    unit.currentCast = null;
    restoredIdle = true;
  }

  return {
    removedIds: removed.map((status) => status.id),
    restoredIdle,
  };
}

/**
 * 500ms 心跳结算：仅在 tick > 0 && tick % 10 === 0 时执行。
 * 依次结算：
 * 1. 自然回血（按 0.5s 发放，吃死斗衰减与不可逆创伤上限）；
 * 2. 自然回能（按 0.5s 发放，钳位至 maxEnergy）；
 * 3. 生效中的 DoT（走 7 步管线、isSecondary: true 不吃钩子、吃死斗增伤、可致死）；
 * 4. 生效中的 HoT（吃死斗衰减与创伤上限；DoT 致死后本 Tick 不再结算）。
 */
export function stepHeartbeat(unit: ActionUnit, tick: number): HeartbeatResult {
  const heartbeatTicks = BALANCE.time.heartbeatTicks;
  const shouldTrigger = tick > 0 && tick % heartbeatTicks === 0;

  if (!shouldTrigger) {
    return {
      triggered: false,
      tick,
      suddenDeathDmgMult: 1,
      suddenDeathHealMult: 1,
      hpRegen: null,
      energyRegen: 0,
      dotResults: [],
      hotResults: [],
      energyAfter: unit.energy,
      died: false,
    };
  }

  const elapsedSec = tick * BALANCE.time.dtSec;
  const sudden = computeSuddenDeath(elapsedSec);
  const heartbeatSec = BALANCE.time.heartbeatMs / 1000;

  if (unit.hp <= 0 || unit.actionState === 'DEAD') {
    return {
      triggered: true,
      tick,
      suddenDeathDmgMult: sudden.suddenDeathDmgMult,
      suddenDeathHealMult: sudden.suddenDeathHealMult,
      hpRegen: null,
      energyRegen: 0,
      dotResults: [],
      hotResults: [],
      energyAfter: unit.energy,
      died: unit.actionState === 'DEAD',
    };
  }

  // 1. 自然回血（吃死斗衰减与创伤上限）
  const hpRegen = resolveHeal({
    target: unit,
    rawHeal: unit.derived.hpRegenPerSec * heartbeatSec,
    healShieldMult: 1,
    suddenDeathHealMult: sudden.suddenDeathHealMult,
  });

  // 2. 自然回能（钳位至 maxEnergy）
  const energyBefore = Math.max(0, unit.energy);
  const energyAfter = Math.min(
    unit.maxEnergy,
    energyBefore + unit.derived.energyRegenPerSec * heartbeatSec,
  );
  const energyRegen = Math.max(0, energyAfter - energyBefore);
  unit.energy = energyAfter;

  // 3. 激活中的 DoT（isSecondary: true，吃死斗增伤，可致死）
  const dotResults: DamageResult[] = [];
  let died = false;
  for (const status of unit.statuses) {
    if (died) break;
    if (status.kind !== 'dot' || status.remainingMs <= 0) continue;

    const result = resolveDamage({
      attacker: HEARTBEAT_DOT_ATTACKER,
      target: unit,
      prng: FIXED_HALF_PRNG,
      baseDmg: status.damagePerHeartbeat,
      scalingStat: 0,
      ratio: 0,
      school: status.school,
      dodgeable: false,
      elapsedSec,
      isSecondary: true,
    });
    dotResults.push(result);

    if (unit.hp <= 0) {
      died = true;
      unit.actionState = 'DEAD';
      unit.currentCast = null;
    }
  }

  // 4. 激活中的 HoT（吃死斗衰减与创伤上限；死亡后不再结算）
  const hotResults: HealResult[] = [];
  if (!died) {
    for (const status of unit.statuses) {
      if (status.kind !== 'hot' || status.remainingMs <= 0) continue;
      const heal = resolveHeal({
        target: unit,
        rawHeal: status.healPerHeartbeat,
        healShieldMult: 1,
        suddenDeathHealMult: sudden.suddenDeathHealMult,
      });
      hotResults.push(heal);
    }
  }

  return {
    triggered: true,
    tick,
    suddenDeathDmgMult: sudden.suddenDeathDmgMult,
    suddenDeathHealMult: sudden.suddenDeathHealMult,
    hpRegen,
    energyRegen,
    dotResults,
    hotResults,
    energyAfter: unit.energy,
    died,
  };
}
