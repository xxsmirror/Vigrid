import type { FacingSign } from './facingFlip';

/**
 * 武器挂点参数与纯位置计算（零 PixiJS / DOM 依赖，可直接单测）。
 *
 * 身体锚点在脚底，武器挂点需落在角色手部/腰际高度而非下巴/嘴角；
 * 握柄锚点与左右镜像翻转保持对称，避免武器穿模到脸上。
 */
export const WEAPON_MOUNT = {
  /** 武器 Sprite 归一化握柄锚点 x（对齐手心而非剑尖/剑柄尾）。 */
  gripAnchorX: 0.16,
  /** 握柄高度占身体显示高度的比例（0.36 ≈ 手部/腰际，明显低于下巴）。 */
  handHeightRatio: 0.36,
  /** 身体前向基准偏移占身体显示宽度的比例。 */
  forwardOffsetRatio: 0.24,
  /** 朝向上/下分量对武器挂点纵向的影响系数。 */
  verticalForwardFactor: 0.6,
} as const;

export interface WeaponMountInput {
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly facing: number;
  readonly facingSign: FacingSign;
  readonly weaponForwardPx: number;
  readonly weaponLiftPx: number;
  readonly weaponSidePx: number;
}

export interface WeaponMountPosition {
  readonly x: number;
  readonly y: number;
}

/** 计算武器 holder 相对角色脚底原点的本地挂点坐标。 */
export function computeWeaponMountPosition(input: WeaponMountInput): WeaponMountPosition {
  const cos = Math.cos(Number.isFinite(input.facing) ? input.facing : 0);
  const sin = Math.sin(Number.isFinite(input.facing) ? input.facing : 0);
  const totalForward =
    input.bodyWidth * WEAPON_MOUNT.forwardOffsetRatio + input.weaponForwardPx;
  const handHeight = input.bodyHeight * WEAPON_MOUNT.handHeightRatio;
  return {
    x: cos * totalForward + input.facingSign * input.weaponSidePx,
    y: -handHeight + sin * totalForward * WEAPON_MOUNT.verticalForwardFactor + input.weaponLiftPx,
  };
}
