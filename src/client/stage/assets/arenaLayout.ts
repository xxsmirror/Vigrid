/**
 * 竞技场静态贴图布局（纯 TS，零 PixiJS / DOM 依赖，可直接单测）。
 *
 * - 底图按 cover 模式等比缩放居中裁切：scaleX === scaleY，严禁非等比拉伸导致
 *   中央星盘与同心石砖从圆形变成椭圆；
 * - 石柱底部中心锚点校准至物理碰撞圆心，保证 3/4 俯视角立面自然立于碰撞圆上。
 */

export interface CoverLayout {
  /** 等比缩放系数（x / y 共用）。 */
  readonly scale: number;
  /** 缩放后贴图相对竞技场左上角的偏移（可为负值，由遮罩裁切）。 */
  readonly offsetX: number;
  readonly offsetY: number;
}

/** 石柱显示直径相对碰撞半径的放大系数（占位贴图内像素圆略小于画布）。 */
export const PILLAR_DISPLAY_SCALE = 2.1 as const;

/** 石柱底部中心（3/4 俯视角基座）在贴图中的归一化 y 锚点。 */
export const PILLAR_ANCHOR_Y = 0.78 as const;

/** 计算 cover 模式下的等比缩放与居中偏移。 */
export function computeFloorCoverLayout(
  arenaWidth: number,
  arenaHeight: number,
  textureWidth: number,
  textureHeight: number,
): CoverLayout {
  const safeArenaW = Number.isFinite(arenaWidth) && arenaWidth > 0 ? arenaWidth : 1;
  const safeArenaH = Number.isFinite(arenaHeight) && arenaHeight > 0 ? arenaHeight : 1;
  const safeTexW = Number.isFinite(textureWidth) && textureWidth > 0 ? textureWidth : 1;
  const safeTexH = Number.isFinite(textureHeight) && textureHeight > 0 ? textureHeight : 1;
  const scale = Math.max(safeArenaW / safeTexW, safeArenaH / safeTexH);
  return {
    scale,
    offsetX: (safeArenaW - safeTexW * scale) / 2,
    offsetY: (safeArenaH - safeTexH * scale) / 2,
  };
}

/** 由物理碰撞半径推导石柱贴图显示边长（保持等比，与前序视觉尺寸一致）。 */
export function computePillarDiameter(radius: number): number {
  return Math.max(1, radius) * PILLAR_DISPLAY_SCALE;
}
