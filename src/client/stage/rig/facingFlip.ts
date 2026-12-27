/**
 * 水平镜像朝向翻转控制器（纯 TS，零 PixiJS / DOM 依赖）。
 *
 * 角色身体严禁 360° 旋转，只做 `scale.x = ±1` 镜像翻转。
 * 当 `facing` 接近垂直（±90°）时 cos(facing) 在 0 附近来回抖动，
 * 这里用余弦死区迟滞避免左右高频鬼畜翻转：
 * - cos(facing) > +deadzone → 朝右 (+1)
 * - cos(facing) < -deadzone → 朝左 (-1)
 * - 死区内保持上一次朝向不变。
 */

export type FacingSign = 1 | -1;

/** 余弦死区阈值：cos(75°) ≈ 0.26，即朝向偏离水平轴 ±75° 以内才判定左右。 */
export const FACING_FLIP_DEADZONE_COS = 0.25;

export class FacingFlipController {
  private sign: FacingSign = 1;
  private initialized = false;

  /** 输入朝向（弧度），返回防抖后的镜像符号。非有限值保持当前朝向。 */
  update(facingRadians: number): FacingSign {
    if (!Number.isFinite(facingRadians)) return this.sign;
    const horizontal = Math.cos(facingRadians);
    if (!this.initialized) {
      this.initialized = true;
      this.sign = horizontal < 0 ? -1 : 1;
      return this.sign;
    }
    if (horizontal > FACING_FLIP_DEADZONE_COS) {
      this.sign = 1;
    } else if (horizontal < -FACING_FLIP_DEADZONE_COS) {
      this.sign = -1;
    }
    return this.sign;
  }

  getSign(): FacingSign {
    return this.sign;
  }

  reset(): void {
    this.sign = 1;
    this.initialized = false;
  }
}
