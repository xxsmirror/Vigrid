import { PROJECTILE_ORB_DISPLAY } from '../assets/assetManifest';
import { NEUTRAL_THEME, resolveArchetypeTheme } from '../assets/archetypeTheme';

/**
 * 投射物像素能量弹的纯表现计算（零 PixiJS / DOM 依赖，可直接单测）。
 *
 * - 能量弹贴图默认朝向水平向右，按速度矢量旋转对齐弹道；
 * - tint 取发射者职业主题辉光色（召唤物 / 未知职业用中性骨灰）；
 * - 显示尺寸相对碰撞半径等比缩放，保证像素边缘清晰。
 */
const BASE_PROJECTILE_RADIUS = 8;
const MIN_DISPLAY_SIZE_PX = 10;
const MAX_DISPLAY_SIZE_PX = 48;

/** 由飞行速度矢量 (vx, vy) 推导 Sprite 旋转角（弧度）。 */
export function resolveProjectileRotation(vx: number, vy: number): number {
  if (!Number.isFinite(vx) || !Number.isFinite(vy)) return 0;
  if (Math.abs(vx) < 1e-6 && Math.abs(vy) < 1e-6) return 0;
  return Math.atan2(vy, vx);
}

/** 由碰撞半径推导能量弹显示边长（px）。 */
export function computeProjectileDisplaySize(radius: number): number {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : BASE_PROJECTILE_RADIUS;
  const size = PROJECTILE_ORB_DISPLAY.width * (safeRadius / BASE_PROJECTILE_RADIUS);
  return Math.max(MIN_DISPLAY_SIZE_PX, Math.min(MAX_DISPLAY_SIZE_PX, size));
}

/** 由发射者职业主题色推导能量弹 tint。 */
export function resolveProjectileTint(archetypeId: string | null | undefined): number {
  if (!archetypeId) return NEUTRAL_THEME.glow;
  return resolveArchetypeTheme(archetypeId).glow;
}

/** 计算能量弹 Sprite 缩放（等比，targetSize / textureWidth）。 */
export function computeProjectileScale(radius: number, textureWidth: number): number {
  return computeProjectileDisplaySize(radius) / Math.max(1, textureWidth);
}
