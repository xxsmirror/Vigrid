import { CanvasSource, ImageSource, Texture } from 'pixi.js';
import {
  ASSET_BASE_PATH,
  ASSET_LOAD_TIMEOUT_MS,
  ASSET_MANIFEST,
  getArenaFloorEntry,
  getArenaPillarEntry,
  getHitStarEntry,
  getProjectileOrbEntry,
  getSlashArcEntry,
  getUnitBodyEntry,
  getUnitWeaponEntry,
  type AssetEntry,
} from './assetManifest';
import {
  resolveAssetWithFallback,
  type AssetSourceKind,
} from './assetFallback';
import { createPlaceholderCanvas } from './pixelPlaceholder';

/**
 * PixiJS v8 热插拔资产加载器。
 *
 * - 启动时并发尝试加载 `public/assets/` 下约定的 PNG；
 * - 所有纹理源显式 `scaleMode: 'nearest'` + 关闭 mipmap，保证像素锐利；
 * - 任何 PNG 缺失 / 404 / 超时都会静默降级为程序占位贴图，不报错、不阻塞。
 */

function createNearestTextureFromCanvas(canvas: HTMLCanvasElement): Texture {
  const source = new CanvasSource({
    resource: canvas,
    scaleMode: 'nearest',
    autoGenerateMipmaps: false,
  });
  return new Texture({ source });
}

function loadImageElement(
  url: string,
  timeoutMs: number,
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const image = new Image();
    let settled = false;

    const finish = (value: HTMLImageElement | null): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(value);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        finish(image);
      } else {
        finish(null);
      }
    };
    image.onerror = () => finish(null);
    image.src = url;
  });
}

async function loadExternalTexture(
  url: string,
  timeoutMs: number,
): Promise<Texture | null> {
  const image = await loadImageElement(url, timeoutMs);
  if (!image) return null;
  const source = new ImageSource({
    resource: image,
    scaleMode: 'nearest',
    autoGenerateMipmaps: false,
  });
  return new Texture({ source });
}

function createPlaceholderTexture(entry: AssetEntry): Texture {
  return createNearestTextureFromCanvas(createPlaceholderCanvas(entry));
}

export class AssetRegistry {
  private readonly textures = new Map<string, Texture>();
  private readonly sources = new Map<string, AssetSourceKind>();
  private loaded = false;
  private destroyed = false;

  /** 并发加载全部清单资产；失败项静默降级占位。可重复调用（幂等）。 */
  async loadAll(basePath: string = ASSET_BASE_PATH): Promise<void> {
    if (this.loaded || this.destroyed) return;
    const results = await Promise.all(
      ASSET_MANIFEST.map((entry) =>
        resolveAssetWithFallback<Texture>(entry, basePath, {
          tryLoad: (url) => loadExternalTexture(url, ASSET_LOAD_TIMEOUT_MS),
          createPlaceholder: (target) => createPlaceholderTexture(target),
        }),
      ),
    );
    if (this.destroyed) {
      for (const result of results) {
        result.value.destroy(true);
      }
      return;
    }
    for (const result of results) {
      // 强制最近邻采样 + 关闭 mipmap（含投射物能量弹），保持硬边像素锐利。
      result.value.source.scaleMode = 'nearest';
      result.value.source.autoGenerateMipmaps = false;
      result.value.source.update();
      this.textures.set(result.entry.id, result.value);
      this.sources.set(result.entry.id, result.source);
    }
    this.loaded = true;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  get loadedCount(): number {
    return this.textures.size;
  }

  getTexture(id: string): Texture | null {
    return this.textures.get(id) ?? null;
  }

  getSourceKind(id: string): AssetSourceKind | null {
    return this.sources.get(id) ?? null;
  }

  getBodyTexture(archetypeId: string): Texture | null {
    return this.textures.get(getUnitBodyEntry(archetypeId).id) ?? null;
  }

  getWeaponTexture(archetypeId: string): Texture | null {
    const entry = getUnitWeaponEntry(archetypeId);
    if (!entry) return null;
    return this.textures.get(entry.id) ?? null;
  }

  getArenaFloorTexture(): Texture | null {
    return this.textures.get(getArenaFloorEntry().id) ?? null;
  }

  getArenaPillarTexture(): Texture | null {
    return this.textures.get(getArenaPillarEntry().id) ?? null;
  }

  getSlashArcTexture(): Texture | null {
    return this.textures.get(getSlashArcEntry().id) ?? null;
  }

  getHitStarTexture(): Texture | null {
    return this.textures.get(getHitStarEntry().id) ?? null;
  }

  getProjectileOrbTexture(): Texture | null {
    return this.textures.get(getProjectileOrbEntry().id) ?? null;
  }

  /** 销毁全部自有纹理（渲染对象必须仅引用而不销毁这些共享纹理）。 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const [, texture] of this.textures) {
      texture.destroy(true);
    }
    this.textures.clear();
    this.sources.clear();
    this.loaded = false;
  }
}
