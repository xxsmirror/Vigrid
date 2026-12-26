import type { Prng } from '../types/combat';

/**
 * Mulberry32 确定性 PRNG。
 * 相同 seed 在任何机器上产出完全一致的 [0, 1) 序列。
 */
export function createMulberry32(seed: number): Prng {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/**
 * 单元测试用固定序列 PRNG。
 * 按注入顺序依次吐出随机数（必须位于 [0, 1)）；耗尽后抛错以暴露意外多消费随机数的回归。
 */
export class SequencePrng implements Prng {
  private index = 0;

  constructor(private readonly values: readonly number[]) {
    for (const value of values) {
      if (!Number.isFinite(value) || value < 0 || value >= 1) {
        throw new RangeError(`SequencePrng 仅接受 [0, 1) 区间内的有限数值，收到：${value}`);
      }
    }
  }

  next(): number {
    if (this.index >= this.values.length) {
      throw new Error(`SequencePrng 已耗尽：共注入 ${this.values.length} 个随机数`);
    }
    const value = this.values[this.index]!;
    this.index += 1;
    return value;
  }

  /** 已消费的随机数个数。 */
  get consumed(): number {
    return this.index;
  }
}
