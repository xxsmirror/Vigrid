import { Container, Graphics, Sprite, Text, TextStyle, type Texture } from 'pixi.js';
import {
  HERO_BODY_DISPLAY,
  SLASH_ARC_PIVOT_X,
  SUMMON_BODY_DISPLAY,
} from '../assets/assetManifest';
import { afterimageAlpha, type Afterimage } from './afterimage';
import { crossStarAlpha, crossStarScale } from './crossStar';
import { dustAlpha, type DustParticle } from './landingDust';
import type { HitFeelDirector } from './hitFeelDirector';
import {
  particleAlpha,
  ringAlpha,
  ringRadius,
  type Particle,
} from './particles';
import { slashArcAlpha, slashArcScale } from './slashArc';
import { VFX_CONFIG, type FloatingTextKind } from './vfxConfig';

const TEXT_STYLE_KINDS: readonly FloatingTextKind[] = [
  'normal',
  'crit',
  'graze',
  'shield',
  'trauma',
  'heal',
];

const TEXT_FONT_FAMILY =
  '"Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
const MAX_POOLED_TEXTS_PER_KIND = 16;
const MAX_POOLED_SPRITES = 48;
const TEXT_STROKE_WIDTH = 3;

/** 渲染层所需的共享纹理（归 AssetRegistry 所有，本层只读不销毁）。 */
export interface VfxTextures {
  readonly slashArc: Texture | null;
  readonly hitStar: Texture | null;
  readonly getBodyTexture: (archetypeId: string) => Texture | null;
}

interface ActiveTextView {
  readonly text: Text;
  readonly kind: FloatingTextKind;
}

function createTextStyle(kind: FloatingTextKind): TextStyle {
  const style = VFX_CONFIG.floatingText.styles[kind];
  return new TextStyle({
    fontFamily: TEXT_FONT_FAMILY,
    fontSize: style.fontSizePx,
    fontWeight: style.fontWeight,
    fill: style.color,
    stroke: { color: style.strokeColor, width: TEXT_STROKE_WIDTH },
    align: 'center',
  });
}

function drawSpark(graphics: Graphics, particle: Particle, alpha: number): void {
  const speed = Math.hypot(particle.vx, particle.vy);
  const halfLength = particle.sizePx * 2.2;
  if (speed > 1e-3) {
    const nx = particle.vx / speed;
    const ny = particle.vy / speed;
    graphics
      .moveTo(particle.x - nx * halfLength, particle.y - ny * halfLength)
      .lineTo(particle.x + nx * halfLength, particle.y + ny * halfLength)
      .stroke({
        width: Math.max(1, particle.sizePx * 0.8),
        color: particle.color,
        alpha,
      });
    return;
  }
  graphics.circle(particle.x, particle.y, particle.sizePx).fill({
    color: particle.color,
    alpha,
  });
}

function drawShard(graphics: Graphics, particle: Particle, alpha: number): void {
  const cos = Math.cos(particle.rotationRad);
  const sin = Math.sin(particle.rotationRad);
  const size = particle.sizePx;
  const points = [
    particle.x + cos * size,
    particle.y + sin * size,
    particle.x - sin * size * 0.55,
    particle.y + cos * size * 0.55,
    particle.x - cos * size,
    particle.y - sin * size,
    particle.x + sin * size * 0.55,
    particle.y - cos * size * 0.55,
  ];
  graphics.poly(points, true).fill({ color: particle.color, alpha });
}

function drawDebris(graphics: Graphics, particle: Particle, alpha: number): void {
  const cos = Math.cos(particle.rotationRad);
  const sin = Math.sin(particle.rotationRad);
  const size = particle.sizePx * 0.85;
  const points = [
    particle.x + cos * size - sin * size,
    particle.y + sin * size + cos * size,
    particle.x - cos * size - sin * size,
    particle.y - sin * size + cos * size,
    particle.x - cos * size + sin * size,
    particle.y - sin * size - cos * size,
    particle.x + cos * size + sin * size,
    particle.y + sin * size - cos * size,
  ];
  graphics.poly(points, true).fill({ color: particle.color, alpha });
}

function drawDust(graphics: Graphics, particle: DustParticle, alpha: number): void {
  const rx = Math.max(1, particle.sizePx);
  const ry = Math.max(0.8, particle.sizePx * particle.flatten);
  graphics.ellipse(particle.x, particle.y, rx, ry).fill({
    color: particle.color,
    alpha,
  });
}

/**
 * PixiJS v8 特效渲染层：
 * - groundContainer 位于角色层之下：落地烟尘（横向扩散的地面伪 Z 轴反馈）；
 * - container 位于角色层之上：残影 → 近战巨型刀光 → 远程施法/命中星芒 → 扩散环/粒子 → 分类飘字；
 * - 所有贴图 Sprite 走对象池（零逐帧节点分配），仅引用共享纹理、销毁时不销毁纹理；
 * - 仅从 HitFeelDirector 读取纯数据状态，不参与逻辑计算。
 */
export class VfxLayer {
  /** 角色层之上的主特效容器。 */
  readonly container = new Container();
  /** 角色层之下的地面特效容器（落地烟尘）。 */
  readonly groundContainer = new Container();

  private readonly afterimageLayer = new Container();
  private readonly arcLayer = new Container();
  private readonly starLayer = new Container();
  private readonly effects = new Graphics();
  private readonly textLayer = new Container();
  private readonly dustGraphics = new Graphics();

  private readonly textures: VfxTextures | null;
  private readonly textStyles = new Map<FloatingTextKind, TextStyle>();
  private readonly textPools = new Map<FloatingTextKind, Text[]>();
  private readonly activeTexts = new Map<number, ActiveTextView>();
  private readonly liveIds = new Set<number>();

  private readonly activeAfterimages = new Map<number, Sprite>();
  private readonly activeArcs = new Map<number, Sprite>();
  private readonly activeStars = new Map<number, Sprite>();
  private readonly afterimagePool: Sprite[] = [];
  private readonly arcPool: Sprite[] = [];
  private readonly starPool: Sprite[] = [];

  private destroyed = false;

  constructor(textures: VfxTextures | null = null) {
    this.textures = textures;
    this.container.eventMode = 'none';
    this.groundContainer.eventMode = 'none';
    this.container.addChild(
      this.afterimageLayer,
      this.arcLayer,
      this.starLayer,
      this.effects,
      this.textLayer,
    );
    this.groundContainer.addChild(this.dustGraphics);
    for (const layer of [this.afterimageLayer, this.arcLayer, this.starLayer, this.effects, this.textLayer]) {
      layer.eventMode = 'none';
    }
    this.dustGraphics.eventMode = 'none';
    for (const kind of TEXT_STYLE_KINDS) {
      this.textStyles.set(kind, createTextStyle(kind));
      this.textPools.set(kind, []);
    }
  }

  /** 每个渲染帧同步导演状态（世界坐标，随竞技场缩放）。 */
  render(director: HitFeelDirector): void {
    if (this.destroyed) return;
    this.drawDust(director);
    this.syncAfterimages(director);
    this.syncArcs(director);
    this.syncStars(director);
    this.drawEffects(director);
    this.syncTexts(director);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    const destroySprite = (sprite: Sprite): void => {
      sprite.destroy({ texture: false, textureSource: false });
    };
    for (const [, sprite] of this.activeAfterimages) destroySprite(sprite);
    for (const [, sprite] of this.activeArcs) destroySprite(sprite);
    for (const [, sprite] of this.activeStars) destroySprite(sprite);
    for (const sprite of this.afterimagePool) destroySprite(sprite);
    for (const sprite of this.arcPool) destroySprite(sprite);
    for (const sprite of this.starPool) destroySprite(sprite);
    this.activeAfterimages.clear();
    this.activeArcs.clear();
    this.activeStars.clear();
    this.afterimagePool.length = 0;
    this.arcPool.length = 0;
    this.starPool.length = 0;

    for (const [, view] of this.activeTexts) {
      view.text.destroy({ texture: true, textureSource: true });
    }
    this.activeTexts.clear();
    this.liveIds.clear();

    for (const [, pool] of this.textPools) {
      for (const text of pool) {
        text.destroy({ texture: true, textureSource: true });
      }
      pool.length = 0;
    }
    for (const [, style] of this.textStyles) {
      style.destroy();
    }
    this.textStyles.clear();
    this.textPools.clear();
    this.groundContainer.destroy({ children: true });
    this.container.destroy({ children: true });
  }

  private syncAfterimages(director: HitFeelDirector): void {
    const images = director.getAfterimages();
    const live = this.liveIds;
    live.clear();

    for (const image of images) {
      live.add(image.id);
      const alpha = afterimageAlpha(image);
      if (alpha <= 0.01) continue;
      const texture = this.textures?.getBodyTexture(image.archetypeId) ?? null;
      if (!texture) continue;

      let sprite = this.activeAfterimages.get(image.id);
      if (!sprite) {
        sprite = this.acquireSprite(this.afterimagePool, this.afterimageLayer, texture);
        sprite.anchor.set(0.5, 1);
        this.activeAfterimages.set(image.id, sprite);
      } else if (sprite.texture !== texture) {
        sprite.texture = texture;
      }
      this.applyAfterimage(sprite, image, texture, alpha);
    }

    for (const [id, sprite] of this.activeAfterimages) {
      if (live.has(id)) continue;
      this.afterimageLayer.removeChild(sprite);
      this.releaseSprite(this.afterimagePool, sprite);
      this.activeAfterimages.delete(id);
    }
  }

  private applyAfterimage(
    sprite: Sprite,
    image: Afterimage,
    texture: Texture,
    alpha: number,
  ): void {
    const isSummon = image.archetypeId === 'SUMMON';
    const display = isSummon ? SUMMON_BODY_DISPLAY : HERO_BODY_DISPLAY;
    const cfg = VFX_CONFIG.afterimage;
    const baseScaleX = (display.width / Math.max(1, texture.width)) * cfg.scale;
    const baseScaleY = (display.height / Math.max(1, texture.height)) * cfg.scale;
    sprite.visible = true;
    sprite.position.set(image.x, image.y - image.z);
    sprite.scale.set(baseScaleX * image.facingSign, baseScaleY);
    sprite.tint = image.color;
    sprite.alpha = alpha;
  }

  private syncArcs(director: HitFeelDirector): void {
    const arcs = director.getSlashArcs();
    const texture = this.textures?.slashArc ?? null;
    const live = this.liveIds;
    live.clear();

    if (texture) {
      for (const arc of arcs) {
        live.add(arc.id);
        const alpha = slashArcAlpha(arc);
        if (alpha <= 0.01) continue;
        let sprite = this.activeArcs.get(arc.id);
        if (!sprite) {
          sprite = this.acquireSprite(this.arcPool, this.arcLayer, texture);
          sprite.anchor.set(SLASH_ARC_PIVOT_X, 0.5);
          this.activeArcs.set(arc.id, sprite);
        } else if (sprite.texture !== texture) {
          sprite.texture = texture;
        }
        const scale =
          (arc.sizePx * slashArcScale(arc)) / Math.max(1, texture.width);
        sprite.visible = true;
        sprite.position.set(arc.x, arc.y);
        sprite.rotation = arc.angleRad;
        sprite.scale.set(scale);
        sprite.tint = arc.color;
        sprite.alpha = alpha;
      }
    }

    for (const [id, sprite] of this.activeArcs) {
      if (live.has(id)) continue;
      this.arcLayer.removeChild(sprite);
      this.releaseSprite(this.arcPool, sprite);
      this.activeArcs.delete(id);
    }
  }

  private syncStars(director: HitFeelDirector): void {
    const stars = director.getCrossStars();
    const texture = this.textures?.hitStar ?? null;
    const live = this.liveIds;
    live.clear();

    if (texture) {
      for (const star of stars) {
        live.add(star.id);
        const alpha = crossStarAlpha(star);
        if (alpha <= 0.01) continue;
        let sprite = this.activeStars.get(star.id);
        if (!sprite) {
          sprite = this.acquireSprite(this.starPool, this.starLayer, texture);
          sprite.anchor.set(0.5);
          this.activeStars.set(star.id, sprite);
        } else if (sprite.texture !== texture) {
          sprite.texture = texture;
        }
        const scale =
          (star.sizePx * crossStarScale(star)) / Math.max(1, texture.width);
        sprite.visible = true;
        sprite.position.set(star.x, star.y);
        sprite.rotation = 0;
        sprite.scale.set(scale);
        sprite.tint = star.color;
        sprite.alpha = alpha;
      }
    }

    for (const [id, sprite] of this.activeStars) {
      if (live.has(id)) continue;
      this.starLayer.removeChild(sprite);
      this.releaseSprite(this.starPool, sprite);
      this.activeStars.delete(id);
    }
  }

  private drawDust(director: HitFeelDirector): void {
    const g = this.dustGraphics;
    g.clear();
    for (const particle of director.getDustParticles()) {
      const alpha = dustAlpha(particle);
      if (alpha <= 0.01) continue;
      drawDust(g, particle, alpha * 0.85);
    }
  }

  private drawEffects(director: HitFeelDirector): void {
    const g = this.effects;
    g.clear();

    // 扩散环在下，粒子在上。
    for (const ring of director.getRings()) {
      const alpha = ringAlpha(ring);
      const radius = ringRadius(ring);
      if (alpha <= 0.01 || radius <= 0.1) continue;
      g.circle(ring.x, ring.y, radius).stroke({
        width: ring.lineWidthPx,
        color: ring.color,
        alpha,
      });
    }

    for (const particle of director.getParticles()) {
      const alpha = particleAlpha(particle);
      if (alpha <= 0.01) continue;
      if (particle.kind === 'spark') {
        drawSpark(g, particle, alpha);
      } else if (particle.kind === 'shard') {
        drawShard(g, particle, alpha);
      } else {
        drawDebris(g, particle, alpha);
      }
    }
  }

  private syncTexts(director: HitFeelDirector): void {
    const items = director.getFloatingTexts();
    const live = this.liveIds;
    live.clear();

    for (const item of items) {
      live.add(item.id);
      let view = this.activeTexts.get(item.id);
      if (!view) {
        const style = this.textStyles.get(item.kind);
        if (!style) continue;
        const text = this.acquireText(item.kind, style, item.text);
        text.position.set(item.x, item.y);
        text.scale.set(item.scale);
        text.alpha = item.alpha;
        this.textLayer.addChild(text);
        view = { text, kind: item.kind };
        this.activeTexts.set(item.id, view);
        continue;
      }
      view.text.position.set(item.x, item.y);
      view.text.scale.set(item.scale);
      view.text.alpha = item.alpha;
    }

    for (const [id, view] of this.activeTexts) {
      if (live.has(id)) continue;
      this.textLayer.removeChild(view.text);
      this.releaseText(view.kind, view.text);
      this.activeTexts.delete(id);
    }
  }

  private acquireSprite(
    pool: Sprite[],
    layer: Container,
    texture: Texture,
  ): Sprite {
    const pooled = pool.pop();
    const sprite = pooled ?? new Sprite(texture);
    sprite.texture = texture;
    sprite.eventMode = 'none';
    sprite.visible = true;
    sprite.rotation = 0;
    sprite.alpha = 1;
    layer.addChild(sprite);
    return sprite;
  }

  private releaseSprite(pool: Sprite[], sprite: Sprite): void {
    sprite.visible = false;
    sprite.tint = 0xffffff;
    sprite.alpha = 1;
    if (pool.length < MAX_POOLED_SPRITES) {
      pool.push(sprite);
      return;
    }
    sprite.destroy({ texture: false, textureSource: false });
  }

  private acquireText(kind: FloatingTextKind, style: TextStyle, content: string): Text {
    const pool = this.textPools.get(kind);
    const pooled = pool && pool.length > 0 ? pool.pop() : undefined;
    if (pooled) {
      pooled.text = content;
      pooled.visible = true;
      return pooled;
    }
    const text = new Text({ text: content, style });
    text.anchor.set(0.5);
    text.eventMode = 'none';
    return text;
  }

  private releaseText(kind: FloatingTextKind, text: Text): void {
    const pool = this.textPools.get(kind);
    if (pool && pool.length < MAX_POOLED_TEXTS_PER_KIND) {
      text.alpha = 1;
      text.scale.set(1);
      pool.push(text);
      return;
    }
    text.destroy({ texture: true, textureSource: true });
  }
}
