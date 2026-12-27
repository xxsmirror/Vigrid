import { Application, Container, Graphics, Sprite, type Ticker, type Texture } from 'pixi.js';
import { BALANCE } from '../../config/balance';
import type { ArenaConfig } from '../../types/spatial';
import type {
  InterpolatedFrame,
  InterpolatedUnit,
} from '../playback/interpolator';
import {
  computeFloorCoverLayout,
  computePillarDiameter,
  PILLAR_ANCHOR_Y,
} from './assets/arenaLayout';
import { AssetRegistry } from './assets/assetLoader';
import {
  getArenaFloorEntry,
  getArenaPillarEntry,
  getUnitBodyEntry,
  getUnitWeaponEntry,
} from './assets/assetManifest';
import { UnitRig } from './rig/UnitRig';
import type { HitFeelDirector } from './vfx/hitFeelDirector';
import {
  computeProjectileScale,
  resolveProjectileRotation,
  resolveProjectileTint,
} from './vfx/projectileView';
import { VfxLayer } from './vfx/VfxLayer';

const BACKGROUND_COLOR = 0x09090b;
const FLOOR_FALLBACK_COLOR = 0x3b352f;
const BOUNDARY_COLOR = 0x1c1917;
const BOUNDARY_HIGHLIGHT_COLOR = 0x8a7a5c;
const PROJECTILE_FALLBACK_COLOR = 0xfde047;
const MAX_FRAME_DELTA_MS = 100;
const STAGE_PADDING = 24;
const SUMMON_ARCHETYPE_ID = 'SUMMON';

const TEAM_COLORS: ReadonlyMap<string, number> = new Map([
  ['team-a', 0x38bdf8],
  ['team-b', 0xfb7185],
]);
const FALLBACK_TEAM_COLORS: readonly number[] = [
  0xf59e0b,
  0xa78bfa,
  0x34d399,
  0xf472b6,
];

export interface ArenaAppOptions {
  readonly container: HTMLElement;
  readonly arena: ArenaConfig;
  /** 打击感总导演：提供震屏偏移、受击闪白强度与舞台特效状态。 */
  readonly vfx: HitFeelDirector;
  /**
   * 每个渲染帧调用：入参为受钳位的真实帧间隔（ms）。
   * 调用方通常在这里推进 BattlePlayer 并返回当前插值帧。
   */
  readonly sample: (deltaMs: number) => InterpolatedFrame | null;
}

function resolveTeamColor(teamId: string): number {
  const preset = TEAM_COLORS.get(teamId);
  if (preset !== undefined) return preset;
  let hash = 0;
  for (let i = 0; i < teamId.length; i++) {
    hash = (Math.imul(hash, 31) + teamId.charCodeAt(i)) >>> 0;
  }
  return (
    FALLBACK_TEAM_COLORS[hash % FALLBACK_TEAM_COLORS.length] ??
    PROJECTILE_FALLBACK_COLOR
  );
}

function createNearestSprite(texture: Texture): Sprite {
  const sprite = new Sprite(texture);
  sprite.eventMode = 'none';
  return sprite;
}

/**
 * PixiJS v8 竞技场渲染宿主。
 * - 静态层：热插拔像素底图（缺失自动降级程序占位）+ 边界与石柱；
 * - 动态层：二段式像素骨架 UnitRig（身体 + 独立武器 + 地面阴影 + 阵营光环）与弹道；
 * - 特效层：落地烟尘（角色层之下）与刀光 / 星芒 / 残影 / 粒子 / 飘字（角色层之上）；
 * - 逐帧更新只在本类 ticker 回调内完成，不触碰 React 状态。
 */
export class ArenaApp {
  private readonly options: ArenaAppOptions;
  private readonly assets = new AssetRegistry();

  private app: Application | null = null;
  private world: Container | null = null;
  private unitLayer: Container | null = null;
  private projectileLayer: Container | null = null;
  private vfxLayer: VfxLayer | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly arenaSprites: Sprite[] = [];
  private worldBaseX = 0;
  private worldBaseY = 0;
  private worldScale = 1;

  private readonly unitRigs = new Map<string, UnitRig>();
  private readonly projectileViews = new Map<string, Sprite>();
  private readonly archetypeByUnitId = new Map<string, string>();
  private readonly liveIds = new Set<string>();

  private visualClockMs = 0;
  private initStarted = false;
  private initialized = false;
  private destroyed = false;

  constructor(options: ArenaAppOptions) {
    this.options = options;
  }

  async init(): Promise<void> {
    if (this.destroyed || this.initStarted) return;
    this.initStarted = true;

    const host = this.options.container;
    const size = this.measureHost(host);
    const assets = this.assets;
    const app = new Application();
    await Promise.all([
      app.init({
        width: size.width,
        height: size.height,
        background: BACKGROUND_COLOR,
        // 像素风必须关闭抗锯齿，配合 nearest 采样保持硬边。
        antialias: false,
        autoDensity: true,
        resolution: Math.min(2, Math.max(1, window.devicePixelRatio || 1)),
        preference: 'webgl',
      }),
      assets.loadAll(),
    ]);

    if (this.destroyed) {
      // React StrictMode 双挂载：init 完成前组件已卸载，立刻销毁局部实例，
      // 不挂载 Canvas，避免残留双 Canvas 或泄漏 WebGL 上下文。
      assets.destroy();
      app.destroy(
        { removeView: true },
        { children: true, texture: false, textureSource: false, context: true },
      );
      return;
    }

    const canvas = app.canvas as HTMLCanvasElement;
    canvas.style.display = 'block';
    canvas.style.imageRendering = 'pixelated';
    host.appendChild(canvas);

    const world = new Container();
    const groundLayer = new Container();
    const projectileLayer = new Container();
    const unitLayer = new Container();
    const vfxLayer = new VfxLayer({
      slashArc: assets.getSlashArcTexture(),
      hitStar: assets.getHitStarTexture(),
      getBodyTexture: (archetypeId) => assets.getBodyTexture(archetypeId),
    });
    this.drawArena(groundLayer);
    // 世界分层：地面/石柱 → 落地烟尘 → 弹道 → 角色骨架 → 刀光/残影/粒子/飘字。
    world.addChild(
      groundLayer,
      vfxLayer.groundContainer,
      projectileLayer,
      unitLayer,
      vfxLayer.container,
    );
    app.stage.addChild(world);

    this.app = app;
    this.world = world;
    this.unitLayer = unitLayer;
    this.projectileLayer = projectileLayer;
    this.vfxLayer = vfxLayer;
    this.fitWorld();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(host);
    }

    app.ticker.add(this.handleTick);
    this.initialized = true;
  }

  /** seek / replay 静默清场：移除全部角色骨架与弹道，重置动作相位与视觉时钟。 */
  resetStage(): void {
    for (const [, rig] of this.unitRigs) {
      if (this.unitLayer && rig.root.parent === this.unitLayer) {
        this.unitLayer.removeChild(rig.root);
      }
      rig.destroy();
    }
    this.unitRigs.clear();
    for (const [, view] of this.projectileViews) {
      if (this.projectileLayer && view.parent === this.projectileLayer) {
        this.projectileLayer.removeChild(view);
      }
      view.destroy({ context: true });
    }
    this.projectileViews.clear();
    this.archetypeByUnitId.clear();
    this.liveIds.clear();
    this.visualClockMs = 0;
  }

  /** 幂等销毁：断开观察者、移除 ticker、释放骨架/特效与自有资产纹理与 WebGL 上下文。 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.initialized = false;

    const observer = this.resizeObserver;
    this.resizeObserver = null;
    observer?.disconnect();

    for (const [, rig] of this.unitRigs) rig.destroy();
    this.unitRigs.clear();
    for (const [, view] of this.projectileViews) view.destroy({ context: true });
    this.projectileViews.clear();
    this.archetypeByUnitId.clear();
    this.liveIds.clear();

    const vfxLayer = this.vfxLayer;
    this.vfxLayer = null;
    if (vfxLayer) {
      if (this.world) {
        if (vfxLayer.groundContainer.parent === this.world) {
          this.world.removeChild(vfxLayer.groundContainer);
        }
        if (vfxLayer.container.parent === this.world) {
          this.world.removeChild(vfxLayer.container);
        }
      }
      vfxLayer.destroy();
    }

    for (const sprite of this.arenaSprites) {
      sprite.destroy({ texture: false, textureSource: false });
    }
    this.arenaSprites.length = 0;
    // 共享纹理统一由 AssetRegistry 销毁（Sprite 均以 texture:false 释放）。
    this.assets.destroy();

    const app = this.app;
    this.app = null;
    this.world = null;
    this.unitLayer = null;
    this.projectileLayer = null;

    if (!app) return;
    app.ticker.remove(this.handleTick);
    app.ticker.stop();
    app.destroy(
      { removeView: true },
      { children: true, texture: false, textureSource: false, context: true },
    );
  }

  private handleTick = (ticker: Ticker): void => {
    if (this.destroyed || !this.initialized) return;
    const rawDelta = ticker.deltaMS;
    const deltaMs =
      Number.isFinite(rawDelta) && rawDelta > 0
        ? Math.min(MAX_FRAME_DELTA_MS, rawDelta)
        : 0;
    this.visualClockMs += deltaMs;
    // 即使暂停也采样当前帧，保证拖拽进度条/重播后画面立即刷新。
    const frame = this.options.sample(deltaMs);
    if (frame) this.renderFrame(frame);
    this.vfxLayer?.render(this.options.vfx);
    this.applyShake();
  };

  private handleResize = (): void => {
    if (this.destroyed) return;
    const app = this.app;
    if (!app) return;
    const size = this.measureHost(this.options.container);
    app.renderer.resize(size.width, size.height);
    this.fitWorld();
  };

  private measureHost(host: HTMLElement): { width: number; height: number } {
    const rect = host.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width > 0 && height > 0) return { width, height };
    return {
      width: Math.max(1, Math.floor(this.options.arena.width)),
      height: Math.max(1, Math.floor(this.options.arena.height)),
    };
  }

  private fitWorld(): void {
    const app = this.app;
    const world = this.world;
    if (!app || !world) return;
    const screenWidth = app.screen.width;
    const screenHeight = app.screen.height;
    const arena = this.options.arena;
    if (screenWidth <= 0 || screenHeight <= 0) return;

    const availWidth = Math.max(1, screenWidth - STAGE_PADDING * 2);
    const availHeight = Math.max(1, screenHeight - STAGE_PADDING * 2);
    const scale = Math.min(availWidth / arena.width, availHeight / arena.height);
    this.worldScale = scale;
    this.worldBaseX = (screenWidth - arena.width * scale) / 2;
    this.worldBaseY = (screenHeight - arena.height * scale) / 2;
    world.scale.set(scale);
    this.applyShake();
  }

  /** 将方向性震屏偏移叠加到世界容器基准位置上（不改变舞台缩放）。 */
  private applyShake(): void {
    const world = this.world;
    if (!world) return;
    const offset = this.options.vfx.getShakeOffset();
    world.position.set(
      this.worldBaseX + offset.x * this.worldScale,
      this.worldBaseY + offset.y * this.worldScale,
    );
  }

  /** 地面：暖灰石砖星盘像素底图（nearest）+ 边界描边 + 石柱像素贴图。 */
  private drawArena(layer: Container): void {
    const arena = this.options.arena;

      const floorTexture = this.assets.getArenaFloorTexture();
      if (floorTexture) {
        // cover：等比缩放后居中裁切到竞技场矩形，避免星盘被非等比拉伸成椭圆。
        const floor = createNearestSprite(floorTexture);
        const cover = computeFloorCoverLayout(
          arena.width,
          arena.height,
          floorTexture.width,
          floorTexture.height,
        );
        floor.scale.set(cover.scale);
        floor.position.set(cover.offsetX, cover.offsetY);
        const floorMask = new Graphics();
      floorMask
        .rect(0, 0, arena.width, arena.height)
        .fill({ color: 0xffffff });
      layer.addChild(floorMask);
      floor.mask = floorMask;
      layer.addChild(floor);
      this.arenaSprites.push(floor);
    } else {
      const fallback = new Graphics();
      fallback.rect(0, 0, arena.width, arena.height).fill({
        color: FLOOR_FALLBACK_COLOR,
      });
      layer.addChild(fallback);
    }

    // 边界暗描边 + 暗金内描边，压住像素底图边缘。
    const border = new Graphics();
    border
      .rect(0, 0, arena.width, arena.height)
      .stroke({ width: 4, color: BOUNDARY_COLOR, alpha: 1 });
    border
      .rect(2, 2, arena.width - 4, arena.height - 4)
      .stroke({ width: 1, color: BOUNDARY_HIGHLIGHT_COLOR, alpha: 0.55 });
    layer.addChild(border);

    if (arena.pillarsEnabled) {
      const pillarTexture = this.assets.getArenaPillarTexture();
      for (const pillar of arena.pillars) {
        if (pillarTexture) {
          const sprite = createNearestSprite(pillarTexture);
          // 底部中心锚点对齐物理碰撞圆心，3/4 俯视角石柱立面自然立于碰撞圆上。
          sprite.anchor.set(0.5, PILLAR_ANCHOR_Y);
          sprite.position.set(pillar.x, pillar.y);
          const diameter = computePillarDiameter(pillar.radius);
          sprite.width = diameter;
          sprite.height = diameter;
          layer.addChild(sprite);
          this.arenaSprites.push(sprite);
        } else {
          const fallback = new Graphics();
          fallback
            .circle(pillar.x, pillar.y, pillar.radius)
            .fill({ color: 0x57534e });
          layer.addChild(fallback);
        }
      }
    }
  }

  private createRig(unit: InterpolatedUnit): UnitRig | null {
    const bodyTexture = this.assets.getBodyTexture(unit.archetypeId);
    if (!bodyTexture) return null;
    const isSummon = unit.archetypeId === SUMMON_ARCHETYPE_ID;
    const bodyEntry = getUnitBodyEntry(unit.archetypeId);
    const weaponTexture = this.assets.getWeaponTexture(unit.archetypeId);
    const weaponEntry = getUnitWeaponEntry(unit.archetypeId);

    const rig = new UnitRig({
      archetypeId: unit.archetypeId,
      bodyTexture,
      weaponTexture,
      bodyWidth: bodyEntry.displayWidth,
      bodyHeight: bodyEntry.displayHeight,
      weaponWidth: weaponEntry ? weaponEntry.displayWidth : 0,
      weaponHeight: weaponEntry ? weaponEntry.displayHeight : 0,
      teamColor: resolveTeamColor(unit.teamId),
      isSummon,
    });
    return rig;
  }

  private renderFrame(frame: InterpolatedFrame): void {
    const unitLayer = this.unitLayer;
    const projectileLayer = this.projectileLayer;
    if (!unitLayer || !projectileLayer) return;

    const archetypeByUnitId = this.archetypeByUnitId;
    for (const unit of frame.units) {
      archetypeByUnitId.set(unit.id, unit.archetypeId);
    }

    const live = this.liveIds;

    // 单位层（二段式像素骨架）
    live.clear();
    for (const unit of frame.units) {
      live.add(unit.id);
      let rig = this.unitRigs.get(unit.id);
      if (!rig) {
        const created = this.createRig(unit);
        if (!created) continue;
        rig = created;
        this.unitRigs.set(unit.id, rig);
        unitLayer.addChild(rig.root);
      }
      rig.update(
        unit,
        this.visualClockMs,
        this.options.vfx.getFlashStrength(unit.id),
      );
    }
    for (const [id, rig] of this.unitRigs) {
      if (live.has(id)) continue;
      unitLayer.removeChild(rig.root);
      rig.destroy();
      this.unitRigs.delete(id);
    }

    // 弹道层：像素能量弹 Sprite（职业主题色染色 + 速度矢量朝向旋转）
    live.clear();
    const orbTexture = this.assets.getProjectileOrbTexture();
    if (orbTexture) {
      for (const projectile of frame.projectiles) {
        live.add(projectile.id);
        let view = this.projectileViews.get(projectile.id);
        if (!view) {
          view = createNearestSprite(orbTexture);
          view.anchor.set(0.5);
          view.tint = resolveProjectileTint(
            archetypeByUnitId.get(projectile.ownerId),
          );
          this.projectileViews.set(projectile.id, view);
          projectileLayer.addChild(view);
        }
        view.scale.set(computeProjectileScale(projectile.radius, orbTexture.width));
        view.rotation = resolveProjectileRotation(projectile.vx, projectile.vy);
        view.position.set(projectile.x, projectile.y);
      }
    }
    for (const [id, view] of this.projectileViews) {
      if (live.has(id)) continue;
      projectileLayer.removeChild(view);
      view.destroy({ texture: false, textureSource: false, context: true });
      this.projectileViews.delete(id);
    }
  }
}
