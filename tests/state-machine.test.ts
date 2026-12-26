import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import {
  interruptCast,
  startCast,
  stepActionState,
} from '../src/core/action';
import { applyKnockback } from '../src/core/physics';
import { deriveStats, INITIAL_DR_STATE } from '../src/core/stats';
import {
  applyHardControl,
  applyStatus,
  cleanseDebuffs,
  hasActiveStatus,
  stepHeartbeat,
  tickStatuses,
} from '../src/core/status';
import type {
  ActionUnit,
  HardControlResult,
  SkillCastSpec,
  StatusEffect,
} from '../src/types/action';
import type { FiveStats } from '../src/types/combat';
import type { SpatialEntity } from '../src/types/spatial';

/** 测试用动作单位构造器：由五维推导填充默认字段，再按需覆写。 */
function makeActionUnit(
  five: FiveStats,
  overrides: Partial<ActionUnit> = {},
): ActionUnit {
  const derived = deriveStats(five);
  const base: ActionUnit = {
    id: 'unit',
    hp: derived.maxHp,
    maxHp: derived.maxHp,
    shield: 0,
    trauma: 0,
    energy: 0,
    pDef: 0,
    mDef: 0,
    shieldBreakMult: derived.shieldBreakMult,
    dodgeRate: derived.dodgeRate,
    critRate: derived.critRate,
    lifestealRate: 0,
    thornsRate: 0,
    healShieldMult: derived.healShieldMult,
    blocking: false,
    invulnerable: false,
    actionState: 'IDLE',
    currentCast: null,
    cooldowns: {},
    charges: {},
    gcdRemainingMs: 0,
    statuses: [],
    drState: INITIAL_DR_STATE,
    maxEnergy: BALANCE.action.defaultMaxEnergy,
    derived,
  };
  return { ...base, ...overrides };
}

function getStunStatus(unit: ActionUnit): StatusEffect | undefined {
  return unit.statuses.find(
    (status) => status.kind === 'stun' && status.remainingMs > 0,
  );
}

/** Golden Case C 守方法师：CON=15 / SPI=20（maxHp=875, mass=1.30, statusResist=20/120）。 */
const CASE_C_MAGE_STATS: FiveStats = {
  con: 15,
  str: 0,
  agi: 0,
  int: 0,
  spi: 20,
};

const FIGHTER_STATS: FiveStats = { con: 30, str: 25, agi: 20, int: 15, spi: 10 };

const SHIELD_BASH_SPEC: SkillCastSpec = {
  skillId: 'shield-bash',
  windupMs: 200,
  recoveryMs: 250,
  energyCost: 20,
  cooldownMs: 3000,
};

describe('Golden Case C 时间轴：盾击前摇/判定/后摇与撞墙眩晕解除', () => {
  it('Tick 0 启动 WINDUP -> Tick 4 ACTIVE 触发撞墙与 500ms 眩晕 -> Tick 9 斗士回 IDLE、Tick 14 法师解晕回 IDLE', () => {
    const fighter = makeActionUnit(FIGHTER_STATS, {
      id: 'fighter',
      energy: 100,
    });
    const mage = makeActionUnit(CASE_C_MAGE_STATS, {
      id: 'defender-mage',
      pDef: 25,
    });
    const mageSpatial: SpatialEntity = {
      id: 'defender-mage',
      x: 755,
      y: 250,
      radius: BALANCE.spatial.heroRadius,
      mass: mage.derived.mass,
      z: 0,
      vz: 0,
    };

    // Tick 0：启动「盾击」（前摇 200ms / 4 ticks，后摇 250ms / 5 ticks）
    const start = startCast(fighter, SHIELD_BASH_SPEC);
    expect(start.started).toBe(true);
    expect(start.activated).toBe(false);
    expect(fighter.actionState).toBe('WINDUP');
    expect(fighter.currentCast).toMatchObject({
      skillId: 'shield-bash',
      windupRemainingMs: 200,
      recoveryRemainingMs: 250,
      interrupted: false,
    });
    // 前摇期间不提前扣能量/进冷却
    expect(fighter.energy).toBe(100);
    expect(fighter.cooldowns['shield-bash'] ?? 0).toBe(0);

    let activationTick = -1;
    let stunAppliedTick = -1;

    for (let tick = 1; tick <= 20; tick++) {
      tickStatuses(fighter);
      tickStatuses(mage);

      const fighterStep = stepActionState(fighter);
      const mageStep = stepActionState(mage);

      if (fighterStep.activated) {
        activationTick = tick;
        expect(fighterStep.activatedSkillId).toBe('shield-bash');

        // 命中并触发撞墙（+x 方向 baseKb=65）
        const knockback = applyKnockback({
          entity: mageSpatial,
          target: mage,
          direction: { x: 1, y: 0 },
          baseKb: 65,
          arena: BALANCE.arena,
          nowMs: tick * BALANCE.time.tickMs,
          drState: mage.drState,
          statusResist: mage.derived.statusResist,
        });
        expect(knockback.wallSlam).toBe(true);

        // 撞墙眩晕 600ms 走 statusResist（20/120）与连控 DR -> 500ms
        const hardControl = applyHardControl(mage, {
          nowMs: tick * BALANCE.time.tickMs,
          baseDurationMs: BALANCE.arena.wallStunMs,
        });
        expect(hardControl.appliedDurationMs).toBe(500);
        expect(hardControl.applied).toBe(true);
        expect(hardControl.immune).toBe(false);
        stunAppliedTick = tick;
      }

      if (tick < 4) {
        expect(fighter.actionState).toBe('WINDUP');
      }

      if (tick === 4) {
        expect(fighter.actionState).toBe('ACTIVE');
        expect(activationTick).toBe(4);
        expect(stunAppliedTick).toBe(4);
        // 判定帧此刻扣除完整资源并进入完整 CD
        expect(fighter.energy).toBe(80);
        expect(fighter.cooldowns['shield-bash']).toBe(3000);
        // 法师撞墙：hp 875 - 56 = 819，trauma = 10
        expect(mage.hp).toBe(819);
        expect(mage.trauma).toBe(10);
        expect(mage.actionState).toBe('STUNNED');
        expect(getStunStatus(mage)?.remainingMs).toBe(500);
      }

      if (tick >= 5 && tick <= 8) {
        expect(fighter.actionState).toBe('RECOVERY');
      }

      if (tick === 9) {
        expect(fighter.actionState).toBe('IDLE');
        expect(fighter.currentCast).toBeNull();
      }
      if (tick > 9) {
        expect(fighter.actionState).toBe('IDLE');
      }

      if (tick >= 5 && tick <= 13) {
        expect(mage.actionState).toBe('STUNNED');
      }

      if (tick === 14) {
        expect(mage.actionState).toBe('IDLE');
        expect(mageStep.stunEnded).toBe(true);
        expect(getStunStatus(mage)).toBeUndefined();
      }
      if (tick >= 15) {
        expect(mage.actionState).toBe('IDLE');
      }
    }

    expect(activationTick).toBe(4);
    expect(stunAppliedTick).toBe(4);
  });
});

describe('前摇打断：读条大奶被硬控取消、50% 能量与 50%（对齐 50ms）冷却惩罚', () => {
  it('神官前摇 600ms 读条到 300ms 吃硬控：不触发治疗、扣 50% 能量、技能进 1300ms 冷却并转 STUNNED', () => {
    const priest = makeActionUnit(
      { con: 20, str: 0, agi: 0, int: 0, spi: 25 }, // statusResist = 25/125 = 0.2
      { id: 'priest', energy: 100 },
    );
    const bigHeal: SkillCastSpec = {
      skillId: 'big-heal',
      windupMs: 600,
      recoveryMs: 200,
      energyCost: 100,
      cooldownMs: 2550,
    };

    const start = startCast(priest, bigHeal);
    expect(start.started).toBe(true);
    expect(priest.actionState).toBe('WINDUP');
    expect(priest.currentCast?.windupRemainingMs).toBe(600);

    let activatedCount = 0;
    for (let tick = 1; tick <= 6; tick++) {
      tickStatuses(priest);
      const step = stepActionState(priest);
      if (step.activated) activatedCount += 1;
    }

    // 第 300ms（tick 6）：仍处于前摇，剩余 300ms
    expect(priest.actionState).toBe('WINDUP');
    expect(priest.currentCast?.windupRemainingMs).toBe(300);
    expect(activatedCount).toBe(0);
    expect(priest.energy).toBe(100);

    // 300ms 时吃 1000ms 基础硬控：resist 0.2 -> 800ms
    const hardControl = applyHardControl(priest, {
      nowMs: 6 * BALANCE.time.tickMs,
      baseDurationMs: 1000,
    });

    expect(hardControl.appliedDurationMs).toBe(800);
    expect(hardControl.applied).toBe(true);
    expect(hardControl.interrupt).not.toBeNull();
    expect(hardControl.interrupt?.interrupted).toBe(true);
    expect(hardControl.interrupt?.skillId).toBe('big-heal');
    expect(hardControl.interrupt?.energyPenalty).toBe(50);
    // 2550 * 0.5 = 1275 -> 对齐 50ms -> 1300
    expect(hardControl.interrupt?.cooldownPenaltyMs).toBe(1300);

    // 施法已取消：未触发治疗、扣 50% 能量、技能进入 1300ms 冷却、单位转入 STUNNED
    expect(priest.actionState).toBe('STUNNED');
    expect(priest.energy).toBe(50);
    expect(priest.cooldowns['big-heal']).toBe(1300);
    expect(priest.currentCast?.interrupted).toBe(true);
    expect(priest.currentCast?.windupRemainingMs).toBe(300);
    expect(getStunStatus(priest)?.remainingMs).toBe(800);
    expect(activatedCount).toBe(0);

    // 继续推进直到眩晕结束：全程不得再触发 ACTIVE（永不补发治疗）
    let stunEndedAtTick = -1;
    for (let tick = 7; tick <= 22; tick++) {
      tickStatuses(priest);
      const step = stepActionState(priest);
      if (step.activated) activatedCount += 1;
      if (tick === 21) {
        expect(priest.actionState).toBe('STUNNED');
      }
      if (tick === 22) {
        expect(step.stunEnded).toBe(true);
        stunEndedAtTick = tick;
      }
    }

    expect(activatedCount).toBe(0);
    expect(stunEndedAtTick).toBe(22);
    expect(priest.actionState).toBe('IDLE');
    expect(priest.currentCast).toBeNull();
  });

  it('对非 WINDUP 状态调用 interruptCast 不产生任何修改', () => {
    const unit = makeActionUnit(FIGHTER_STATS, { id: 'idle-unit', energy: 100 });
    const result = interruptCast(unit);
    expect(result.interrupted).toBe(false);
    expect(result.energyPenalty).toBe(0);
    expect(result.cooldownPenaltyMs).toBe(0);
    expect(unit.actionState).toBe('IDLE');
    expect(unit.energy).toBe(100);
  });
});

describe('逐 Tick 连控递减与霸体', () => {
  const SPI25_STATS: FiveStats = { con: 20, str: 0, agi: 0, int: 0, spi: 25 };

  it('8s 内连续 4 次 1000ms 眩晕（SPI=25）：800 -> 400 -> 200 -> 免疫并获 4000ms 霸体，霸体结束后第 5 次回到 800ms', () => {
    const unit = makeActionUnit(SPI25_STATS, { id: 'tank' });
    expect(unit.derived.statusResist).toBeCloseTo(0.2, 10);

    const results = new Map<number, HardControlResult>();
    const applyHit = (tick: number): HardControlResult => {
      const res = applyHardControl(unit, {
        nowMs: tick * BALANCE.time.tickMs,
        baseDurationMs: 1000,
      });
      results.set(tick, res);
      return res;
    };

    // 第 1 次（t = 0）：1000 * 0.8 * 1.0 = 800ms
    const first = applyHit(0);
    expect(first.appliedDurationMs).toBe(800);
    expect(first.cc.multiplier).toBe(1);
    expect(first.immune).toBe(false);
    expect(first.applied).toBe(true);
    expect(unit.actionState).toBe('STUNNED');
    expect(getStunStatus(unit)?.remainingMs).toBe(800);

    for (let tick = 1; tick <= 160; tick++) {
      tickStatuses(unit);
      stepActionState(unit);

      if (tick === 20) applyHit(20); // t = 1000ms
      if (tick === 40) applyHit(40); // t = 2000ms
      if (tick === 60) {
        const fourth = applyHit(60); // t = 3000ms
        expect(fourth.appliedDurationMs).toBe(0);
        expect(fourth.immune).toBe(true);
        expect(fourth.applied).toBe(false);
        expect(fourth.triggeredImmunity).toBe(true);
        expect(fourth.cc.priorCountInWindow).toBe(3);
        expect(unit.drState.applied).toEqual([]);
        expect(unit.drState.immunityUntilMs).toBe(7000);
        // 自动挂载 4000ms 霸体
        const unstoppable = unit.statuses.find(
          (status) => status.kind === 'unstoppable',
        );
        expect(unstoppable).toBeDefined();
        expect(unstoppable?.remainingMs).toBe(4000);
        expect(hasActiveStatus(unit, 'unstoppable')).toBe(true);
      }
      if (tick === 100) {
        // 霸体期（t = 5000ms）直接免疫且不写连控 DR 链
        const during = applyHit(100);
        expect(during.immune).toBe(true);
        expect(during.applied).toBe(false);
        expect(during.triggeredImmunity).toBe(false);
        expect(during.appliedDurationMs).toBe(0);
        expect(during.cc.nextState).toBe(unit.drState);
        expect(unit.drState.applied).toEqual([]);
        expect(unit.drState.immunityUntilMs).toBe(7000);
        expect(getStunStatus(unit)).toBeUndefined();
      }
      if (tick === 140) {
        // 霸体在 t = 7000ms 到期，连控链已清空：第 5 次重新按 100% 计算 -> 800ms
        const fifth = applyHit(140);
        expect(fifth.appliedDurationMs).toBe(800);
        expect(fifth.cc.multiplier).toBe(1);
        expect(fifth.immune).toBe(false);
        expect(fifth.applied).toBe(true);
        expect(fifth.cc.priorCountInWindow).toBe(0);
        expect(fifth.stunRemainingMs).toBe(800);
      }
    }

    expect(results.get(20)?.appliedDurationMs).toBe(400);
    expect(results.get(20)?.cc.multiplier).toBe(0.5);
    expect(results.get(40)?.appliedDurationMs).toBe(200);
    expect(results.get(40)?.cc.multiplier).toBe(0.25);
    expect(results.get(60)?.triggeredImmunity).toBe(true);
    expect(results.get(100)?.immune).toBe(true);
    expect(results.get(140)?.appliedDurationMs).toBe(800);
  });

  it('眩晕刷新取较长者：已剩 750ms 时再吃 400ms 眩晕仍保留 750ms', () => {
    const unit = makeActionUnit(SPI25_STATS, { id: 'refresh' });

    const first = applyHardControl(unit, {
      nowMs: 0,
      baseDurationMs: 1000,
    });
    expect(first.appliedDurationMs).toBe(800);

    // 推进 1 tick（50ms）：800 -> 750
    tickStatuses(unit);
    expect(getStunStatus(unit)?.remainingMs).toBe(750);

    const second = applyHardControl(unit, {
      nowMs: 50,
      baseDurationMs: 1000,
    });
    // 第 2 次连控 400ms < 当前剩余 750ms -> 取较长者
    expect(second.appliedDurationMs).toBe(400);
    expect(second.stunRemainingMs).toBe(750);
    expect(getStunStatus(unit)?.remainingMs).toBe(750);
    expect(unit.actionState).toBe('STUNNED');
  });

  it('DEAD 与 invulnerable 直接免疫硬控且不写入 DR 链', () => {
    // invulnerable 状态
    const invulnerable = makeActionUnit(SPI25_STATS, { id: 'invuln' });
    applyStatus(invulnerable, { kind: 'invulnerable', durationMs: 1000 });
    expect(invulnerable.invulnerable).toBe(true);

    const invulnHit = applyHardControl(invulnerable, {
      nowMs: 0,
      baseDurationMs: 1000,
    });
    expect(invulnHit.immune).toBe(true);
    expect(invulnHit.applied).toBe(false);
    expect(invulnHit.appliedDurationMs).toBe(0);
    expect(invulnerable.drState).toBe(INITIAL_DR_STATE);
    expect(invulnerable.drState.applied).toEqual([]);
    expect(invulnerable.actionState).toBe('IDLE');
    expect(getStunStatus(invulnerable)).toBeUndefined();

    // DEAD 单位
    const dead = makeActionUnit(SPI25_STATS, {
      id: 'dead',
      hp: 0,
      actionState: 'DEAD',
    });
    const deadHit = applyHardControl(dead, {
      nowMs: 0,
      baseDurationMs: 1000,
    });
    expect(deadHit.immune).toBe(true);
    expect(deadHit.applied).toBe(false);
    expect(deadHit.appliedDurationMs).toBe(0);
    expect(dead.drState).toBe(INITIAL_DR_STATE);
    expect(dead.actionState).toBe('DEAD');
  });
});

describe('500ms 心跳与 30s 死斗疲劳', () => {
  const CON25_SPI25: FiveStats = { con: 25, str: 0, agi: 0, int: 0, spi: 25 };
  const CON40_SPI25: FiveStats = { con: 40, str: 0, agi: 0, int: 0, spi: 25 };

  it('前 9 个 Tick 不触发心跳；第 10 Tick 精确结算自然回血/回能/DoT/HoT', () => {
    const unit = makeActionUnit(CON25_SPI25, {
      id: 'heartbeat',
      hp: 900,
      energy: 80,
    });
    // derived: maxHp 1125, hpRegenPerSec 10, energyRegenPerSec 18
    expect(unit.derived.hpRegenPerSec).toBeCloseTo(10, 10);
    expect(unit.derived.energyRegenPerSec).toBeCloseTo(18, 10);

    applyStatus(unit, {
      kind: 'dot',
      id: 'dot',
      durationMs: 5000,
      damagePerHeartbeat: 20,
      school: 'true',
    });
    applyStatus(unit, {
      kind: 'hot',
      id: 'hot',
      durationMs: 5000,
      healPerHeartbeat: 30,
    });

    for (let tick = 1; tick <= 9; tick++) {
      const res = stepHeartbeat(unit, tick);
      expect(res.triggered).toBe(false);
      expect(res.hpRegen).toBeNull();
      expect(res.dotResults).toEqual([]);
      expect(res.hotResults).toEqual([]);
      expect(unit.hp).toBe(900);
      expect(unit.energy).toBe(80);
    }

    const res = stepHeartbeat(unit, 10);
    expect(res.triggered).toBe(true);
    expect(res.suddenDeathDmgMult).toBeCloseTo(1, 10);
    expect(res.suddenDeathHealMult).toBeCloseTo(1, 10);

    // 自然回血：10/s * 0.5s = 5 -> hp 905
    expect(res.hpRegen?.requestedHeal).toBe(5);
    expect(res.hpRegen?.actualHeal).toBe(5);
    expect(res.hpRegen?.hpAfter).toBe(905);

    // 自然回能：18/s * 0.5s = 9 -> energy 89
    expect(res.energyRegen).toBe(9);
    expect(res.energyAfter).toBe(89);
    expect(unit.energy).toBe(89);

    // DoT：20 真伤（isSecondary 不触发涨怒/吸血/反伤），致伤 20 -> 创伤 round(3.6) = 4
    expect(res.dotResults).toHaveLength(1);
    const dot = res.dotResults[0]!;
    expect(dot.actualHpLoss).toBe(20);
    expect(dot.traumaAdd).toBe(4);
    expect(dot.effectiveMaxHp).toBe(1121);
    expect(dot.hooks.rageGain).toBe(0);
    expect(dot.suddenDeathDmgMult).toBeCloseTo(1, 10);

    // HoT：30 治疗 -> hp 885 + 30 = 915
    expect(res.hotResults).toHaveLength(1);
    const hot = res.hotResults[0]!;
    expect(hot.requestedHeal).toBe(30);
    expect(hot.actualHeal).toBe(30);
    expect(hot.hpAfter).toBe(915);

    expect(unit.hp).toBe(915);
    expect(unit.trauma).toBe(4);
    expect(unit.actionState).toBe('IDLE');
    expect(res.died).toBe(false);
  });

  it('30s 死斗（tick 600）：回血与 HoT 乘 0.75，DoT 乘 1.3，且治疗不突破创伤血上限', () => {
    const unit = makeActionUnit(CON40_SPI25, {
      id: 'late',
      hp: 1050,
      trauma: 400, // effectiveMaxHp = 1500 - 400 = 1100
      energy: 50,
    });
    // derived: maxHp 1500, hpRegenPerSec 16, energyRegenPerSec 18
    applyStatus(unit, {
      kind: 'dot',
      id: 'dot',
      durationMs: 60000,
      damagePerHeartbeat: 20,
      school: 'true',
    });
    applyStatus(unit, {
      kind: 'hot',
      id: 'hot',
      durationMs: 60000,
      healPerHeartbeat: 200,
    });

    const res = stepHeartbeat(unit, 600);
    expect(res.triggered).toBe(true);
    expect(res.suddenDeathDmgMult).toBeCloseTo(1.3, 10);
    expect(res.suddenDeathHealMult).toBeCloseTo(0.75, 10);

    // 自然回血：16/s * 0.5s = 8，死斗衰减 * 0.75 = 6 -> hp 1056
    expect(res.hpRegen?.requestedHeal).toBe(6);
    expect(res.hpRegen?.actualHeal).toBe(6);
    expect(res.hpRegen?.hpAfter).toBe(1056);

    // 自然回能：9 -> 59
    expect(res.energyRegen).toBe(9);
    expect(unit.energy).toBe(59);

    // DoT：20 * 1.3 = 26 真伤 -> hp 1030；创伤 round(26 * 0.18) = 5 -> trauma 405
    // effectiveMaxHp = 1500 - 405 = 1095
    expect(res.dotResults).toHaveLength(1);
    const dot = res.dotResults[0]!;
    expect(dot.suddenDeathDmgMult).toBeCloseTo(1.3, 10);
    expect(dot.postMitDmg).toBeCloseTo(26, 10);
    expect(dot.actualHpLoss).toBe(26);
    expect(dot.traumaAdd).toBe(5);
    expect(dot.effectiveMaxHp).toBe(1095);
    expect(unit.trauma).toBe(405);

    // HoT：200 * 0.75 = 150 理论治疗；可用空间 = 1095 - 1030 = 65 -> 实际 65，恰好到上限
    expect(res.hotResults).toHaveLength(1);
    const hot = res.hotResults[0]!;
    expect(hot.requestedHeal).toBe(150);
    expect(hot.actualHeal).toBe(65);
    expect(hot.blockedByCap).toBe(85);
    expect(hot.effectiveMaxHp).toBe(1095);
    expect(hot.hpAfter).toBe(1095);
    expect(unit.hp).toBe(1095);
    expect(unit.hp).toBeLessThanOrEqual(unit.maxHp - unit.trauma);
  });

  it('DoT 致死立刻切入 DEAD（本心跳不再结算 HoT，后续心跳不复活）', () => {
    const unit = makeActionUnit(CON25_SPI25, {
      id: 'doomed',
      hp: 10,
      energy: 0,
    });
    applyStatus(unit, {
      kind: 'dot',
      id: 'dot',
      durationMs: 5000,
      damagePerHeartbeat: 20,
      school: 'true',
    });
    applyStatus(unit, {
      kind: 'hot',
      id: 'hot',
      durationMs: 5000,
      healPerHeartbeat: 100,
    });

    const res = stepHeartbeat(unit, 10);
    expect(res.triggered).toBe(true);
    // 回血 5 -> hp 15；DoT 20 仅能造成 15 点实际伤害 -> hp 0，创伤 round(15 * 0.18) = 3
    expect(res.hpRegen?.actualHeal).toBe(5);
    expect(res.dotResults).toHaveLength(1);
    expect(res.dotResults[0]?.actualHpLoss).toBe(15);
    expect(res.dotResults[0]?.killed).toBe(true);
    expect(res.dotResults[0]?.traumaAdd).toBe(3);

    expect(res.died).toBe(true);
    expect(res.hotResults).toEqual([]);
    expect(unit.hp).toBe(0);
    expect(unit.actionState).toBe('DEAD');

    // 死亡后再次心跳：不复活、不治疗
    const after = stepHeartbeat(unit, 20);
    expect(after.triggered).toBe(true);
    expect(after.died).toBe(true);
    expect(after.hpRegen).toBeNull();
    expect(after.hotResults).toEqual([]);
    expect(unit.hp).toBe(0);
    expect(unit.actionState).toBe('DEAD');
  });

  it('状态时长：增益 Buff 按施法者 buffDurationMult 缩放并对齐 50ms，护盾到期同步清零盾值', () => {
    const unit = makeActionUnit(CON25_SPI25, { id: 'buffer' });
    // SPI=25 -> buffDurationMult = 1 + 0.125 = 1.125
    expect(unit.derived.buffDurationMult).toBeCloseTo(1.125, 10);

    // 护盾（Buff）：2000 * 1.125 = 2250ms，对齐 50ms 后仍为 2250
    const shield = applyStatus(
      unit,
      { kind: 'shield', id: 'shield', durationMs: 2000, shieldAmount: 300 },
      { casterBuffDurationMult: unit.derived.buffDurationMult },
    );
    expect(shield.durationMs).toBe(2250);
    expect(shield.remainingMs).toBe(2250);
    expect(unit.shield).toBe(300);

    // DoT（Debuff）不受 buffDurationMult 缩放
    const dot = applyStatus(
      unit,
      { kind: 'dot', id: 'dot', durationMs: 2000, damagePerHeartbeat: 5 },
      { casterBuffDurationMult: unit.derived.buffDurationMult },
    );
    expect(dot.durationMs).toBe(2000);

    // 属性修正 Buff：1000 * 1.125 = 1125 -> 对齐 50ms -> 1150
    const statMod = applyStatus(
      unit,
      {
        kind: 'statMod',
        id: 'statMod',
        durationMs: 1000,
        buff: true,
        modifiers: [{ stat: 'physAtk', mult: 1.1 }],
      },
      { casterBuffDurationMult: unit.derived.buffDurationMult },
    );
    expect(statMod.durationMs).toBe(1150);

    const expiredAll: string[] = [];
    let shieldClearedAtTick = -1;
    let shieldClearedAmount = 0;

    for (let tick = 1; tick <= 45; tick++) {
      const tickRes = tickStatuses(unit);
      expiredAll.push(...tickRes.expiredIds);
      if (tickRes.expiredIds.includes('shield')) {
        shieldClearedAtTick = tick;
        shieldClearedAmount = tickRes.shieldCleared;
      }
      if (tick === 23) {
        expect(expiredAll).toContain('statMod');
      }
      if (tick === 40) {
        expect(expiredAll).toContain('dot');
      }
      if (tick === 44) {
        expect(unit.shield).toBe(300);
        expect(hasActiveStatus(unit, 'shield')).toBe(true);
      }
    }

    // 护盾在 2250ms（第 45 Tick）到期并同步清零 300 点盾值
    expect(shieldClearedAtTick).toBe(45);
    expect(shieldClearedAmount).toBe(300);
    expect(unit.shield).toBe(0);
    expect(hasActiveStatus(unit, 'shield')).toBe(false);
    expect(unit.statuses).toEqual([]);
  });
});

describe('净化：移除可净化 Debuff 与硬控眩晕', () => {
  it('对 STUNNED 且挂 DoT 的单位执行 cleanseDebuffs：立刻移除眩晕与 DoT 并恢复 IDLE，保留增益护盾', () => {
    const unit = makeActionUnit(
      { con: 20, str: 0, agi: 0, int: 0, spi: 0 },
      { id: 'healer', energy: 100 },
    );

    const hardControl = applyHardControl(unit, {
      nowMs: 0,
      baseDurationMs: 1000,
    });
    expect(hardControl.appliedDurationMs).toBe(1000);
    expect(unit.actionState).toBe('STUNNED');

    applyStatus(unit, {
      kind: 'dot',
      id: 'dot',
      durationMs: 3000,
      damagePerHeartbeat: 15,
      school: 'magic',
    });
    applyStatus(unit, {
      kind: 'shield',
      id: 'shield',
      durationMs: 3000,
      shieldAmount: 100,
    });

    expect(unit.statuses).toHaveLength(3);
    expect(unit.shield).toBe(100);

    const cleanse = cleanseDebuffs(unit);

    expect(cleanse.restoredIdle).toBe(true);
    expect(cleanse.removedIds).toEqual(
      expect.arrayContaining(['stun', 'dot']),
    );
    expect(cleanse.removedIds).not.toContain('shield');

    expect(unit.actionState).toBe('IDLE');
    expect(unit.currentCast).toBeNull();
    expect(hasActiveStatus(unit, 'stun')).toBe(false);
    expect(hasActiveStatus(unit, 'dot')).toBe(false);
    expect(hasActiveStatus(unit, 'shield')).toBe(true);
    expect(unit.statuses).toHaveLength(1);
    expect(unit.statuses[0]?.kind).toBe('shield');
    expect(unit.shield).toBe(100);
  });

  it('DEAD 单位净化不恢复 IDLE（仅移除可净化 Debuff 与眩晕）', () => {
    const dead = makeActionUnit(
      { con: 20, str: 0, agi: 0, int: 0, spi: 0 },
      { id: 'dead', hp: 0, actionState: 'DEAD' },
    );
    applyStatus(dead, { kind: 'dot', id: 'dot', durationMs: 2000, damagePerHeartbeat: 10 });
    applyStatus(dead, { kind: 'stun', id: 'stun', durationMs: 1000 });

    const cleanse = cleanseDebuffs(dead);
    expect(cleanse.restoredIdle).toBe(false);
    expect(cleanse.removedIds).toEqual(expect.arrayContaining(['dot', 'stun']));
    expect(dead.actionState).toBe('DEAD');
    expect(dead.statuses).toEqual([]);
  });

  it('净化后 DoT 不再在心跳中造成伤害', () => {
    const unit = makeActionUnit(
      { con: 25, str: 0, agi: 0, int: 0, spi: 25 },
      { id: 'cleansed', hp: 500, energy: 0 },
    );
    applyStatus(unit, {
      kind: 'dot',
      id: 'dot',
      durationMs: 5000,
      damagePerHeartbeat: 50,
      school: 'true',
    });
    cleanseDebuffs(unit);

    const res = stepHeartbeat(unit, 10);
    expect(res.triggered).toBe(true);
    expect(res.dotResults).toEqual([]);
    // 仅自然回血 5：500 -> 505
    expect(unit.hp).toBe(505);
  });
});
