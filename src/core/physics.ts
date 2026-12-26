import { BALANCE } from '../config/balance';
import type { CombatantSlice, DamageResult, DrState, Prng } from '../types/combat';
import type {
  ArenaClampResult,
  ArenaConfig,
  KnockbackInput,
  KnockbackResult,
  SeparationResult,
  SpatialEntity,
  Vec2,
  VerticalStepResult,
  WallImpact,
  WallSlamResult,
} from '../types/spatial';
import { resolveDamage } from './damage';
import { clamp, resolveHardCc } from './stats';

/** 伪 Z 轴高空阈值：z >= 该值视为高空，跳过与地面单位的软挤开（px）。 */
export const AIRBORNE_PASS_Z = BALANCE.spatial.airbornePassZ;

/** 撞墙固定物理伤害的合成攻击者：不暴击、破盾倍率 1（护盾 1:1 吸收）、无吸血/反伤。 */
const WALL_SLAM_ATTACKER: CombatantSlice = {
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

/**
 * 撞墙伤害不含任何随机：固定返回 0.5，使 variance = 0.92 + 0.5 * 0.16 = 1.0，
 * 且单骰表落在普通命中区间（暴击率 0，擦伤窗口 0.10）。
 */
const FIXED_HALF_PRNG: Prng = {
  next: () => 0.5,
};

interface PositionResolution {
  x: number;
  y: number;
  hitBoundary: boolean;
  hitPillar: boolean;
  pillarIndex: number | null;
}

/** 是否处于高空层（z >= AIRBORNE_PASS_Z）。 */
export function isAirborne(entity: SpatialEntity): boolean {
  return entity.z >= AIRBORNE_PASS_Z;
}

/**
 * 单点位置消毒：边界钳位 [r, W-r] x [r, H-r] + 启用中石柱的圆形推出。
 * 推出石柱后重新钳位边界；迭代次数有上限以防死循环。
 */
function resolvePositionAgainstArena(
  x: number,
  y: number,
  radius: number,
  arena: ArenaConfig,
  fallbackDir: Vec2,
): PositionResolution {
  const r = Math.max(0, radius);
  const loX = r;
  const hiX = Math.max(loX, arena.width - r);
  const loY = r;
  const hiY = Math.max(loY, arena.height - r);

  let px = clamp(x, loX, hiX);
  let py = clamp(y, loY, hiY);
  let hitBoundary = px !== x || py !== y;
  let hitPillar = false;
  let pillarIndex: number | null = null;

  const pillars = arena.pillarsEnabled ? arena.pillars : [];
  const maxPasses = Math.max(1, BALANCE.spatial.pillarResolveMaxPasses);

  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false;
    for (let i = 0; i < pillars.length; i++) {
      const pillar = pillars[i];
      if (!pillar) continue;
      const minDist = pillar.radius + r;
      const dx = px - pillar.x;
      const dy = py - pillar.y;
      const dist = Math.hypot(dx, dy);
      if (dist >= minDist) continue;

      let nx: number;
      let ny: number;
      if (dist > 0) {
        nx = dx / dist;
        ny = dy / dist;
      } else {
        // 圆心完全重合：使用调用方提供的确定性默认法线，杜绝 NaN
        nx = fallbackDir.x;
        ny = fallbackDir.y;
      }
      px = pillar.x + nx * minDist;
      py = pillar.y + ny * minDist;

      // 推出石柱后立即重新钳位边界，防止被推出场外
      const cx = clamp(px, loX, hiX);
      const cy = clamp(py, loY, hiY);
      if (cx !== px || cy !== py) hitBoundary = true;
      px = cx;
      py = cy;

      hitPillar = true;
      pillarIndex = i;
      moved = true;
    }
    if (!moved) break;
  }

  const fx = clamp(px, loX, hiX);
  const fy = clamp(py, loY, hiY);
  if (fx !== px || fy !== py) hitBoundary = true;

  return { x: fx, y: fy, hitBoundary, hitPillar, pillarIndex };
}

/**
 * 常规移动/软挤开的边界与石柱钳位：限制在 [r, W-r] x [r, H-r]，
 * 与启用中的石柱重叠时沿法线推出。不触发任何撞墙伤害或眩晕。
 */
export function clampToArena(
  entity: SpatialEntity,
  arena: ArenaConfig,
): ArenaClampResult {
  const res = resolvePositionAgainstArena(
    entity.x,
    entity.y,
    entity.radius,
    arena,
    { x: 1, y: 0 },
  );
  entity.x = res.x;
  entity.y = res.y;
  return {
    x: res.x,
    y: res.y,
    hitBoundary: res.hitBoundary,
    hitPillar: res.hitPillar,
    pillarIndex: res.pillarIndex,
  };
}

/**
 * 圆碰撞质量加权软挤开（无撞墙伤害）：
 * - 重叠时按反质量比推开：pushA = overlap * mB / (mA + mB)，pushB = overlap * mA / (mA + mB)；
 * - 高空（z >= AIRBORNE_PASS_Z）单位与地面单位不在同一层，跳过挤开；
 * - 两单位坐标完全重合（dist === 0）时按 id 字典序给确定性默认方向，杜绝 NaN。
 */
export function resolveSoftSeparation(
  a: SpatialEntity,
  b: SpatialEntity,
  arena: ArenaConfig,
): SeparationResult {
  const none: SeparationResult = {
    separated: false,
    overlap: 0,
    normal: { x: 0, y: 0 },
    pushA: 0,
    pushB: 0,
  };

  // 高空单位跳过与地面单位的软挤开（同层才互相挤压）
  if (isAirborne(a) !== isAirborne(b)) return none;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  const minDist = Math.max(0, a.radius) + Math.max(0, b.radius);
  const overlap = minDist - dist;
  if (!(overlap > 0)) return none;

  let nx: number;
  let ny: number;
  if (dist > 0) {
    nx = dx / dist;
    ny = dy / dist;
  } else {
    // 坐标完全重合：id 字典序较小者在左，较大者在右，结果确定且无 NaN
    nx = a.id <= b.id ? 1 : -1;
    ny = 0;
  }

  const massA = Math.max(BALANCE.combat.minMass, a.mass);
  const massB = Math.max(BALANCE.combat.minMass, b.mass);
  const totalMass = massA + massB;
  const pushA = (overlap * massB) / totalMass;
  const pushB = (overlap * massA) / totalMass;

  a.x -= nx * pushA;
  a.y -= ny * pushA;
  b.x += nx * pushB;
  b.y += ny * pushB;

  // 挤开后做边界/石柱钳位，避免被挤出场外或挤进石柱
  const clampedA = resolvePositionAgainstArena(
    a.x,
    a.y,
    a.radius,
    arena,
    { x: -nx, y: -ny },
  );
  a.x = clampedA.x;
  a.y = clampedA.y;
  const clampedB = resolvePositionAgainstArena(
    b.x,
    b.y,
    b.radius,
    arena,
    { x: nx, y: ny },
  );
  b.x = clampedB.x;
  b.y = clampedB.y;

  return { separated: true, overlap, normal: { x: nx, y: ny }, pushA, pushB };
}

/**
 * 撞墙结算：
 * - 固定物理伤害：raw = wallDamageMaxHpRatio * maxHp，不可闪避/暴击/±8% 浮动、不计格挡，
 *   走 pDef 双曲线减伤并透传 elapsedSec 的死斗增伤，护盾 1:1 吸收不吃破盾倍率，
 *   溢出扣血转 18% 创伤，isSecondary: true；
 * - 基础眩晕走 statusResist 与连控 DR；
 * - 无敌目标撞墙同时免疫伤害与眩晕，且直接跳过 resolveHardCc（不计入连控 DR 链）；
 *   非无敌目标即使伤害被护盾全额吸收仍正常触发眩晕。
 */
function resolveWallSlam(
  impact: WallImpact,
  target: CombatantSlice,
  arena: ArenaConfig,
  nowMs: number,
  drState: DrState,
  statusResist: number,
  elapsedSec: number,
): WallSlamResult {
  const rawDamage =
    Math.max(0, arena.wallDamageMaxHpRatio) * Math.max(0, target.maxHp);

  // 撞墙伤害不计格挡：临时屏蔽 blocking 后恢复
  const wasBlocking = target.blocking;
  target.blocking = false;
  let damage: DamageResult;
  try {
    damage = resolveDamage({
      attacker: WALL_SLAM_ATTACKER,
      target,
      prng: FIXED_HALF_PRNG,
      baseDmg: rawDamage,
      scalingStat: 0,
      ratio: 0,
      school: 'physical',
      dodgeable: false,
      elapsedSec,
      isSecondary: true,
    });
  } finally {
    target.blocking = wasBlocking;
  }

  // 无敌目标：免疫伤害（damage.invulnerable）与眩晕，跳过 resolveHardCc 不污染连控链
  if (damage.invulnerable) {
    return {
      impact,
      damage,
      cc: {
        appliedDurationMs: 0,
        multiplier: 0,
        immune: true,
        triggeredImmunity: false,
        priorCountInWindow: 0,
        nextState: drState,
      },
    };
  }

  const cc = resolveHardCc(drState, nowMs, arena.wallStunMs, statusResist);

  return { impact, damage, cc };
}

/**
 * 击退与撞墙判定：
 * - 实际击退距离 actualKb = baseKb / max(0.1, mass)；
 * - 分段步进（每步 <= knockbackMaxStepPx）沿方向推进，防止高额击退隧穿石柱；
 * - 触碰边界或石柱立即停止并钳位至合法边缘，返回 wallSlam: true 及撞墙结算结果。
 */
export function applyKnockback(input: KnockbackInput): KnockbackResult {
  const { entity, arena } = input;
  const from: Vec2 = { x: entity.x, y: entity.y };

  const safeMass = Math.max(BALANCE.combat.minMass, entity.mass);
  const actualKb = Math.max(0, input.baseKb) / safeMass;

  const dirLen = Math.hypot(input.direction.x, input.direction.y);
  const ux = dirLen > 0 ? input.direction.x / dirLen : 0;
  const uy = dirLen > 0 ? input.direction.y / dirLen : 0;

  const maxStep = Math.max(1, BALANCE.spatial.knockbackMaxStepPx);
  const steps = dirLen > 0 && actualKb > 0 ? Math.ceil(actualKb / maxStep) : 0;
  const stepLen = steps > 0 ? actualKb / steps : 0;

  let executed = 0;
  let impact: WallImpact | null = null;

  for (let i = 0; i < steps; i++) {
    executed = i + 1;
    const candidateX = entity.x + ux * stepLen;
    const candidateY = entity.y + uy * stepLen;
    const res = resolvePositionAgainstArena(
      candidateX,
      candidateY,
      entity.radius,
      arena,
      { x: -ux, y: -uy },
    );
    if (res.hitBoundary || res.hitPillar) {
      entity.x = res.x;
      entity.y = res.y;
      impact = {
        kind: res.hitPillar ? 'pillar' : 'boundary',
        pillarIndex: res.hitPillar ? res.pillarIndex : null,
        x: res.x,
        y: res.y,
      };
      break;
    }
    entity.x = candidateX;
    entity.y = candidateY;
  }

  let wallSlamResult: WallSlamResult | null = null;
  if (impact) {
    wallSlamResult = resolveWallSlam(
      impact,
      input.target,
      arena,
      input.nowMs,
      input.drState,
      input.statusResist,
      Math.max(0, input.elapsedSec ?? 0),
    );
  }

  return {
    actualKb,
    from,
    to: { x: entity.x, y: entity.y },
    wallSlam: impact !== null,
    wallSlamResult,
    steps: executed,
  };
}

/**
 * 伪 Z 轴步进（默认 dt = 0.05s / 50ms）：
 * - 运动学积分：z' = z + vz * dt - 0.5 * g * dt^2，vz' = vz - g * dt；
 * - 下降穿越 z <= 0 时立即落地并归零，返回 justLanded: true；
 * - 贴地静止（z = 0 且 vz <= 0）保持归零且不重复触发落地。
 */
export function stepVerticalPhysics(
  entity: SpatialEntity,
  dtSec: number = BALANCE.time.dtSec,
): VerticalStepResult {
  const dt = Math.max(0, dtSec);
  const gravity = BALANCE.spatial.gravity;

  const startZ = Number.isFinite(entity.z) ? Math.max(0, entity.z) : 0;
  const startVz = Number.isFinite(entity.vz) ? entity.vz : 0;

  // 贴地静止：不产生落地事件
  if (startZ === 0 && startVz <= 0) {
    entity.z = 0;
    entity.vz = 0;
    return { z: 0, vz: 0, justLanded: false, airborne: false };
  }

  const nextVz = startVz - gravity * dt;
  const nextZ = startZ + startVz * dt - 0.5 * gravity * dt * dt;

  if (nextZ <= 0) {
    const justLanded = startZ > 0;
    entity.z = 0;
    entity.vz = 0;
    return { z: 0, vz: 0, justLanded, airborne: false };
  }

  entity.z = nextZ;
  entity.vz = nextVz;
  return { z: nextZ, vz: nextVz, justLanded: false, airborne: isAirborne(entity) };
}
