import type { AssetEntry } from './assetManifest';
import { getPlaceholderGrid, type PixelGrid } from './placeholderSpec';

/**
 * 将低分辨率像素网格绘制到离屏 Canvas（每格 1 画布像素）。
 * 渲染层再以最近邻采样放大到世界显示尺寸，保证像素锐利、零双线性糊边。
 */
export function pixelGridToCanvas(grid: PixelGrid): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, grid.width);
  canvas.height = Math.max(1, grid.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable for placeholder texture');
  }
  ctx.imageSmoothingEnabled = false;
  const image = ctx.createImageData(grid.width, grid.height);
  const data = image.data;
  for (let i = 0; i < grid.colors.length; i++) {
    const color = grid.colors[i];
    if (color === null || color === undefined) continue;
    const offset = i * 4;
    data[offset] = (color >> 16) & 0xff;
    data[offset + 1] = (color >> 8) & 0xff;
    data[offset + 2] = color & 0xff;
    data[offset + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** 按资产清单条目生成程序占位 Canvas。 */
export function createPlaceholderCanvas(entry: AssetEntry): HTMLCanvasElement {
  return pixelGridToCanvas(getPlaceholderGrid(entry));
}
