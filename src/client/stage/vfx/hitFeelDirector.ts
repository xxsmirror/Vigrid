import { SKILL_POOL } from '../../../config/skills';
import { createMulberry32 } from '../../../core/prng';
import type { DamageResult } from '../../../types/combat';
import type {
  BattleEvent,
  CastActivateEvent,
  DamageEvent,
  HealEvent,
  UnitDeathEvent,
  WallSlamEvent,
} from '../../../types/events';
import type {
  BattleFrameSnapshot,
  UnitSnapshot,
} from '../../../types/snapshot';
import type { ArenaConfig } from '../../../types/spatial';
import type { PoolSkillDef } from '../../../types/skills';
import type {
  InterpolatedFrame,
  InterpolatedUnit,
} from '../../playback/interpolator';
import { resolveArchetypeTheme } from '../assets/archetypeTheme';
import { resolveRigStyle } from '../rig/rigKinematics';
import { AfterimageSystem, type Afterimage } from './afterimage';
import { CrossStarSystem, type CrossStar } from './crossStar';
import { FloatingTextModel, type FloatingTextItem } from './floatingText';
import { HitFlashTracker } from './hitFlash';
import {
  LandingDustSystem,
  LandingTracker,
  type DustParticle,
} from './landingDust';
import {
  ParticleSystem,
  type Particle,
  type ShockwaveRing,
} from './particles';
import { DirectionalShake, type ShakeOffset } from './screenShake';
import { SlashArcSystem, type SlashArc } from './slashArc';
import { normalizeDirection, type DirectionVec } from './vfxMath';
import { VFX_CONFIG, type ImpactTier } from './vfxConfig';

/** 召唤物内置普攻技能 id（不在 SKILL_POOL 中，需显式补入基础技能集合）。 */
const SUMMON_BASIC_SKILL_ID = 'summon_basic_strike';

/** 全部基础普攻技能 id：命中时按「普通命中」而非「重击」处理。 */
const BASIC_SKILL_IDS: ReadonlySet<string> = new Set<string>([
  ...SKILL_POOL.filter((skill) => skill.slot === 'BASIC').map((skill) => skill.id),
  SUMMON_BASIC_SKILL_ID,
]);

const DEFAULT_VFX_SEED = 0x51f15e;
const TEXT_ANCHOR_OFFSET_Y = -26;
const SHIELD_RING_COLOR = VFX_CONFIG.particles.ringShieldColor;

const SKILL_BY_ID: ReadonlyMap<string, PoolSkillDef> = new Map(
  SKILL_POOL.map((skill) => [skill.id, skill]),
);

/** 演出分流风格：近战挥砍（巨型新月刀光）vs 远程施法（星芒 + 能量弹）。 */
export type CastVisualStyle = 'melee' | 'ranged';

export function isBasicSkillId(skillId: string | null): boolean {
  return skillId !== null && BASIC_SKILL_IDS.has(skillId);
}

/**
 * 按技能效果形态分流远近战特效：
 * - melee / 带伤害的 dash / 召唤物普攻 → 近战新月刀光；
 * - projectile / zone / heal / shield / summon / status / cleanse / 纯位移 → 远程施法闪光；
 * - 未知技能 id 回退到施法者骨架风格（MAGE / PRIEST / NECROMANCER 为 caster）。
 */
export function classifyCastVisualStyle(
  casterArchetypeId: string | null,
  skillId: string,
): CastVisualStyle {
  if (skillId === SUMMON_BASIC_SKILL_ID) return 'melee';
  const def = SKILL_BY_ID.get(skillId);
  if (def) {
    if (def.effect.kind === 'melee') return 'melee';
    if (def.effect.kind === 'dash') {
      return def.effect.damage !== undefined ? 'melee' : 'ranged';
    }
    return 'ranged';
  }
  return resolveRigStyle(casterArchetypeId ?? 'SUMMON') === 'caster'
    ? 'ranged'
    : 'melee';
}

/**
 * 破盾判定：
 * - 优先使用事件 tick 快照中的目标剩余护盾（精确）；
 * - 缺少快照时回退到伤害结果：有效护盾吸收 > 0 且减伤后伤害 ≥ 可吸收上限。
 */
export function isShieldBrokenResult(
  result: DamageResult,
  targetShieldAfter: number | null,
): boolean {
  if (result.shieldLoss <= 0) return false;
  if (result.effectiveShieldAbsorb <= 0) return false;
  if (targetShieldAfter !== null && Number.isFinite(targetShieldAfter)) {
    return targetShieldAfter <= 0;
  }
  return result.postMitDmg >= result.effectiveShieldAbsorb - 1e-9;
}

/** 将 DAMAGE 事件归类为打击反馈等级；闪避 / 无敌返回 null（仅飘字提示）。 */
export function classifyDamageTier(
  event: DamageEvent,
  targetShieldAfter: number | null,
): ImpactTier | null {
  const result = event.result;
  if (result.dodged || result.invulnerable) return null;
  if (result.hitType === 'crit') return 'crit';
  if (isShieldBrokenResult(result, targetShieldAfter)) return 'shieldBreak';
  if (result.hitType === 'graze') return 'graze';
  if (
    event.isSecondary ||
    event.sourceKind === 'dot' ||
    event.sourceKind === 'splash'
  ) {
    return 'graze';
  }
  if (
    event.sourceKind === 'skill' ||
    event.sourceKind === 'projectile' ||
    event.sourceKind === 'zone'
  ) {
    return isBasicSkillId(event.skillId) ? 'normal' : 'heavy';
  }
  return 'normal';
}

/** 事件时刻的单位定位数据（优先取 20Hz 快照，保证与事件 tick 对齐）。 */
interface ActorPoint {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: number;
}

interface KnownActor extends ActorPoint {
  readonly shield: number;
  readonly archetypeId: string;
}

export interface HitFeelDirectorOptions {
  readonly arena: ArenaConfig;
  /** 可选：完整 20Hz 快照流，用于按事件 tick 精确取位与判定破盾。 */
  readonly frames?: readonly BattleFrameSnapshot[];
  /** 粒子散布确定性种子（默认固定常量，保证同场回放视觉一致）。 */
  readonly seed?: number;
  /**
   * 顿帧请求回调：传入未按倍速缩放的基准毫秒数，
   * 由 BattlePlayer.requestHitstop 负责按 2x / 4x 缩放与上限封顶。
   */
  readonly onHitstopRequest?: (durationMs: number) => void;
}

/**
 * 代码打击感总导演（纯 TS，零 PixiJS / React 依赖，可直接单测）。
 * - 消费 BattleEvent 派发顿帧请求、受击闪白、方向性震屏、粒子/冲击波与分层飘字；
 * - 内部所有特效按真实帧间隔 realDtMs 独立推进，因此在顿帧冻结视觉时钟期间仍持续播放；
 * - reset() 清空全部残余状态，配合 BattlePlayer.onReset 实现 seek / replay 静默清场。
 */
export class HitFeelDirector {
  private readonly arena: ArenaConfig;
  private readonly frames: readonly BattleFrameSnapshot[] | null;
  private readonly onHitstopRequest: ((durationMs: number) => void) | null;
  private readonly shake = new DirectionalShake();
  private readonly flash = new HitFlashTracker();
  private readonly particles: ParticleSystem;
  private readonly slashArcs = new SlashArcSystem();
  private readonly crossStars = new CrossStarSystem();
  private readonly afterimages = new AfterimageSystem();
  private readonly landingDust: LandingDustSystem;
  private readonly landingTracker = new LandingTracker();
  private readonly texts = new FloatingTextModel();
  private readonly lastKnown = new Map<string, KnownActor>();
  private frame: InterpolatedFrame | null = null;

  constructor(options: HitFeelDirectorOptions) {
    this.arena = options.arena;
    this.frames =
      options.frames && options.frames.length > 0 ? options.frames : null;
    this.onHitstopRequest = options.onHitstopRequest ?? null;
    const seed =
      typeof options.seed === 'number' && Number.isFinite(options.seed)
        ? Math.trunc(options.seed) >>> 0
        : DEFAULT_VFX_SEED;
    this.particles = new ParticleSystem(createMulberry32(seed));
    this.landingDust = new LandingDustSystem(
      createMulberry32((seed ^ 0x9e3779b9) >>> 0),
    );
  }

  /** 每个渲染帧同步最新插值帧（仅作快照缺失时的定位兜底，不做逐帧拷贝）。 */
  setFrame(frame: InterpolatedFrame | null): void {
    this.frame = frame;
    if (!frame) return;
    for (const unit of frame.units) {
      this.lastKnown.set(unit.id, {
        x: unit.x,
        y: unit.y,
        vx: unit.vx,
        vy: unit.vy,
        facing: unit.facing,
        shield: unit.shield,
        archetypeId: unit.archetypeId,
      });
    }

    // 位移残影：瞬移 / 高速位移（首帧仅建基线）。
    this.afterimages.observe(
      frame.units.map((unit) => ({
        unitId: unit.id,
        archetypeId: unit.archetypeId,
        x: unit.x,
        y: unit.y,
        vx: unit.vx,
        vy: unit.vy,
        facing: unit.facing,
        teleported: unit.teleported,
        z: unit.z,
        actionState: unit.actionState,
      })),
    );

    // 伪 Z 轴落地烟尘：仅 prevZ > 0 && z === 0 的瞬间触发。
    const landings = this.landingTracker.observe(
      frame.units.map((unit) => ({
        id: unit.id,
        x: unit.x,
        y: unit.y,
        z: unit.z,
      })),
    );
    for (const landing of landings) {
      this.landingDust.spawnLanding(landing.x, landing.y);
    }
  }

  /** 消费一条离散战斗事件并派发对应反馈。 */
  handleEvent(event: BattleEvent): void {
    switch (event.type) {
      case 'DAMAGE':
        this.handleDamage(event);
        break;
      case 'CAST_ACTIVATE':
        this.handleCastActivate(event);
        break;
      case 'WALL_SLAM':
        this.handleWallSlam(event);
        break;
      case 'HEAL':
        this.handleHeal(event);
        break;
      case 'UNIT_DEATH':
        this.handleDeath(event);
        break;
      default:
        break;
    }
  }

  /** 按真实帧间隔推进全部实时特效（顿帧期间照常调用）。 */
  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    this.shake.update(realDtMs);
    this.flash.update(realDtMs);
    this.particles.update(realDtMs);
    this.slashArcs.update(realDtMs);
    this.crossStars.update(realDtMs);
    this.afterimages.update(realDtMs);
    this.landingDust.update(realDtMs);
    this.texts.update(realDtMs);
  }

  /** 静默清空全部残余顿帧外的视觉状态（seek / replay 时调用）。 */
  reset(): void {
    this.shake.reset();
    this.flash.clear();
    this.particles.clear();
    this.slashArcs.clear();
    this.crossStars.clear();
    this.afterimages.clear();
    this.landingDust.clear();
    this.landingTracker.reset();
    this.texts.clear();
    this.lastKnown.clear();
    this.frame = null;
  }

  getShakeOffset(): ShakeOffset {
    return this.shake.sample();
  }

  getFlashStrength(unitId: string): number {
    return this.flash.getStrength(unitId);
  }

  getFloatingTexts(): readonly FloatingTextItem[] {
    return this.texts.getItems();
  }

  getParticles(): readonly Particle[] {
    return this.particles.getParticles();
  }

  getRings(): readonly ShockwaveRing[] {
    return this.particles.getRings();
  }

  getSlashArcs(): readonly SlashArc[] {
    return this.slashArcs.getArcs();
  }

  getCrossStars(): readonly CrossStar[] {
    return this.crossStars.getStars();
  }

  getAfterimages(): readonly Afterimage[] {
    return this.afterimages.getImages();
  }

  getDustParticles(): readonly DustParticle[] {
    return this.landingDust.getParticles();
  }

  private requestHitstop(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    this.onHitstopRequest?.(durationMs);
  }

  private handleDamage(event: DamageEvent): void {
    const result = event.result;
    const targetPoint = this.resolvePointAt(event.tick, event.targetId);

    if (result.dodged) {
      if (targetPoint) {
        this.spawnText(event.targetId, targetPoint, '闪避', 'graze');
      }
      return;
    }
    if (result.invulnerable) {
      if (targetPoint) {
        this.spawnText(event.targetId, targetPoint, '免疫', 'graze');
      }
      return;
    }

    const shieldAfter = this.snapshotShieldAfter(event.tick, event.targetId);
    const tier = classifyDamageTier(event, shieldAfter);
    const shieldBroken = isShieldBrokenResult(result, shieldAfter);
    const sourcePoint = event.sourceId
      ? this.resolvePointAt(event.tick, event.sourceId)
      : null;

    if (tier && targetPoint) {
      const profile = VFX_CONFIG.impacts[tier];
      this.requestHitstop(profile.hitstopMs);
      if (profile.flashMs > 0) {
        this.flash.trigger(event.targetId, profile.flashMs, profile.flashStrength);
      }
      const direction = this.resolveImpactDirection(sourcePoint, targetPoint);
      if (direction && profile.shakeAmplitudePx > 0) {
        this.shake.addImpulse(
          direction.x,
          direction.y,
          profile.shakeAmplitudePx,
          profile.shakeDurationMs,
        );
      }
      this.spawnImpactParticles(tier, targetPoint.x, targetPoint.y, direction);
      const casterArchetype = event.sourceId
        ? this.resolveArchetypeAt(event.tick, event.sourceId)
        : null;
      const rangedHit = this.isRangedHit(event, casterArchetype);
      if (tier === 'crit' || tier === 'heavy') {
        const starCfg = VFX_CONFIG.crossStar;
        this.crossStars.spawn({
          x: targetPoint.x,
          y: targetPoint.y - starCfg.offsetY,
          color: rangedHit ? resolveArchetypeTheme(casterArchetype ?? 'SUMMON').glow : starCfg.color,
          sizePx: tier === 'crit' ? starCfg.critSizePx : starCfg.heavySizePx,
          lifetimeMs:
            tier === 'crit' ? starCfg.critLifetimeMs : starCfg.heavyLifetimeMs,
        });
      } else if (rangedHit) {
        this.spawnRangedHitStar(targetPoint, casterArchetype);
      }
    }

    // 暴击等更高优先级等级击碎护盾时，仍补上青白扩散环与碎片。
    if (shieldBroken && targetPoint && tier !== 'shieldBreak') {
      this.spawnShieldBreakExtras(targetPoint.x, targetPoint.y);
    }

    if (!targetPoint) return;
    if (result.actualHpLoss > 0) {
      const kind =
        result.hitType === 'crit'
          ? 'crit'
          : result.hitType === 'graze'
            ? 'graze'
            : 'normal';
      this.spawnText(event.targetId, targetPoint, `-${result.actualHpLoss}`, kind);
    }
    if (result.shieldLoss > 0) {
      this.spawnText(event.targetId, targetPoint, `盾-${result.shieldLoss}`, 'shield');
    }
    if (result.traumaAdd > 0) {
      this.spawnText(event.targetId, targetPoint, `创伤+${result.traumaAdd}`, 'trauma');
    }
  }

  /** 判定伤害是否来自远程能量弹 / 远程法术（用于命中星芒分流）。 */
  private isRangedHit(
    event: DamageEvent,
    casterArchetype: string | null,
  ): boolean {
    if (event.sourceKind === 'projectile' || event.sourceKind === 'zone') return true;
    if (event.sourceKind !== 'skill') return false;
    return classifyCastVisualStyle(casterArchetype, event.skillId ?? '') === 'ranged';
  }

  /** 远程施法/命中星芒（替代近战新月刀光），按施法者职业辉光染色。 */
  private spawnRangedHitStar(
    point: ActorPoint,
    casterArchetype: string | null,
  ): void {
    const cfg = VFX_CONFIG.crossStar;
    this.crossStars.spawn({
      x: point.x,
      y: point.y - cfg.offsetY,
      color: resolveArchetypeTheme(casterArchetype ?? 'SUMMON').glow,
      sizePx: cfg.rangedHitSizePx,
      lifetimeMs: cfg.rangedHitLifetimeMs,
    });
  }

  /**
   * 技能进入 active 瞬间按远近战分流：
   * - 近战攻击 / 近战技能：在施法者前方甩出按职业主题色染色的巨型新月刀光；
   * - 远程施法（法杖前推/抬举发光）：不触发新月剑气，改为施法星芒 + 能量弹。
   */
  private handleCastActivate(event: CastActivateEvent): void {
    const point = this.resolvePointAt(event.tick, event.casterId);
    if (!point) return;
    const archetypeId = this.resolveArchetypeAt(event.tick, event.casterId);
    const theme = resolveArchetypeTheme(archetypeId ?? 'SUMMON');
    if (classifyCastVisualStyle(archetypeId, event.skillId) === 'ranged') {
      const cfg = VFX_CONFIG.crossStar;
      this.crossStars.spawn({
        x: point.x + Math.cos(point.facing) * cfg.castForwardPx,
        y: point.y - cfg.offsetY + Math.sin(point.facing) * cfg.castForwardPx * 0.5,
        color: theme.glow,
        sizePx: cfg.castSizePx,
        lifetimeMs: cfg.castLifetimeMs,
      });
      return;
    }
    const cfg = VFX_CONFIG.slashArc;
    // 确定性抖动：同一 tick 的多次施法按施法者 id 哈希区分角度，保证回放一致。
    const jitterSeed = hashString(`${event.casterId}:${event.skillId}`);
    const jitterNorm = ((jitterSeed % 1000) / 999) * 2 - 1;
    this.slashArcs.spawn({
      x: point.x,
      y: point.y - cfg.offsetY,
      angleRad: point.facing + jitterNorm * cfg.angleJitterRad,
      color: theme.slash,
      sizePx: archetypeId === 'SUMMON' ? cfg.summonSizePx : cfg.baseSizePx,
      lifetimeMs: cfg.lifetimeMs,
    });
  }

  private handleWallSlam(event: WallSlamEvent): void {
    const profile = VFX_CONFIG.impacts.wallSlam;
    const impact = event.impact;
    this.requestHitstop(profile.hitstopMs);
    this.flash.trigger(event.targetId, profile.flashMs, profile.flashStrength);

    const normal = this.resolveWallNormal(event);
    if (normal) {
      this.shake.addImpulse(
        normal.x,
        normal.y,
        profile.shakeAmplitudePx,
        profile.shakeDurationMs,
      );
    }

    if (Number.isFinite(impact.x) && Number.isFinite(impact.y)) {
      this.spawnImpactParticles('wallSlam', impact.x, impact.y, normal);

      const damage = event.damage;
      const shieldAfter = this.snapshotShieldAfter(event.tick, event.targetId);
      if (isShieldBrokenResult(damage, shieldAfter)) {
        this.spawnShieldBreakExtras(impact.x, impact.y);
      }

      const point: ActorPoint = {
        x: impact.x,
        y: impact.y,
        vx: 0,
        vy: 0,
        facing: 0,
      };
      if (damage.actualHpLoss > 0) {
        this.spawnText(event.targetId, point, `-${damage.actualHpLoss}`, 'normal');
      }
      if (damage.shieldLoss > 0) {
        this.spawnText(event.targetId, point, `盾-${damage.shieldLoss}`, 'shield');
      }
      if (damage.traumaAdd > 0) {
        this.spawnText(event.targetId, point, `创伤+${damage.traumaAdd}`, 'trauma');
      }
    }
  }

  private handleHeal(event: HealEvent): void {
    const actualHeal = event.result.actualHeal;
    if (!(actualHeal > 0)) return;
    // 跳过英雄自然回血（无来源心跳），避免每 0.5s 刷屏。
    if (event.sourceKind === 'heartbeat' && event.sourceId === null) return;
    const point = this.resolvePointAt(event.tick, event.targetId);
    if (!point) return;
    this.spawnText(event.targetId, point, `+${actualHeal}`, 'heal');
  }

  private handleDeath(event: UnitDeathEvent): void {
    const tier: ImpactTier = event.isSummon ? 'summonDeath' : 'death';
    const profile = VFX_CONFIG.impacts[tier];
    this.requestHitstop(profile.hitstopMs);
    this.flash.trigger(event.unitId, profile.flashMs, profile.flashStrength);

    const victim = this.resolvePointAt(event.tick, event.unitId);
    if (!victim) return;
    const killer = event.killerId
      ? this.resolvePointAt(event.tick, event.killerId)
      : null;
    const direction = this.resolveImpactDirection(killer, victim);
    if (direction) {
      this.shake.addImpulse(
        direction.x,
        direction.y,
        profile.shakeAmplitudePx,
        profile.shakeDurationMs,
      );
    }
    this.spawnImpactParticles(tier, victim.x, victim.y, direction);
  }

  private spawnText(
    anchorId: string,
    point: ActorPoint,
    text: string,
    kind: 'normal' | 'crit' | 'graze' | 'shield' | 'trauma' | 'heal',
  ): void {
    this.texts.spawn({
      anchorId,
      x: point.x,
      y: point.y + TEXT_ANCHOR_OFFSET_Y,
      text,
      kind,
    });
  }

  private spawnShieldBreakExtras(x: number, y: number): void {
    const profile = VFX_CONFIG.impacts.shieldBreak;
    this.particles.spawnRing({
      x,
      y,
      startRadiusPx: 8,
      endRadiusPx: profile.ringRadiusPx,
      lifetimeMs: profile.ringDurationMs,
      color: SHIELD_RING_COLOR,
      lineWidthPx: 3,
    });
    this.particles.spawnBurst({
      kind: 'shard',
      x,
      y,
      count: profile.shardCount,
      speedMinPxPerSec: 170,
      speedMaxPxPerSec: 360,
      lifeMinMs: 260,
      lifeMaxMs: 440,
      sizeMinPx: 3,
      sizeMaxPx: 6,
      colors: VFX_CONFIG.particles.shieldShardColors,
      dragPerSec: 3.2,
      spinMaxRadPerSec: 12,
    });
  }

  /** 按等级生成径向火花 / 破盾碎片 / 撞墙阻尼碎石 / 扩散环。 */
  private spawnImpactParticles(
    tier: ImpactTier,
    x: number,
    y: number,
    direction: DirectionVec | null,
  ): void {
    const profile = VFX_CONFIG.impacts[tier];
    const palette = VFX_CONFIG.particles;

    if (profile.sparkCount > 0) {
      const isCrit = tier === 'crit';
      const isDeath = tier === 'death' || tier === 'summonDeath';
      const colors = isCrit
        ? palette.critSparkColors
        : isDeath
          ? palette.deathSparkColors
          : palette.sparkColors;
      this.particles.spawnBurst({
        kind: 'spark',
        x,
        y,
        count: profile.sparkCount,
        speedMinPxPerSec: isCrit ? 150 : 90,
        speedMaxPxPerSec: isCrit ? 340 : 230,
        lifeMinMs: 170,
        lifeMaxMs: isCrit ? 380 : 300,
        sizeMinPx: isCrit ? 2.5 : 1.8,
        sizeMaxPx: isCrit ? 4.5 : 3.2,
        colors,
        dragPerSec: 4.5,
        spinMaxRadPerSec: 6,
      });
    }

    if (profile.shardCount > 0) {
      this.particles.spawnBurst({
        kind: 'shard',
        x,
        y,
        count: profile.shardCount,
        speedMinPxPerSec: 170,
        speedMaxPxPerSec: 360,
        lifeMinMs: 260,
        lifeMaxMs: 440,
        sizeMinPx: 3,
        sizeMaxPx: 6,
        colors: palette.shieldShardColors,
        dragPerSec: 3.2,
        spinMaxRadPerSec: 12,
      });
    }

    if (profile.debrisCount > 0) {
      // 碎石沿撞墙法线不可见半球（朝竞技场内部）迸溅，带阻尼衰减。
      const baseAngle = direction ? Math.atan2(direction.y, direction.x) : 0;
      this.particles.spawnBurst({
        kind: 'debris',
        x,
        y,
        count: profile.debrisCount,
        speedMinPxPerSec: 100,
        speedMaxPxPerSec: 280,
        lifeMinMs: 420,
        lifeMaxMs: 680,
        sizeMinPx: 3,
        sizeMaxPx: 7,
        colors: palette.debrisColors,
        dragPerSec: 4.2,
        baseAngleRad: baseAngle,
        spreadRad: Math.PI * 1.05,
        spinMaxRadPerSec: 9,
      });
    }

    if (profile.ringRadiusPx > 0 && profile.ringDurationMs > 0) {
      const ringColor =
        tier === 'shieldBreak'
          ? palette.ringShieldColor
          : tier === 'wallSlam'
            ? palette.ringWallColor
            : tier === 'death' || tier === 'summonDeath'
              ? palette.ringDeathColor
              : palette.ringDefaultColor;
      this.particles.spawnRing({
        x,
        y,
        startRadiusPx: 8,
        endRadiusPx: profile.ringRadiusPx,
        lifetimeMs: profile.ringDurationMs,
        color: ringColor,
        lineWidthPx: 3,
      });
    }
  }

  /** 冲击方向：优先攻击者 -> 受击者；其次目标速度 / 朝向；零向量返回 null。 */
  private resolveImpactDirection(
    source: ActorPoint | null,
    target: ActorPoint | null,
  ): DirectionVec | null {
    if (source && target) {
      const byPositions = normalizeDirection(target.x - source.x, target.y - source.y);
      if (byPositions) return byPositions;
    }
    if (target) {
      const byVelocity = normalizeDirection(target.vx, target.vy);
      if (byVelocity) return byVelocity;
      const byFacing = normalizeDirection(
        Math.cos(target.facing),
        Math.sin(target.facing),
      );
      if (byFacing) return byFacing;
    }
    return null;
  }

  /** 撞墙法线：石柱取「柱心 -> 撞击点」，边界取最近边指向竞技场内部的单位矢量。 */
  private resolveWallNormal(event: WallSlamEvent): DirectionVec | null {
    const impact = event.impact;
    if (!Number.isFinite(impact.x) || !Number.isFinite(impact.y)) return null;

    if (impact.kind === 'pillar') {
      const index = impact.pillarIndex;
      if (index !== null && index >= 0 && index < this.arena.pillars.length) {
        const pillar = this.arena.pillars[index]!;
        const fromPillar = normalizeDirection(
          impact.x - pillar.x,
          impact.y - pillar.y,
        );
        if (fromPillar) return fromPillar;
      }
    }

    const dLeft = impact.x;
    const dRight = this.arena.width - impact.x;
    const dTop = impact.y;
    const dBottom = this.arena.height - impact.y;
    const min = Math.min(dLeft, dRight, dTop, dBottom);
    if (min === dLeft) return { x: 1, y: 0 };
    if (min === dRight) return { x: -1, y: 0 };
    if (min === dTop) return { x: 0, y: 1 };
    return { x: 0, y: -1 };
  }

  /** 按事件 tick 精确读取快照中的单位剩余护盾（缺失时返回 null 走启发式）。 */
  private snapshotShieldAfter(tick: number, unitId: string): number | null {
    const frames = this.frames;
    if (!frames) return null;
    const index = Math.max(0, Math.min(frames.length - 1, Math.trunc(tick)));
    const frame = frames[index];
    if (!frame) return null;
    const unit = frame.units.find((entry) => entry.id === unitId);
    return unit ? unit.shield : null;
  }

  /** 按事件 tick 解析单位职业 id（frames → 当前帧 → lastKnown），未知返回 null。 */
  private resolveArchetypeAt(tick: number, unitId: string): string | null {
    const frames = this.frames;
    if (frames && frames.length > 0) {
      const index = Math.max(0, Math.min(frames.length - 1, Math.trunc(tick)));
      const offsets = [0, -1, 1];
      for (const offset of offsets) {
        const frame = frames[index + offset];
        if (!frame) continue;
        const unit = frame.units.find((entry) => entry.id === unitId);
        if (unit) return unit.archetypeId;
      }
    }

    const live = this.findInFrame(this.frame, unitId);
    if (live) return live.archetypeId;

    const known = this.lastKnown.get(unitId);
    if (known) return known.archetypeId;

    return null;
  }

  private resolvePointAt(tick: number, unitId: string): ActorPoint | null {
    const frames = this.frames;
    if (frames && frames.length > 0) {
      const index = Math.max(0, Math.min(frames.length - 1, Math.trunc(tick)));
      const offsets = [0, -1, 1];
      for (const offset of offsets) {
        const frame = frames[index + offset];
        if (!frame) continue;
        const unit = frame.units.find((entry) => entry.id === unitId);
        if (unit) return pointFromSnapshot(unit);
      }
    }

    const live = this.findInFrame(this.frame, unitId);
    if (live) return pointFromUnit(live);

    const known = this.lastKnown.get(unitId);
    if (known) return known;

    return null;
  }

  private findInFrame(
    frame: InterpolatedFrame | null,
    unitId: string,
  ): InterpolatedUnit | null {
    if (!frame) return null;
    return frame.units.find((entry) => entry.id === unitId) ?? null;
  }
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function pointFromSnapshot(unit: UnitSnapshot): ActorPoint {
  return {
    x: unit.x,
    y: unit.y,
    vx: unit.vx,
    vy: unit.vy,
    facing: unit.facing,
  };
}

function pointFromUnit(unit: InterpolatedUnit): ActorPoint {
  return {
    x: unit.x,
    y: unit.y,
    vx: unit.vx,
    vy: unit.vy,
    facing: unit.facing,
  };
}
