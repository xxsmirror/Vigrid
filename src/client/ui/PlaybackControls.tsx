import {
  PLAYBACK_SPEEDS,
  type PlaybackSpeed,
} from '../playback/BattlePlayer';

export interface PlaybackControlsProps {
  readonly progressMs: number;
  readonly durationMs: number;
  readonly playing: boolean;
  readonly finished: boolean;
  readonly speed: PlaybackSpeed;
  readonly onTogglePlay: () => void;
  readonly onRestart: () => void;
  readonly onSpeedChange: (speed: PlaybackSpeed) => void;
  readonly onSeek: (timeMs: number) => void;
}

function formatSeconds(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  return `${(safe / 1000).toFixed(2)}s`;
}

export function PlaybackControls({
  progressMs,
  durationMs,
  playing,
  finished,
  speed,
  onTogglePlay,
  onRestart,
  onSpeedChange,
  onSeek,
}: PlaybackControlsProps) {
  const sliderMax = Math.max(1, durationMs);
  const sliderValue = Math.min(Math.max(0, progressMs), sliderMax);
  const primaryLabel = finished ? '重播' : playing ? '暂停' : '播放';
  const handlePrimary = finished ? onRestart : onTogglePlay;

  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-zinc-800 bg-zinc-950/95 px-4 py-2.5 text-xs text-zinc-300">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handlePrimary}
          className="min-w-14 rounded border border-sky-500/60 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 transition-colors hover:bg-sky-500/25"
        >
          {primaryLabel}
        </button>
        <button
          type="button"
          onClick={onRestart}
          className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-zinc-300 transition-colors hover:bg-zinc-800"
        >
          重播
        </button>
      </div>

      <div className="flex items-center gap-1" role="group" aria-label="播放倍速">
        {PLAYBACK_SPEEDS.map((option) => {
          const active = option === speed;
          return (
            <button
              key={option}
              type="button"
              onClick={() => onSpeedChange(option)}
              className={
                active
                  ? 'rounded border border-zinc-400 bg-zinc-200 px-2 py-1 font-mono text-zinc-950'
                  : 'rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-zinc-400 transition-colors hover:bg-zinc-800'
              }
            >
              {option}x
            </button>
          );
        })}
      </div>

      <input
        type="range"
        min={0}
        max={sliderMax}
        step={10}
        value={sliderValue}
        onChange={(event) => onSeek(Number(event.currentTarget.value))}
        aria-label="播放进度"
        className="min-w-40 flex-1 accent-sky-400"
      />

      <span className="w-28 text-right font-mono tabular-nums text-zinc-400">
        {formatSeconds(progressMs)} / {formatSeconds(durationMs)}
      </span>
    </footer>
  );
}
