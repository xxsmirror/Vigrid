import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BALANCE } from '../config/balance';
import { createUtilityAi } from '../core/ai';
import { runBattle } from '../core/engine';
import { createMulberry32 } from '../core/prng';
import { generateHeroBuild } from '../core/roster';
import type { PersonalityProfile } from '../types/ai';
import type { BattleReplayResult } from '../types/snapshot';
import type { ArchetypeId } from '../types/skills';
import {
  BattlePlayer,
  type BattlePlayerState,
  type PlaybackSpeed,
} from './playback/BattlePlayer';
import { ArenaApp } from './stage/ArenaApp';
import { HitFeelDirector } from './stage/vfx/hitFeelDirector';
import { PlaybackControls } from './ui/PlaybackControls';

const DEFAULT_SEED = 20260101;
const HERO_A_ARCHETYPE: ArchetypeId = 'WARRIOR';
const HERO_B_ARCHETYPE: ArchetypeId = 'MAGE';
const SIDE_A_X = 140;
const SIDE_B_X = 660;
const SIDE_Y = 250;
/** React 进度条同步节流间隔（10Hz）；60fps 渲染完全在 Pixi ticker 内。 */
const PROGRESS_SYNC_INTERVAL_MS = 100;

/**
 * 与风洞一致的 32 位确定性种子混合（client 层禁止 import sim/runner，此处本地复制）。
 */
function mixSeed(base: number, salt: number): number {
  let h = (base >>> 0) ^ Math.imul(salt + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

interface ReplayBundle {
  readonly seed: number;
  readonly result: BattleReplayResult;
  readonly player: BattlePlayer;
}

/**
 * 先演算后回放：确定性生成双方构筑与 AI，5ms 内拿到完整 20Hz 快照与事件流，
 * 再交给 BattlePlayer 由 PixiJS ticker 以 60fps 驱动。
 */
function buildReplay(seed: number): ReplayBundle {
  const normalized = Math.trunc(seed) >>> 0;
  const buildA = generateHeroBuild(
    HERO_A_ARCHETYPE,
    createMulberry32(mixSeed(normalized, 1)),
    {
      unitId: `${HERO_A_ARCHETYPE.toLowerCase()}-a`,
      teamId: 'team-a',
      x: SIDE_A_X,
      y: SIDE_Y,
      personality: true,
    },
  );
  const buildB = generateHeroBuild(
    HERO_B_ARCHETYPE,
    createMulberry32(mixSeed(normalized, 2)),
    {
      unitId: `${HERO_B_ARCHETYPE.toLowerCase()}-b`,
      teamId: 'team-b',
      x: SIDE_B_X,
      y: SIDE_Y,
      personality: true,
    },
  );

  const profiles: Record<string, PersonalityProfile> = {};
  if (buildA.personality) profiles[buildA.setup.id] = buildA.personality;
  if (buildB.personality) profiles[buildB.setup.id] = buildB.personality;

  const result = runBattle({
    seed: normalized,
    units: [buildA.setup, buildB.setup],
    decisionProvider: createUtilityAi(profiles),
    recordEvents: true,
    recordSnapshots: true,
  });

  const player = new BattlePlayer({
    frames: result.frames,
    events: result.events,
    speed: 1,
    autoPlay: true,
  });

  return { seed: normalized, result, player };
}

function describeOutcome(result: BattleReplayResult): string {
  const winner =
    result.winnerTeamId === 'team-a'
      ? HERO_A_ARCHETYPE
      : result.winnerTeamId === 'team-b'
        ? HERO_B_ARCHETYPE
        : null;
  if (winner === null) return '平局';
  const reason = result.outcome === 'ELIMINATION' ? '击倒' : '超时裁决';
  return `${winner} 胜 · ${reason}`;
}

export function App() {
  const [seed] = useState(DEFAULT_SEED);
  const replay = useMemo(() => buildReplay(seed), [seed]);
  const { player, result } = replay;
  const hostRef = useRef<HTMLDivElement | null>(null);

  const [hud, setHud] = useState<BattlePlayerState>(() => player.getState());

  // 低频控制状态同步：仅播放/暂停/倍速/拖拽/重播/结束等状态变化时触发 React 重渲染。
  useEffect(() => {
    setHud(player.getState());
    return player.subscribe((next) => setHud(next));
  }, [player]);

  // 进度秒数节流同步（10Hz）：60fps 逐帧渲染严禁进入 React。
  useEffect(() => {
    const timer = window.setInterval(() => {
      const progress = player.getProgressMs();
      setHud((prev) =>
        prev.progressMs === progress ? prev : { ...prev, progressMs: progress },
      );
    }, PROGRESS_SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [player]);

  // PixiJS 生命周期：StrictMode 下 effect 会双挂载，ArenaApp 内部保证 await init 后立即销毁迟到实例。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const vfx = new HitFeelDirector({
      arena: BALANCE.arena,
      frames: result.frames,
      seed: replay.seed,
      onHitstopRequest: (durationMs) => player.requestHitstop(durationMs),
    });
    const arena = new ArenaApp({
      container: host,
      arena: BALANCE.arena,
      vfx,
      sample: (deltaMs) => {
        // 双时钟：特效先按真实帧间隔推进（顿帧冻结视觉时钟时仍持续播放），
        // 再推进视觉时钟并采样插值帧；暂停时视觉与特效一同冻结。
        if (player.isPlaying() || player.isFinished()) vfx.update(deltaMs);
        player.advance(deltaMs);
        const frame = player.sample();
        vfx.setFrame(frame);
        return frame;
      },
    });

    // 事件流驱动特效；seek / replay 静默重置，立刻清空残余特效与角色骨架。
    const unsubscribeEvent = player.onEvent((event) => vfx.handleEvent(event));
    const unsubscribeReset = player.onReset(() => {
      vfx.reset();
      arena.resetStage();
    });

    void arena.init().catch((error: unknown) => {
      console.error('[Vigrid] PixiJS arena init failed:', error);
    });

    return () => {
      unsubscribeEvent();
      unsubscribeReset();
      arena.destroy();
    };
  }, [player, result.frames, replay.seed]);

  const handleTogglePlay = useCallback(() => player.toggle(), [player]);
  const handleRestart = useCallback(() => player.restart(), [player]);
  const handleSpeedChange = useCallback(
    (speed: PlaybackSpeed) => player.setSpeed(speed),
    [player],
  );
  const handleSeek = useCallback(
    (timeMs: number) => player.seek(timeMs),
    [player],
  );

  return (
    <main className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-zinc-800 px-4 py-2 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold tracking-[0.4em] text-zinc-300">
            VIGRID
          </span>
          <span className="font-mono text-zinc-500">seed {replay.seed}</span>
        </div>
        <div className="flex items-center gap-2 font-mono">
          <span className="text-sky-400">{HERO_A_ARCHETYPE}</span>
          <span className="text-zinc-600">vs</span>
          <span className="text-rose-400">{HERO_B_ARCHETYPE}</span>
          {hud.finished ? (
            <span className="ml-2 rounded bg-zinc-800 px-2 py-0.5 text-zinc-200">
              {describeOutcome(result)}
            </span>
          ) : null}
        </div>
      </header>

      <section className="min-h-0 flex-1">
        <div ref={hostRef} className="h-full w-full overflow-hidden" />
      </section>

      <PlaybackControls
        progressMs={hud.progressMs}
        durationMs={hud.durationMs}
        playing={hud.playing}
        finished={hud.finished}
        speed={hud.speed}
        onTogglePlay={handleTogglePlay}
        onRestart={handleRestart}
        onSpeedChange={handleSpeedChange}
        onSeek={handleSeek}
      />
    </main>
  );
}
