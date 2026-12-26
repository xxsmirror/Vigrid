import { Application, Container, Graphics, type Ticker } from 'pixi.js';
import { BALANCE } from '../../config/balance';
import type { ArenaConfig } from '../../types/spatial';
import type {
  InterpolatedFrame,
  InterpolatedUnit,
} from '../playback/interpolator';
import type { HitFeelDirector } from './vfx/hitFeelDirector';
import { VfxLayer } from './vfx/VfxLayer';

const BACKGROUND_COLOR = 0x09090b;
const FLOOR_COLOR = 0x111116;
const FLOOR_GRID_COLOR = 0x23232b;
const BOUNDARY_COLOR = 0x52525b;
const PILLAR_COLOR = 0x27272a;
const PILLAR_EDGE_COLOR = 0x71717a;
const DEAD_ALPHA = 0.25;
const HP_BACK_COLOR = 0x18181b;
const HP_FILL_COLOR = 0x4ade80;
const HP_SHIELD_COLOR = 0xe4e4e7;
const PROJECTILE_FALLBACK_COLOR = 0xfde047;
const MAX_FRAME_DELTA_MS = 100;
const STAGE_PADDING = 24;
const HP_BAR_OFFSET = 14;
const FLOOR_GRID_STEP = 100;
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

interface UnitView {
  readonly root: Container;
  readonly body: Graphics;
  /** 受击闪白白色覆盖层（预创建，仅改 alpha/visible）。 */
  readonly flash: Graphics;
  readonly hpBar: Graphics;
  readonly radius: number;
  readonly barWidth: number;
  readonly barHeight: number;
  lastHp: number;
  lastMaxHp: number;
  lastShield: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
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

function unitRadiusOf(unit: InterpolatedUnit): number {
  return unit.archetypeId === SUMMON_ARCHETYPE_ID
    ? BALANCE.spatial.summonRadius
    : BALANCE.spatial.heroRadius;
}

function createUnitView(unit: InterpolatedUnit): UnitView {
  const radius = unitRadiusOf(unit);
  const isSummon = unit.archetypeId === SUMMON_ARCHETYPE_ID;
  const color = resolveTeamColor(unit.teamId);

  const root = new Container();
  const body = new Graphics();
  // 脚底暗圈 → 阵营本体 → 描边 → 朝向指示线（沿本地 +x）。
  body.circle(0, 0, radius + 4).fill({ color: 0x000000, alpha: 0.35 });
  body.circle(0, 0, radius).fill({ color });
  body.circle(0, 0, radius).stroke({ width: 2, color: 0xffffff, alpha: 0.35 });
  body
    .moveTo(radius * 0.35, 0)
    .lineTo(radius + 8, 0)
    .stroke({ width: 3, color: 0xffffff, alpha: 0.85 });
  root.addChild(body);

  // 受击闪白：预建白色覆盖层，逐帧只改 alpha/visible，避免每帧新建滤镜或对象。
  const flash = new Graphics();
  flash.circle(0, 0, radius + 3).fill({ color: 0xffffff, alpha: 1 });
  flash.visible = false;
  flash.alpha = 0;
  root.addChild(flash);

  const hpBar = new Graphics();
  root.addChild(hpBar);

  return {
    root,
    body,
    flash,
    hpBar,
    radius,
    barWidth: isSummon ? 20 : 34,
    barHeight: isSummon ? 3 : 5,
    lastHp: Number.NaN,
    lastMaxHp: Number.NaN,
    lastShield: Number.NaN,
  };
}

function drawHpBar(view: UnitView, hp: number, maxHp: number, shield: number): void {
  const g = view.hpBar;
  const width = view.barWidth;
  const height = view.barHeight;
  const x = -width / 2;
  const y = -(view.radius + HP_BAR_OFFSET);

  g.clear();
  g.rect(x - 1, y - 1, width + 2, height + 2).fill({
    color: HP_BACK_COLOR,
    alpha: 0.9,
  });

  const hpRatio = maxHp > 0 ? clamp(hp / maxHp, 0, 1) : 0;
  if (hpRatio > 0) {
    g.rect(x, y, width * hpRatio, height).fill({ color: HP_FILL_COLOR });
  }

  const shieldRatio = maxHp > 0 ? clamp(shield / maxHp, 0, 1) : 0;
  if (shieldRatio > 0) {
    g.rect(x, y - 4, width * shieldRatio, 2).fill({
      color: HP_SHIELD_COLOR,
      alpha: 0.9,
    });
  }
}

function syncUnitView(
  view: UnitView,
  unit: InterpolatedUnit,
  flashStrength: number,
): void {
  const dead = unit.actionState === 'dead' || unit.hp <= 0;
  view.root.position.set(unit.x, unit.y - unit.z);
  view.body.rotation = unit.facing;
  view.root.alpha = dead ? DEAD_ALPHA : 1;
  view.hpBar.visible = !dead;

  if (dead || !(flashStrength > 0.001)) {
    if (view.flash.visible) {
      view.flash.visible = false;
      view.flash.alpha = 0;
    }
  } else {
    view.flash.visible = true;
    view.flash.alpha = Math.min(1, flashStrength);
  }
  if (dead) return;

  if (
    view.lastHp !== unit.hp ||
    view.lastMaxHp !== unit.maxHp ||
    view.lastShield !== unit.shield
  ) {
    drawHpBar(view, unit.hp, unit.maxHp, unit.shield);
    view.lastHp = unit.hp;
    view.lastMaxHp = unit.maxHp;
    view.lastShield = unit.shield;
  }
}

function createProjectileView(radius: number, color: number): Graphics {
  const g = new Graphics();
  const safeRadius = Math.max(2, radius);
  g.circle(0, 0, safeRadius).fill({ color });
  g.circle(0, 0, safeRadius).stroke({
    width: 1,
    color: 0xffffff,
    alpha: 0.5,
  });
  return g;
}

/**
 * PixiJS v8 最小竞技场渲染宿主。
 * - 静态层：场地面、网格、边界、启用中的石柱；
 * - 动态层：圆形占位小人（阵营配色 + 朝向线 + 头顶血条/护盾条）与弹道圆点；
 * - 逐帧更新只在本类 ticker 回调内完成，不触碰 React 状态。
 */
export class ArenaApp {
  private readonly options: ArenaAppOptions;
  private app: Application | null = null;
  private world: Container | null = null;
  private unitLayer: Container | null = null;
  private projectileLayer: Container | null = null;
  private vfxLayer: VfxLayer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private worldBaseX = 0;
  private worldBaseY = 0;
  private worldScale = 1;

  private readonly unitViews = new Map<string, UnitView>();
  private readonly projectileViews = new Map<string, Graphics>();
  private readonly teamByUnitId = new Map<string, string>();
  private readonly liveIds = new Set<string>();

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
    const app = new Application();
    await app.init({
      width: size.width,
      height: size.height,
      background: BACKGROUND_COLOR,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(2, Math.max(1, window.devicePixelRatio || 1)),
      preference: 'webgl',
    });

    if (this.destroyed) {
      // React StrictMode 双挂载：init 完成前组件已卸载，立刻销毁局部实例，
      // 不挂载 Canvas，避免残留双 Canvas 或泄漏 WebGL 上下文。
      app.destroy(
        { removeView: true },
        { children: true, texture: true, textureSource: true, context: true },
      );
      return;
    }

    const canvas = app.canvas as HTMLCanvasElement;
    canvas.style.display = 'block';
    host.appendChild(canvas);

    const world = new Container();
    const groundLayer = new Container();
    const projectileLayer = new Container();
    const unitLayer = new Container();
    const vfxLayer = new VfxLayer();
    this.drawArena(groundLayer);
    // 世界分层：地面/石柱 → 弹道 → 角色 → 特效与飘字（世界坐标，随缩放）。
    world.addChild(
      groundLayer,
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

  /** 幂等销毁：断开观察者、移除 ticker、释放 stage 子对象与 WebGL 上下文。 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.initialized = false;

    const observer = this.resizeObserver;
    this.resizeObserver = null;
    observer?.disconnect();

    this.unitViews.clear();
    this.projectileViews.clear();
    this.teamByUnitId.clear();
    this.liveIds.clear();

    const vfxLayer = this.vfxLayer;
    this.vfxLayer = null;
    if (vfxLayer) {
      if (this.world && vfxLayer.container.parent === this.world) {
        this.world.removeChild(vfxLayer.container);
      }
      vfxLayer.destroy();
    }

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
      { children: true, texture: true, textureSource: true, context: true },
    );
  }

  private handleTick = (ticker: Ticker): void => {
    if (this.destroyed || !this.initialized) return;
    const rawDelta = ticker.deltaMS;
    const deltaMs =
      Number.isFinite(rawDelta) && rawDelta > 0
        ? Math.min(MAX_FRAME_DELTA_MS, rawDelta)
        : 0;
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

  private drawArena(layer: Container): void {
    const arena = this.options.arena;
    const g = new Graphics();

    g.rect(0, 0, arena.width, arena.height).fill({ color: FLOOR_COLOR });

    for (let x = FLOOR_GRID_STEP; x < arena.width; x += FLOOR_GRID_STEP) {
      g.moveTo(x, 0).lineTo(x, arena.height);
    }
    for (let y = FLOOR_GRID_STEP; y < arena.height; y += FLOOR_GRID_STEP) {
      g.moveTo(0, y).lineTo(arena.width, y);
    }
    g.stroke({ width: 1, color: FLOOR_GRID_COLOR, alpha: 0.6 });

    g.rect(0, 0, arena.width, arena.height).stroke({
      width: 2,
      color: BOUNDARY_COLOR,
      alpha: 1,
    });

    if (arena.pillarsEnabled) {
      for (const pillar of arena.pillars) {
        g.circle(pillar.x, pillar.y, pillar.radius).fill({ color: PILLAR_COLOR });
        g.circle(pillar.x, pillar.y, pillar.radius).stroke({
          width: 2,
          color: PILLAR_EDGE_COLOR,
          alpha: 1,
        });
      }
    }

    layer.addChild(g);
  }

  private renderFrame(frame: InterpolatedFrame): void {
    const unitLayer = this.unitLayer;
    const projectileLayer = this.projectileLayer;
    if (!unitLayer || !projectileLayer) return;

    const teamByUnitId = this.teamByUnitId;
    for (const unit of frame.units) {
      teamByUnitId.set(unit.id, unit.teamId);
    }

    const live = this.liveIds;

    // 单位层
    live.clear();
    for (const unit of frame.units) {
      live.add(unit.id);
      let view = this.unitViews.get(unit.id);
      if (!view) {
        view = createUnitView(unit);
        this.unitViews.set(unit.id, view);
        unitLayer.addChild(view.root);
      }
      syncUnitView(view, unit, this.options.vfx.getFlashStrength(unit.id));
    }
    for (const [id, view] of this.unitViews) {
      if (live.has(id)) continue;
      unitLayer.removeChild(view.root);
      view.root.destroy({
        children: true,
        texture: true,
        textureSource: true,
        context: true,
      });
      this.unitViews.delete(id);
    }

    // 弹道层
    live.clear();
    for (const projectile of frame.projectiles) {
      live.add(projectile.id);
      let view = this.projectileViews.get(projectile.id);
      if (!view) {
        const teamId = teamByUnitId.get(projectile.ownerId);
        const color =
          teamId === undefined
            ? PROJECTILE_FALLBACK_COLOR
            : resolveTeamColor(teamId);
        view = createProjectileView(projectile.radius, color);
        this.projectileViews.set(projectile.id, view);
        projectileLayer.addChild(view);
      }
      view.position.set(projectile.x, projectile.y);
    }
    for (const [id, view] of this.projectileViews) {
      if (live.has(id)) continue;
      projectileLayer.removeChild(view);
      view.destroy({ context: true });
      this.projectileViews.delete(id);
    }
  }
}
