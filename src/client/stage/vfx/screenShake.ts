import { clamp01, normalizeDirection } from './vfxMath';
import { VFX_CONFIG } from './vfxConfig';

/** 单个方向性冲击：沿单位矢量推出，阻尼回弹后消失。 */
interface ShakeImpulse {
  readonly dirX: number;
  readonly dirY: number;
  readonly amplitudePx: number;
  readonly durationMs: number;
  elapsedMs: number;
}

export interface ShakeOffset {
  readonly x: number;
  readonly y: number;
}

/**
 * 方向性震屏纯逻辑（无 PixiJS 依赖）。
 * - 沿「攻击者 -> 受击者」或撞墙法线方向推出，先向冲击方向位移，再反向阻尼回弹；
 * - 按真实帧间隔 realDtMs 推进，与视觉时钟（顿帧冻结）解耦；
 * - 多道冲击矢量叠加并限制最大幅度，零向量/非法输入直接忽略，杜绝纯随机乱抖。
 */
export class DirectionalShake {
  private readonly impulses: ShakeImpulse[] = [];

  /** 追加一道方向性冲击。 */
  addImpulse(
    directionX: number,
    directionY: number,
    amplitudePx: number,
    durationMs: number,
  ): void {
    if (!Number.isFinite(amplitudePx) || !Number.isFinite(durationMs)) return;
    if (amplitudePx <= 0 || durationMs <= 0) return;
    const direction = normalizeDirection(directionX, directionY);
    if (!direction) return;
    this.impulses.push({
      dirX: direction.x,
      dirY: direction.y,
      amplitudePx,
      durationMs,
      elapsedMs: 0,
    });
  }

  /** 按真实帧间隔推进所有冲击，过期冲击自动移除。 */
  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    for (let i = this.impulses.length - 1; i >= 0; i--) {
      const impulse = this.impulses[i]!;
      impulse.elapsedMs += realDtMs;
      if (impulse.elapsedMs >= impulse.durationMs) {
        this.impulses.splice(i, 1);
      }
    }
  }

  /** 当前合成震屏偏移（世界坐标 px）。 */
  sample(): ShakeOffset {
    let x = 0;
    let y = 0;
    for (const impulse of this.impulses) {
      const t = clamp01(impulse.elapsedMs / impulse.durationMs);
      const decay = (1 - t) * (1 - t);
      // cos 波：t=0 沿冲击方向推出 → t≈0.4 反向回弹 → 末尾衰减归零。
      const wave = Math.cos(t * Math.PI * VFX_CONFIG.shake.rebounds * 2);
      const magnitude = impulse.amplitudePx * decay * wave;
      x += impulse.dirX * magnitude;
      y += impulse.dirY * magnitude;
    }

    const length = Math.hypot(x, y);
    const max = VFX_CONFIG.shake.maxAmplitudePx;
    if (length > max && length > 0) {
      const scale = max / length;
      x *= scale;
      y *= scale;
    }
    return { x, y };
  }

  isActive(): boolean {
    return this.impulses.length > 0;
  }

  reset(): void {
    this.impulses.length = 0;
  }
}
