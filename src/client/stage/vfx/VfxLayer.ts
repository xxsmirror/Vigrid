import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import type { HitFeelDirector } from './hitFeelDirector';
import {
  particleAlpha,
  ringAlpha,
  ringRadius,
  type Particle,
} from './particles';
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
const TEXT_STROKE_WIDTH = 3;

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

/**
 * PixiJS v8 特效渲染层：
 * - effects Graphics 每帧重绘扩散环与粒子（对象池零 Pixi 节点分配）；
 * - 飘字按类型复用共享 TextStyle 与 Text 对象池，生命周期结束即回收，避免泄漏；
 * - 仅从 HitFeelDirector 读取纯数据状态，不参与逻辑计算。
 */
export class VfxLayer {
  readonly container = new Container();

  private readonly effects = new Graphics();
  private readonly textLayer = new Container();
  private readonly textStyles = new Map<FloatingTextKind, TextStyle>();
  private readonly textPools = new Map<FloatingTextKind, Text[]>();
  private readonly activeTexts = new Map<number, ActiveTextView>();
  private readonly liveIds = new Set<number>();
  private destroyed = false;

  constructor() {
    this.container.addChild(this.effects, this.textLayer);
    for (const kind of TEXT_STYLE_KINDS) {
      this.textStyles.set(kind, createTextStyle(kind));
      this.textPools.set(kind, []);
    }
    this.effects.eventMode = 'none';
    this.textLayer.eventMode = 'none';
  }

  /** 每个渲染帧同步导演状态（世界坐标，随竞技场缩放）。 */
  render(director: HitFeelDirector): void {
    if (this.destroyed) return;
    this.drawEffects(director);
    this.syncTexts(director);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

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
    this.container.destroy({ children: true });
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
