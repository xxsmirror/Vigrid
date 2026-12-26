import { VFX_CONFIG } from './vfxConfig';

interface FlashEntry {
  remainingMs: number;
  durationMs: number;
  strength: number;
}

/**
 * 受击闪白纯逻辑（无 PixiJS 依赖）。
 * 只记录每个单位剩余的闪白时长与峰值强度，渲染层按 getStrength 设置
 * 预先创建好的白色覆盖层 alpha（不逐帧新建 ColorMatrixFilter）。
 */
export class HitFlashTracker {
  private readonly entries = new Map<string, FlashEntry>();

  /** 触发或刷新某单位的闪白；再次触发取较大剩余时长与强度。 */
  trigger(unitId: string, durationMs: number, strength: number): void {
    if (unitId.length === 0) return;
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const cappedDuration = Math.min(durationMs, VFX_CONFIG.flash.maxDurationMs);
    const safeStrength = Number.isFinite(strength)
      ? Math.min(1, Math.max(0, strength))
      : 0;
    if (safeStrength <= 0) return;

    const existing = this.entries.get(unitId);
    if (!existing) {
      this.entries.set(unitId, {
        remainingMs: cappedDuration,
        durationMs: cappedDuration,
        strength: safeStrength,
      });
      return;
    }
    const remainingMs = Math.max(existing.remainingMs, cappedDuration);
    this.entries.set(unitId, {
      remainingMs,
      durationMs: remainingMs,
      strength: Math.max(existing.strength, safeStrength),
    });
  }

  /** 按真实帧间隔衰减，归零自动清理。 */
  update(realDtMs: number): void {
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;
    for (const [unitId, entry] of this.entries) {
      entry.remainingMs -= realDtMs;
      if (entry.remainingMs <= 0) {
        this.entries.delete(unitId);
      }
    }
  }

  /** 当前闪白强度 0~strength（线性衰减）。 */
  getStrength(unitId: string): number {
    const entry = this.entries.get(unitId);
    if (!entry || entry.durationMs <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, entry.remainingMs / entry.durationMs));
    return entry.strength * ratio;
  }

  /** 显式移除某单位（召唤物离场等）。 */
  remove(unitId: string): void {
    this.entries.delete(unitId);
  }

  isActive(): boolean {
    return this.entries.size > 0;
  }

  clear(): void {
    this.entries.clear();
  }
}
