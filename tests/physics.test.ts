import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import {
  AIRBORNE_PASS_Z,
  applyKnockback,
  clampToArena,
  resolveSoftSeparation,
  stepVerticalPhysics,
} from '../src/core/physics';
import { deriveStats, INITIAL_DR_STATE } from '../src/core/stats';
import type { CombatantSlice, FiveStats } from '../src/types/combat';
import type {
  ArenaConfig,
  KnockbackResult,
  SpatialEntity,
  Vec2,
  VerticalStepResult,
  WallSlamResult,
} from '../src/types/spatial';

const ARENA: ArenaConfig = BALANCE.arena;

/** 测试用战斗单位切片构造器（与 golden.test.ts 保持同构）。 */
function makeCombatant(
  five: FiveStats,
  overrides: Partial<CombatantSlice> = {},
): CombatantSlice {
  const derived = deriveStats(five);
  const base: CombatantSlice = {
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
  };
  return { ...base, ...overrides };
}

function makeEntity(
  overrides: Partial<SpatialEntity> & Pick<SpatialEntity, 'id'>,
): SpatialEntity {
  return {
    x: 0,
    y: 0,
    radius: BALANCE.spatial.heroRadius,
    mass: 1,
    z: 0,
    vz: 0,
    ...overrides,
  };
}

function requireSlam(result: KnockbackResult): WallSlamResult {
  if (result.wallSlamResult === null) {
    throw new Error('expected wall slam result');
  }
  return result.wallSlamResult;
}

function expectNoNaN(entity: SpatialEntity): void {
  expect(Number.isFinite(entity.x)).toBe(true);
  expect(Number.isFinite(entity.y)).toBe(true);
  expect(Number.isFinite(entity.z)).toBe(true);
  expect(Number.isFinite(entity.vz)).toBe(true);
}

/** Golden Case C 守方法师：CON=15 (maxHp=875, mass=1.30) / SPI=20 (statusResist=20/120)。 */
const CASE_C_MAGE_STATS: FiveStats = {
  con: 15,
  str: 0,
  agi: 0,
  int: 0,
  spi: 20,
};

describe('Golden Case C：空间与撞墙部分', () => {
  it('守方法师在 (755, 250) 受 +x 方向 baseKb=65 击退：钳位 (780, 250)、撞墙 56 伤害、500ms 眩晕', () => {
    const derived = deriveStats(CASE_C_MAGE_STATS);
    expect(derived.maxHp).toBe(875);
    expect(derived.mass).toBeCloseTo(1.3, 10);
    expect(derived.statusResist).toBeCloseTo(20 / 120, 10);

    const target = makeCombatant(CASE_C_MAGE_STATS, { pDef: 25 });
    const mage = makeEntity({
      id: 'defender-mage',
      x: 755,
      y: 250,
      radius: 20,
      mass: derived.mass,
    });

    const result = applyKnockback({
      entity: mage,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 65,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: derived.statusResist,
    });

    // actualKb = 65 / 1.30 = 50；755 + 50 = 805 > 800 - 20 = 780
    expect(result.actualKb).toBeCloseTo(50, 10);
    expect(result.from).toEqual({ x: 755, y: 250 });
    expect(result.wallSlam).toBe(true);
    expect(result.to.x).toBeCloseTo(780, 10);
    expect(result.to.y).toBe(250);
    expect(mage.x).toBe(780);
    expect(mage.y).toBe(250);
    // 分段步进：765 -> 775 -> 785(钳位 780)，第 3 步触发碰撞即停
    expect(result.steps).toBe(3);

    const slam = requireSlam(result);
    expect(slam.impact.kind).toBe('boundary');
    expect(slam.impact.pillarIndex).toBeNull();
    expect(slam.impact.x).toBe(780);
    expect(slam.impact.y).toBe(250);

    // 撞墙伤害：raw = 8% * 875 = 70，pDef=25 -> mitigation = 100/125 = 0.8 -> 56（无盾）
    expect(slam.damage.dodged).toBe(false);
    expect(slam.damage.invulnerable).toBe(false);
    expect(slam.damage.hitType).toBe('normal');
    expect(slam.damage.variance).toBeCloseTo(1, 10);
    expect(slam.damage.rawDamage).toBeCloseTo(70, 10);
    expect(slam.damage.mitigation).toBeCloseTo(0.8, 10);
    expect(slam.damage.postMitDmg).toBeCloseTo(56, 10);
    expect(slam.damage.shieldLoss).toBe(0);
    expect(slam.damage.hpLoss).toBe(56);
    expect(slam.damage.actualHpLoss).toBe(56);
    expect(slam.damage.traumaAdd).toBe(10); // round(56 * 0.18) = round(10.08)
    expect(slam.damage.effectiveMaxHp).toBe(865);
    expect(slam.damage.killed).toBe(false);

    // 原地更新：hp = 875 - 56 = 819，trauma = 10
    expect(target.hp).toBe(819);
    expect(target.trauma).toBe(10);

    // isSecondary: true 不触发任何钩子（无吸血/反伤/涨怒）
    expect(slam.damage.hooks).toEqual({
      lifestealAmount: 0,
      lifestealActual: 0,
      thornsAmount: 0,
      thornsShieldAbsorb: 0,
      thornsActualHpLoss: 0,
      thornsTraumaAdd: 0,
      rageGain: 0,
    });
    expect(target.energy).toBe(0);

    // 撞墙眩晕：600 * (1 - 20/120) = 500ms = 10 ticks
    expect(slam.cc.appliedDurationMs).toBe(500);
    expect(slam.cc.appliedDurationMs / BALANCE.time.tickMs).toBe(10);
    expect(slam.cc.multiplier).toBe(1);
    expect(slam.cc.immune).toBe(false);
    expect(slam.cc.triggeredImmunity).toBe(false);
    expect(slam.cc.priorCountInWindow).toBe(0);
    expect(slam.cc.nextState.applied).toEqual([
      { atMs: 0, durationMs: 500 },
    ]);
  });

  it('撞墙伤害护盾 1:1 吸收不吃破盾倍率、不受格挡/暴击/浮动影响，溢出扣血转 18% 创伤', () => {
    const target = makeCombatant(
      { con: 20, str: 0, agi: 0, int: 0, spi: 0 }, // maxHp = 1000
      { pDef: 25, shield: 100, blocking: true },
    );
    const entity = makeEntity({ id: 'shielded', x: 775, y: 250, mass: 1 });

    const result = applyKnockback({
      entity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 10,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });

    expect(result.wallSlam).toBe(true);
    expect(result.steps).toBe(1);
    const slam = requireSlam(result);
    // raw = 8% * 1000 = 80；pDef 25 -> 64；格挡被屏蔽 -> blockMult = 1
    expect(slam.damage.blockMult).toBe(1);
    expect(slam.damage.hitType).toBe('normal');
    expect(slam.damage.variance).toBeCloseTo(1, 10);
    expect(slam.damage.rawDamage).toBeCloseTo(80, 10);
    expect(slam.damage.postMitDmg).toBeCloseTo(64, 10);
    // 护盾 100 按 1:1 吸收 64（不吃破盾倍率）-> 剩余 36，不扣血不转化创伤
    expect(slam.damage.shieldLoss).toBe(64);
    expect(slam.damage.hpLoss).toBe(0);
    expect(target.shield).toBe(36);
    expect(target.hp).toBe(1000);
    expect(target.trauma).toBe(0);
    // 结算后 blocking 原样恢复
    expect(target.blocking).toBe(true);

    // 护盾不足以吸收时：溢出 64 - 40 = 24 扣血，创伤 round(24 * 0.18) = 4
    const weakShieldTarget = makeCombatant(
      { con: 20, str: 0, agi: 0, int: 0, spi: 0 },
      { pDef: 25, shield: 40 },
    );
    const entity2 = makeEntity({ id: 'shielded-2', x: 775, y: 250, mass: 1 });
    const result2 = applyKnockback({
      entity: entity2,
      target: weakShieldTarget,
      direction: { x: 1, y: 0 },
      baseKb: 10,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });
    const slam2 = requireSlam(result2);
    expect(slam2.damage.shieldLoss).toBe(40);
    expect(slam2.damage.hpLoss).toBe(24);
    expect(weakShieldTarget.shield).toBe(0);
    expect(weakShieldTarget.hp).toBe(976);
    expect(weakShieldTarget.trauma).toBe(4);
  });

  it('撞墙眩晕走连控 DR：8s 内连续撞墙 600 -> 300 -> 150 -> 0（触发 4s 霸体）', () => {
    const target = makeCombatant(CASE_C_MAGE_STATS); // maxHp = 875
    const expected = [600, 300, 150, 0];
    let drState = INITIAL_DR_STATE;

    for (let i = 0; i < 4; i++) {
      const entity = makeEntity({ id: `slam-${i}`, x: 775, y: 250, mass: 1 });
      const result = applyKnockback({
        entity,
        target,
        direction: { x: 1, y: 0 },
        baseKb: 10,
        arena: ARENA,
        nowMs: i * 1000,
        drState,
        statusResist: 0,
      });
      const slam = requireSlam(result);
      expect(slam.cc.appliedDurationMs).toBe(expected[i]);
      if (i < 3) {
        expect(slam.cc.immune).toBe(false);
        expect(slam.cc.triggeredImmunity).toBe(false);
      } else {
        expect(slam.cc.immune).toBe(true);
        expect(slam.cc.triggeredImmunity).toBe(true);
        expect(slam.cc.nextState.immunityUntilMs).toBe(7000);
      }
      drState = slam.cc.nextState;
    }
  });

  it('无敌单位撞墙免伤免晕且不污染连控链；30s 死斗下撞墙伤害乘以 1.30', () => {
    // —— 场景 A：无敌单位撞墙 ——
    const target = makeCombatant(CASE_C_MAGE_STATS, {
      pDef: 25,
      shield: 100,
    });

    // 第 1 次普通撞墙（t = 0，elapsedSec 缺省 → 死斗倍率 1）：进入连控链第 1 条
    const firstEntity = makeEntity({ id: 'first', x: 775, y: 250 });
    const first = applyKnockback({
      entity: firstEntity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 10,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });
    const firstSlam = requireSlam(first);
    expect(firstSlam.damage.suddenDeathDmgMult).toBe(1);
    expect(firstSlam.cc.appliedDurationMs).toBe(600);
    expect(firstSlam.cc.nextState.applied).toEqual([
      { atMs: 0, durationMs: 600 },
    ]);
    const drAfterFirst = firstSlam.cc.nextState;

    // 第 2 次（t = 1000）：目标无敌 → 免伤免晕，且直接跳过 resolveHardCc
    const hpBefore = target.hp;
    const shieldBefore = target.shield;
    const traumaBefore = target.trauma;
    target.invulnerable = true;
    const invulnEntity = makeEntity({ id: 'invuln', x: 775, y: 250 });
    const invuln = applyKnockback({
      entity: invulnEntity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 10,
      arena: ARENA,
      nowMs: 1000,
      drState: drAfterFirst,
      statusResist: 0,
    });
    expect(invuln.wallSlam).toBe(true);
    const invulnSlam = requireSlam(invuln);
    expect(invulnSlam.damage.invulnerable).toBe(true);
    expect(invulnSlam.damage.dodged).toBe(false);
    expect(invulnSlam.damage.hpLoss).toBe(0);
    expect(invulnSlam.damage.actualHpLoss).toBe(0);
    expect(target.hp).toBe(hpBefore);
    expect(target.shield).toBe(shieldBefore);
    expect(target.trauma).toBe(traumaBefore);
    expect(target.energy).toBe(0);

    // 眩晕免疫且未消费连控链：nextState 原样返回传入 drState
    expect(invulnSlam.cc.appliedDurationMs).toBe(0);
    expect(invulnSlam.cc.multiplier).toBe(0);
    expect(invulnSlam.cc.immune).toBe(true);
    expect(invulnSlam.cc.triggeredImmunity).toBe(false);
    expect(invulnSlam.cc.nextState).toBe(drAfterFirst);
    expect(invulnSlam.cc.nextState.applied).toEqual([
      { atMs: 0, durationMs: 600 },
    ]);

    // 第 3 次（t = 2000）：取消无敌后仍是连控链第 2 次（50% → 300ms）
    target.invulnerable = false;
    const thirdEntity = makeEntity({ id: 'third', x: 775, y: 250 });
    const third = applyKnockback({
      entity: thirdEntity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 10,
      arena: ARENA,
      nowMs: 2000,
      drState: invulnSlam.cc.nextState,
      statusResist: 0,
    });
    const thirdSlam = requireSlam(third);
    expect(thirdSlam.cc.appliedDurationMs).toBe(300);
    expect(thirdSlam.cc.multiplier).toBe(0.5);
    expect(thirdSlam.cc.priorCountInWindow).toBe(1);
    expect(thirdSlam.cc.immune).toBe(false);

    // —— 场景 B：30s 死斗下撞墙伤害 ×1.30 ——
    const deathmatchTarget = makeCombatant(CASE_C_MAGE_STATS, { pDef: 25 });
    const deathmatchEntity = makeEntity({ id: 'late', x: 775, y: 250 });
    const late = applyKnockback({
      entity: deathmatchEntity,
      target: deathmatchTarget,
      direction: { x: 1, y: 0 },
      baseKb: 10,
      arena: ARENA,
      elapsedSec: 30,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });
    const lateSlam = requireSlam(late);
    // overtime = 30 - 25 = 5 → suddenDeathDmgMult = 1 + 5 * 0.06 = 1.3
    // raw = 70 -> preMit = 70 * 1.3 = 91 -> postMit = 91 * 0.8 = 72.8 -> hpLoss = round(72.8) = 73
    expect(lateSlam.damage.suddenDeathDmgMult).toBeCloseTo(1.3, 10);
    expect(lateSlam.damage.rawDamage).toBeCloseTo(70, 10);
    expect(lateSlam.damage.variance).toBeCloseTo(1, 10);
    expect(lateSlam.damage.hitType).toBe('normal');
    expect(lateSlam.damage.preMitDmg).toBeCloseTo(91, 10);
    expect(lateSlam.damage.mitigation).toBeCloseTo(0.8, 10);
    expect(lateSlam.damage.postMitDmg).toBeCloseTo(72.8, 10);
    expect(lateSlam.damage.hpLoss).toBe(73);
    expect(deathmatchTarget.hp).toBe(802); // 875 - 73
    expect(deathmatchTarget.trauma).toBe(13); // round(73 * 0.18) = round(13.14)
    expect(lateSlam.damage.effectiveMaxHp).toBe(862);
    expect(lateSlam.cc.appliedDurationMs).toBe(600);
  });
});

describe('石柱撞墙与防隧穿', () => {
  it('120px 高额击退直指 (540, 250) r=30 石柱：停在石柱外侧 (490, 250) 并触发 wallSlam', () => {
    const target = makeCombatant(CASE_C_MAGE_STATS, { pDef: 0 });
    const entity = makeEntity({
      id: 'rammed',
      x: 430,
      y: 250,
      radius: 20,
      mass: 1,
    });

    const result = applyKnockback({
      entity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 120,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });

    expect(result.actualKb).toBeCloseTo(120, 10);
    expect(result.wallSlam).toBe(true);
    // 接触距离 = 半径 30 + 实体半径 20 = 50 -> 从左侧停在 540 - 50 = 490
    expect(entity.x).toBeCloseTo(490, 10);
    expect(entity.y).toBe(250);
    expect(entity.x).toBeLessThan(540);
    expect(entity.x + entity.radius).toBeCloseTo(510, 10);
    expect(result.to.x).toBeCloseTo(490, 10);

    const slam = requireSlam(result);
    expect(slam.impact.kind).toBe('pillar');
    expect(slam.impact.pillarIndex).toBe(1);
    expect(slam.impact.x).toBeCloseTo(490, 10);
    expect(slam.damage.rawDamage).toBeCloseTo(70, 10);
    expect(slam.damage.postMitDmg).toBeCloseTo(70, 10);
    expect(slam.damage.hpLoss).toBe(70);
    expect(target.hp).toBe(805);
    expect(target.trauma).toBe(13); // round(70 * 0.18) = round(12.6)
  });

  it('pillarsEnabled=false 空场时同方向击退穿过石柱位置且不触发撞墙', () => {
    const target = makeCombatant(CASE_C_MAGE_STATS, { pDef: 0 });
    const entity = makeEntity({
      id: 'ghost',
      x: 430,
      y: 250,
      radius: 20,
      mass: 1,
    });
    const emptyArena: ArenaConfig = { ...ARENA, pillarsEnabled: false };

    const result = applyKnockback({
      entity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 120,
      arena: emptyArena,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });

    expect(result.wallSlam).toBe(false);
    expect(result.wallSlamResult).toBeNull();
    expect(entity.x).toBeCloseTo(550, 10);
    expect(entity.y).toBe(250);
    expect(target.hp).toBe(875);
    expect(target.trauma).toBe(0);
  });
});

describe('质量加权软挤开与重合防 NaN', () => {
  it('英雄 mass=1.5 与召唤物 mass=0.2 重叠：召唤物承担绝大部分位移', () => {
    const heroMass = deriveStats({
      con: 25,
      str: 0,
      agi: 0,
      int: 0,
      spi: 0,
    }).mass;
    expect(heroMass).toBeCloseTo(1.5, 10);

    const hero = makeEntity({
      id: 'hero',
      x: 400,
      y: 250,
      radius: BALANCE.spatial.heroRadius,
      mass: heroMass,
    });
    const summon = makeEntity({
      id: 'summon-1',
      x: 420,
      y: 250,
      radius: BALANCE.spatial.summonRadius,
      mass: BALANCE.summon.mass, // 0.2
    });

    const result = resolveSoftSeparation(hero, summon, ARENA);

    // 中心距 20，半径和 32 -> overlap = 12
    expect(result.separated).toBe(true);
    expect(result.overlap).toBeCloseTo(12, 10);
    expect(result.normal).toEqual({ x: 1, y: 0 });

    // pushHero = 12 * 0.2 / 1.7，pushSummon = 12 * 1.5 / 1.7
    expect(result.pushA).toBeCloseTo((12 * 0.2) / 1.7, 10);
    expect(result.pushB).toBeCloseTo((12 * 1.5) / 1.7, 10);
    expect(result.pushB / result.pushA).toBeCloseTo(7.5, 10);

    expect(hero.x).toBeCloseTo(400 - (12 * 0.2) / 1.7, 10);
    expect(summon.x).toBeCloseTo(420 + (12 * 1.5) / 1.7, 10);
    expect(hero.y).toBe(250);
    expect(summon.y).toBe(250);
    expect(summon.x - hero.x).toBeCloseTo(32, 10);
    expectNoNaN(hero);
    expectNoNaN(summon);
  });

  it('两单位坐标完全重合时无 NaN 且结果确定（按 id 字典序默认方向）', () => {
    const makeCoincident = (): [SpatialEntity, SpatialEntity] => [
      makeEntity({ id: 'alpha', x: 400, y: 250, radius: 20, mass: 1.5 }),
      makeEntity({ id: 'beta', x: 400, y: 250, radius: 12, mass: 0.2 }),
    ];

    const [alpha, beta] = makeCoincident();
    const result = resolveSoftSeparation(alpha, beta, ARENA);

    expect(result.separated).toBe(true);
    expect(result.overlap).toBeCloseTo(32, 10);
    expect(result.normal).toEqual({ x: 1, y: 0 });
    expectNoNaN(alpha);
    expectNoNaN(beta);

    // 字典序较小者（alpha）在左，beta 在右；质心保持 400 附近按反质量比分配
    expect(alpha.x).toBeCloseTo(400 - (32 * 0.2) / 1.7, 10);
    expect(beta.x).toBeCloseTo(400 + (32 * 1.5) / 1.7, 10);
    expect(alpha.y).toBe(250);
    expect(beta.y).toBe(250);
    expect(beta.x - alpha.x).toBeCloseTo(32, 10);

    // 重复执行与交换参数顺序均得到完全一致的结果
    const [alpha2, beta2] = makeCoincident();
    resolveSoftSeparation(alpha2, beta2, ARENA);
    expect(alpha2).toEqual(alpha);
    expect(beta2).toEqual(beta);

    const [alpha3, beta3] = makeCoincident();
    const swapped = resolveSoftSeparation(beta3, alpha3, ARENA);
    expect(swapped.normal).toEqual({ x: -1, y: 0 });
    expect(alpha3).toEqual(alpha);
    expect(beta3).toEqual(beta);
  });

  it('挤开后的边界钳位：靠墙单位不会被挤出竞技场', () => {
    const heavy = makeEntity({ id: 'heavy', x: 760, y: 250, radius: 20, mass: 1 });
    const light = makeEntity({
      id: 'light',
      x: 775,
      y: 250,
      radius: 12,
      mass: 0.2,
    });

    const result = resolveSoftSeparation(heavy, light, ARENA);

    expect(result.separated).toBe(true);
    expect(heavy.x).toBeGreaterThanOrEqual(20);
    expect(heavy.x).toBeLessThanOrEqual(780);
    expect(light.x).toBeGreaterThanOrEqual(12);
    // 右边界：800 - radius(12) = 788
    expect(light.x).toBe(788);
    expectNoNaN(heavy);
    expectNoNaN(light);
  });
});

describe('常规移动边界/石柱钳位不触发撞墙', () => {
  it('clampToArena 限制在 [r, W-r] x [r, H-r] 并沿法线推出石柱', () => {
    const target = makeCombatant(CASE_C_MAGE_STATS, { pDef: 25 });

    // 右边界超界：790 -> 780
    const right = makeEntity({ id: 'right', x: 790, y: 250 });
    const rightRes = clampToArena(right, ARENA);
    expect(right.x).toBe(780);
    expect(right.y).toBe(250);
    expect(rightRes.hitBoundary).toBe(true);
    expect(rightRes.hitPillar).toBe(false);

    // 下边界超界：490 -> 480
    const bottom = makeEntity({ id: 'bottom', x: 400, y: 490 });
    const bottomRes = clampToArena(bottom, ARENA);
    expect(bottom.y).toBe(480);
    expect(bottomRes.hitBoundary).toBe(true);

    // 与 (540, 250) r=30 石柱重叠：圆心距 35 < 50 -> 沿 -x 推出至 490
    const inPillar = makeEntity({ id: 'in-pillar', x: 505, y: 250, radius: 20 });
    const pillarRes = clampToArena(inPillar, ARENA);
    expect(inPillar.x).toBeCloseTo(490, 10);
    expect(inPillar.y).toBe(250);
    expect(pillarRes.hitPillar).toBe(true);
    expect(pillarRes.pillarIndex).toBe(1);
    expect(pillarRes.hitBoundary).toBe(false);

    // 合法位置不变
    const legal = makeEntity({ id: 'legal', x: 400, y: 250 });
    const legalRes = clampToArena(legal, ARENA);
    expect(legal.x).toBe(400);
    expect(legal.y).toBe(250);
    expect(legalRes.hitBoundary).toBe(false);
    expect(legalRes.hitPillar).toBe(false);

    // 常规走位钳位不施加任何撞墙伤害/创伤
    expect(target.hp).toBe(875);
    expect(target.trauma).toBe(0);
  });
});

describe('伪 Z 轴抛物线、落地归零与越障', () => {
  it('起跳上升、受重力下落并精确落地归零', () => {
    const jumper = makeEntity({
      id: 'jumper',
      x: 100,
      y: 100,
      z: 0,
      vz: 300,
    });

    // 第 1 tick：vz' = 300 - 900 * 0.05 = 255；z' = 300 * 0.05 - 0.5 * 900 * 0.05^2 = 13.875
    const first = stepVerticalPhysics(jumper);
    expect(first.z).toBeCloseTo(13.875, 10);
    expect(first.vz).toBeCloseTo(255, 10);
    expect(first.justLanded).toBe(false);
    expect(first.airborne).toBe(false);
    expect(jumper.z).toBeCloseTo(13.875, 10);

    let ticks = 1;
    let maxZ = first.z;
    let airborneTicks = first.airborne ? 1 : 0;
    let landedResult: VerticalStepResult | null = null;

    while (landedResult === null && ticks < 100) {
      const step = stepVerticalPhysics(jumper);
      ticks++;
      if (step.justLanded) {
        landedResult = step;
        break;
      }
      expect(step.z).toBeGreaterThan(0);
      expect(step.z).toBeLessThanOrEqual(50);
      maxZ = Math.max(maxZ, step.z);
      if (step.airborne) airborneTicks++;
    }

    expect(landedResult).not.toBeNull();
    if (landedResult === null) throw new Error('expected landing');
    // 共 14 ticks（0.7s）落地；离散顶点 49.875 出现在第 7 tick
    expect(ticks).toBe(14);
    expect(maxZ).toBeCloseTo(49.875, 10);
    expect(maxZ).toBeGreaterThan(AIRBORNE_PASS_Z);
    // 高空窗口（z >= 30）共 8 ticks
    expect(airborneTicks).toBe(8);

    // 落地步精确归零
    expect(landedResult.z).toBe(0);
    expect(landedResult.vz).toBe(0);
    expect(landedResult.justLanded).toBe(true);
    expect(landedResult.airborne).toBe(false);
    expect(jumper.z).toBe(0);
    expect(jumper.vz).toBe(0);

    // 落地后继续步进保持贴地，不重复触发 justLanded
    const after = stepVerticalPhysics(jumper);
    expect(after.justLanded).toBe(false);
    expect(after.z).toBe(0);
    expect(after.vz).toBe(0);
    expect(after.airborne).toBe(false);
  });

  it('贴地起跳但速度极小时不误报落地', () => {
    const tiny = makeEntity({ id: 'tiny', z: 0, vz: 10 });
    const step = stepVerticalPhysics(tiny);
    expect(step.justLanded).toBe(false);
    expect(step.z).toBe(0);
    expect(step.vz).toBe(0);
    expect(tiny.z).toBe(0);
  });

  it('高空单位（z >= AIRBORNE_PASS_Z）不与地面单位互相挤开，同层才挤开', () => {
    const ground = makeEntity({
      id: 'ground',
      x: 400,
      y: 250,
      radius: 20,
      mass: 1.5,
    });
    const flyer = makeEntity({
      id: 'flyer',
      x: 420,
      y: 250,
      radius: 12,
      mass: 0.2,
      z: AIRBORNE_PASS_Z,
    });

    const skipped = resolveSoftSeparation(ground, flyer, ARENA);
    expect(skipped.separated).toBe(false);
    expect(skipped.overlap).toBe(0);
    expect(skipped.pushA).toBe(0);
    expect(skipped.pushB).toBe(0);
    expect(ground.x).toBe(400);
    expect(flyer.x).toBe(420);
    expectNoNaN(ground);
    expectNoNaN(flyer);

    // 低于阈值（同处地面层）恢复软挤开
    flyer.z = AIRBORNE_PASS_Z - 0.001;
    const separated = resolveSoftSeparation(ground, flyer, ARENA);
    expect(separated.separated).toBe(true);
    expect(separated.overlap).toBeCloseTo(12, 10);

    // 同为高空（同一层）仍可挤开
    const groundHigh = makeEntity({
      id: 'ground-high',
      x: 400,
      y: 250,
      radius: 20,
      mass: 1.5,
      z: 60,
    });
    const flyerHigh = makeEntity({
      id: 'flyer-high',
      x: 420,
      y: 250,
      radius: 12,
      mass: 0.2,
      z: 60,
    });
    const bothAir = resolveSoftSeparation(groundHigh, flyerHigh, ARENA);
    expect(bothAir.separated).toBe(true);
  });
});

describe('确定性回归与输入消毒', () => {
  it('零方向击退不产生位移也不触发撞墙', () => {
    const target = makeCombatant(CASE_C_MAGE_STATS);
    const entity = makeEntity({ id: 'still', x: 755, y: 250, mass: 1.3 });
    const direction: Vec2 = { x: 0, y: 0 };

    const result = applyKnockback({
      entity,
      target,
      direction,
      baseKb: 65,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });

    expect(result.actualKb).toBeCloseTo(50, 10);
    expect(result.steps).toBe(0);
    expect(result.wallSlam).toBe(false);
    expect(result.wallSlamResult).toBeNull();
    expect(entity.x).toBe(755);
    expect(entity.y).toBe(250);
    expect(target.hp).toBe(875);
  });

  it('target.mass 低于下限 0.1 时按 0.1 计算击退距离（除零保护）', () => {
    const target = makeCombatant(CASE_C_MAGE_STATS);
    const entity = makeEntity({ id: 'feather', x: 100, y: 250, mass: 0 });
    const result = applyKnockback({
      entity,
      target,
      direction: { x: 1, y: 0 },
      baseKb: 5,
      arena: ARENA,
      nowMs: 0,
      drState: INITIAL_DR_STATE,
      statusResist: 0,
    });

    expect(result.actualKb).toBeCloseTo(50, 10);
    expect(entity.x).toBeCloseTo(150, 10);
    expect(result.wallSlam).toBe(false);
  });
});
