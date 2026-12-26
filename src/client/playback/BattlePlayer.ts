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

  private visualTimeMs = 0;
  private eventCursor = 0;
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

  /** 开始/继续播放；已播完时自动从头重播。 */
  play(): void {
    if (this.durationMs <= 0 || this.playing) return;
    if (this.finished) {
      this.visualTimeMs = 0;
      this.eventCursor = 0;
      this.finished = false;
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

  /** 从头开始重播（同时重置事件游标，事件将重新派发一次）。 */
  restart(): void {
    this.visualTimeMs = 0;
    this.eventCursor = 0;
    this.finished = this.durationMs <= 0;
    this.playing = this.durationMs > 0;
    this.emitState();
  }

  /** 切换倍速（仅接受 0.5 / 1 / 2 / 4）。 */
  setSpeed(speed: PlaybackSpeed): void {
    if (!isPlaybackSpeed(speed) || speed === this.speed) return;
    this.speed = speed;
    this.emitState();
  }

  /** 拖拽时间轴：钳位到 [0, durationMs]，并跳过已经过去的事件。 */
  seek(timeMs: number): void {
    if (!Number.isFinite(timeMs)) return;
    const target = Math.min(Math.max(timeMs, 0), this.durationMs);
    this.visualTimeMs = target;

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
    this.emitState();
  }

  /**
   * 按真实帧间隔推进视觉时钟（由 60fps ticker 调用）。
   * 常规逐帧推进不触发状态订阅，仅在到达终点结束时通知一次。
   */
  advance(realDtMs: number): void {
    if (!this.playing || this.durationMs <= 0) return;
    if (!Number.isFinite(realDtMs) || realDtMs <= 0) return;

    const nextTime = this.visualTimeMs + realDtMs * this.speed;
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

  private emitState(): void {
    if (this.stateListeners.size === 0) return;
    const state = this.getState();
    for (const listener of [...this.stateListeners]) {
      listener(state);
    }
  }
}
