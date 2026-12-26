import { BALANCE } from '../../config/balance';
import type { BattleEvent } from '../../types/events';
import type { BattleFrameSnapshot } from '../../types/snapshot';
import {
  interpolateFrames,
  type InterpolatedFrame,
} from './interpolator';

/** 支持的倍速档位。 */
export type PlaybackSpeed = 0.5 | 1 | 2 | 4;

/** 倍速按钮的固定顺序。 */
export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [0.5, 1, 2, 4];

const DEFAULT_SPEED: PlaybackSpeed = 1;
const DEFAULT_TICK_MS = BALANCE.time.tickMs;

/** 单次顿帧时长上限（ms），防止异常请求造成视觉时钟长时间冻结。 */
export const MAX_HITSTOP_MS = 150;

/**
 * 按倍速缩放顿帧基准时长（真实时间 ms）：
 * - 0.5x / 1x：维持原时长；
 * - 2x：减半；
 * - 4x：关闭顿帧，避免高倍速连续顿帧导致发卡。
 */
export function scaleHitstopMs(baseMs: number, speed: PlaybackSpeed): number {
  if (!Number.isFinite(baseMs) || baseMs <= 0) return 0;
  let factor = 1;
  if (speed >= 4) factor = 0;
  else if (speed === 2) factor = 0.5;
  const scaled = Math.round(baseMs * factor);
  if (scaled <= 0) return 0;
  return Math.min(MAX_HITSTOP_MS, scaled);
}

/** 播放器构造参数（纯数据，不依赖 React / PixiJS）。 */
export interface BattlePlayerOptions {
  readonly frames: readonly BattleFrameSnapshot[];
  readonly events?: readonly BattleEvent[];
  readonly tickMs?: number;
  readonly speed?: PlaybackSpeed;
  /** 构造后是否立即开始播放（默认 false，保持暂停在 0ms）。 */
  readonly autoPlay?: boolean;
}

/** 低频控制状态快照（仅状态变化时通知订阅者）。 */
export interface BattlePlayerState {
  readonly playing: boolean;
  readonly finished: boolean;
  readonly speed: PlaybackSpeed;
  readonly progressMs: number;
  readonly durationMs: number;
}

export type BattlePlayerStateListener = (state: BattlePlayerState) => void;
export type BattleEventListener = (event: BattleEvent) => void;

/** 静默重定位原因：拖拽时间轴 / 重播（含终局后再次播放）。 */
export type BattlePlayerResetReason = 'seek' | 'replay';

/** 重置订阅回调：只通知“清空舞台与顿帧”，不派发任何被跨过的历史事件。 */
export type BattlePlayerResetListener = (reason: BattlePlayerResetReason) => void;

function isPlaybackSpeed(value: number): value is PlaybackSpeed {
  return value === 0.5 || value === 1 || value === 2 || value === 4;
}

function resolveDurationMs(
  frames: readonly BattleFrameSnapshot[],
  tickMs: number,
): number {
  if (frames.length === 0) return 0;
  const last = frames[frames.length - 1];
  if (last && Number.isFinite(last.timeMs) && last.timeMs >= 0) {
    return last.timeMs + tickMs;
  }
  return frames.length * tickMs;
}

/**
 * 纯 TS 演出播放驱动：维护独立视觉时钟 visualTimeMs、倍速、暂停、拖拽与事件游标。
 * 逐帧推进由外部 60fps ticker 调用 advance(realDtMs)，本类不感知渲染细节，
 * 也不引用任何 React / PixiJS 符号。
 */
export class BattlePlayer {
  private readonly frames: readonly BattleFrameSnapshot[];
  private readonly events: readonly BattleEvent[];
  private readonly tickMs: number;
  private readonly durationMs: number;

  private readonly stateListeners = new Set<BattlePlayerStateListener>();
  private readonly eventListeners = new Set<BattleEventListener>();
  private readonly resetListeners = new Set<BattlePlayerResetListener>();

  private visualTimeMs = 0;
  private eventCursor = 0;
  /** 顿帧剩余真实时间（ms）：独立于视觉时钟，按 realDtMs 递减。 */
  private hitstopRemainingMs = 0;
  private speed: PlaybackSpeed;
  private playing: boolean;
  private finished: boolean;

  constructor(options: BattlePlayerOptions) {
    this.frames = options.frames;
    this.events = options.events ?? [];
    this.tickMs =
      typeof options.tickMs === 'number' &&
      Number.isFinite(options.tickMs) &&
      options.tickMs > 0
        ? options.tickMs
        : DEFAULT_TICK_MS;
    this.speed =
      typeof options.speed === 'number' && isPlaybackSpeed(options.speed)
        ? options.speed
        : DEFAULT_SPEED;
    this.durationMs = resolveDurationMs(this.frames, this.tickMs);
    this.finished = this.durationMs <= 0;
    this.playing = options.autoPlay === true && this.durationMs > 0;
  }

  /** 播放总时长（ms），等于末帧 timeMs + 一个逻辑帧步长。 */
  getDurationMs(): number {
    return this.durationMs;
  }

  /** 当前视觉时间（ms）。 */
  getProgressMs(): number {
    return this.visualTimeMs;
  }

  getSpeed(): PlaybackSpeed {
    return this.speed;
  }

  /** 当前剩余顿帧时长（真实时间 ms）。 */
  getHitstopRemainingMs(): number {
    return this.hitstopRemainingMs;
  }

  /** 是否处于顿帧冻结中。 */
  isHitstopped(): boolean {
    return this.hitstopRemainingMs > 0;
  }

  /**
   * 请求顿帧：冻结 visualTimeMs 推进，但顿帧计时按真实帧间隔消耗。
   * 传入未缩放的基准毫秒数，内部按当前倍速缩放并对残留顿帧取较大值（不叠加）。
   */
  requestHitstop(baseDurationMs: number): void {
    const scaled = scaleHitstopMs(baseDurationMs, this.speed);
    if (scaled <= 0) return;
    this.hitstopRemainingMs = Math.max(this.hitstopRemainingMs, scaled);
  }

  isPlaying(): boolean {
    return this.playing;
  }

  isFinished(): boolean {
    return this.finished;
  }

  /** 当前低频控制状态快照。 */
  getState(): BattlePlayerState {
    return {
      playing: this.playing,
      finished: this.finished,
      speed: this.speed,
      progressMs: this.visualTimeMs,
      durationMs: this.durationMs,
    };
  }

  /** 开始/继续播放；已播完时自动静默重置并从头重播。 */
  play(): void {
    if (this.durationMs <= 0 || this.playing) return;
    if (this.finished) {
      this.visualTimeMs = 0;
      this.eventCursor = 0;
      this.hitstopRemainingMs = 0;
      this.finished = false;
      this.emitReset('replay');
    }
    this.playing = true;
    this.emitState();
  }

  /** 暂停播放（保留当前视觉时间与事件游标）。 */
  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.emitState();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** 从头开始重播（静默重置事件游标与顿帧，事件在后续推进时重新派发一次）。 */
  restart(): void {
    this.visualTimeMs = 0;
    this.eventCursor = 0;
    this.hitstopRemainingMs = 0;
    this.finished = this.durationMs <= 0;
    this.playing = this.durationMs > 0;
    this.emitReset('replay');
    this.emitState();
  }

  /** 从头重播（restart 的语义化别名）。 */
  replay(): void {
    this.restart();
  }

  /** 切换倍速（仅接受 0.5 / 1 / 2 / 4）。 */
  setSpeed(speed: PlaybackSpeed): void {
    if (!isPlaybackSpeed(speed) || speed === this.speed) return;
    this.speed = speed;
    this.emitState();
  }

  /** 拖拽时间轴：钳位到 [0, durationMs]，静默跳过已经过去的事件并清空顿帧。 */
  seek(timeMs: number): void {
    if (!Number.isFinite(timeMs)) return;
    const target = Math.min(Math.max(timeMs, 0), this.durationMs);
    this.visualTimeMs = target;
    this.hitstopRemainingMs = 0;

    let cursor = 0;
    while (cursor < this.events.length && this.events[cursor]!.timeMs <= target) {
      cursor += 1;
    }
    this.eventCursor = cursor;

    if (this.durationMs <= 0 || target >= this.durationMs) {
      this.finished = this.durationMs > 0;
      this.playing = false;
    } else {
      this.finished = false;
    }
    this.emitReset('seek');
    this.emitState();
  }

  /**
   * 按真实帧间隔推进视觉时钟（由 60fps ticker 调用）。
   * 顿帧期间先按 realDtMs 消耗顿帧余额并冻结 visualTimeMs；余额耗尽后的剩余帧才推进视觉时间。
   * 常规逐帧推进不触发状态订阅，仅在到达终点结束时通知一次。
   */
  advance(realDtMs: number): void {
    if (!this.playing || this.durationMs <= 0) return;
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;

    let availableRealMs = realDtMs;
    if (this.hitstopRemainingMs > 0) {
      const consumed = Math.min(this.hitstopRemainingMs, availableRealMs);
      this.hitstopRemainingMs -= consumed;
      availableRealMs -= consumed;
      if (availableRealMs <= 0) {
        this.hitstopRemainingMs = Math.max(0, this.hitstopRemainingMs);
        return;
      }
    }

    const nextTime = this.visualTimeMs + availableRealMs * this.speed;
    if (nextTime >= this.durationMs) {
      this.visualTimeMs = this.durationMs;
      this.dispatchEventsUpTo(this.durationMs);
      this.playing = false;
      this.finished = true;
      this.emitState();
      return;
    }

    this.visualTimeMs = nextTime;
    this.dispatchEventsUpTo(this.visualTimeMs);
  }

  /** 采样当前视觉时间对应的插值帧（纯函数委托 interpolator）。 */
  sample(): InterpolatedFrame | null {
    return interpolateFrames(this.frames, this.visualTimeMs, this.tickMs);
  }

  /** 订阅离散战斗事件（按 timeMs 顺序逐条派发，每条仅派发一次）。 */
  onEvent(listener: BattleEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /**
   * 订阅静默重置（seek / restart / replay / 终局后再次 play）。
   * 回调触发时视觉时钟、事件游标与顿帧均已清空，被跨过的历史事件不会补发。
   */
  onReset(listener: BattlePlayerResetListener): () => void {
    this.resetListeners.add(listener);
    return () => {
      this.resetListeners.delete(listener);
    };
  }

  /** 订阅低频控制状态变化（播放/暂停/倍速/拖拽/重播/结束）。 */
  subscribe(listener: BattlePlayerStateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private dispatchEventsUpTo(targetTimeMs: number): void {
    while (
      this.eventCursor < this.events.length &&
      this.events[this.eventCursor]!.timeMs <= targetTimeMs
    ) {
      const event = this.events[this.eventCursor]!;
      this.eventCursor += 1;
      if (this.eventListeners.size === 0) continue;
      for (const listener of [...this.eventListeners]) {
        listener(event);
      }
    }
  }

  private emitReset(reason: BattlePlayerResetReason): void {
    if (this.resetListeners.size === 0) return;
    for (const listener of [...this.resetListeners]) {
      listener(reason);
    }
  }

  private emitState(): void {
    if (this.stateListeners.size === 0) return;
    const state = this.getState();
    for (const listener of [...this.stateListeners]) {
      listener(state);
    }
  }
}
