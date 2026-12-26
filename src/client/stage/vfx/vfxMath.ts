/** VFX 纯逻辑模块共用的数值工具（零 PixiJS 依赖，可直接单测）。 */

export function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** 将数值钳位到闭区间；非有限值回退到 min。 */
export function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export interface DirectionVec {
  readonly x: number;
  readonly y: number;
}

/** 归一化二维向量；零向量或非有限输入返回 null（调用方跳过反馈而非随机抖动）。 */
export function normalizeDirection(x: number, y: number): DirectionVec | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const length = Math.hypot(x, y);
  if (!(length > 1e-6)) return null;
  return { x: x / length, y: y / length };
}
