import type { ArchetypeId } from '../../../types/skills';
import {
  ARCHETYPE_THEMES,
  NEUTRAL_THEME,
  isKnownArchetypeId,
  type ArchetypeTheme,
} from './archetypeTheme';
import { SLASH_ARC_PIVOT_X, type AssetEntry } from './assetManifest';

/**
 * 像素风程序占位贴图规格（纯 TS，零 PixiJS / DOM 依赖）。
 *
 * 所有占位图遵循同一套规则：
 * - 低分辨率像素网格（1 格 = 1 画布像素，由渲染层以最近邻放大）；
 * - 1px 深色外描边（8 邻域扩张，只染透明像素）；
 * - 5 大职业通过轮廓、主辅色与专属武器形状一眼区分。
 */

export interface PixelGrid {
  readonly width: number;
  readonly height: number;
  /** 行优先 RGBA 颜色表；null 表示完全透明。 */
  readonly colors: readonly (number | null)[];
}

export interface PixelArtSpec {
  readonly width: number;
  readonly height: number;
  readonly rows: readonly string[];
  readonly palette: Readonly<Record<string, number>>;
  readonly outlineColor: number;
}

/** 统一 1px 外描边色（偏紫深色，比纯黑更贴合暖灰石砖底图）。 */
export const PIXEL_OUTLINE_COLOR = 0x14121a;

const SKIN_COLOR = 0xf5d0a9;
const DARK_COLOR = 0x1f2430;
const WHITE_COLOR = 0xffffff;
const HANDLE_COLOR = 0x6b4a2f;
const METAL_LIGHT_COLOR = 0xe8edf3;
const METAL_DARK_COLOR = 0x9aa3b2;

const BODY_WIDTH = 12;
const BODY_HEIGHT = 14;
const WEAPON_WIDTH = 12;
const WEAPON_HEIGHT = 6;

/** 底色/暖灰石砖/暗金星盘调色板。 */
const FLOOR_GROUT_COLOR = 0x2e2925;
const FLOOR_BRICK_COLORS: readonly number[] = [
  0x7b7167, 0x847a6f, 0x6f665d, 0x756c62,
];
const FLOOR_RING_GROOVE_COLOR = 0x2a2521;
const FLOOR_GOLD_DEEP_COLOR = 0x6b5228;
const FLOOR_GOLD_MID_COLOR = 0x8f6f33;
const FLOOR_GOLD_BRIGHT_COLOR = 0xc39a4a;
const FLOOR_GOLD_HIGHLIGHT_COLOR = 0xe0c070;
const FLOOR_ASTROLABE_BASE_COLOR = 0x352f28;

const PILLAR_RIM_COLOR = 0x3a332c;
const PILLAR_OUTER_COLOR = 0x6f665d;
const PILLAR_MID_COLOR = 0x847a6f;
const PILLAR_INNER_COLOR = 0x93887a;
const PILLAR_GOLD_DARK_COLOR = 0x8f6f33;
const PILLAR_GOLD_BRIGHT_COLOR = 0xc39a4a;

const SLASH_EDGE_COLOR = 0xffffff;
const SLASH_BODY_COLOR = 0xa8b0bd;
const SLASH_OUTLINE_COLOR = 0x000000;

const STAR_CORE_COLOR = 0xffffff;
const STAR_DIAGONAL_COLOR = 0xfff6cc;

const ORB_OUTLINE_COLOR = 0x141414;
const ORB_TAIL_COLOR = 0x525252;
const ORB_BODY_COLOR = 0x9c9c9c;
const ORB_LIGHT_COLOR = 0xd4d4d4;
const ORB_CORE_COLOR = 0xffffff;

function lightenColor(color: number, amount: number): number {
  const a = Math.max(0, Math.min(1, amount));
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  const nr = Math.round(r + (255 - r) * a);
  const ng = Math.round(g + (255 - g) * a);
  const nb = Math.round(b + (255 - b) * a);
  return (nr << 16) | (ng << 8) | nb;
}

/** 按比例压暗颜色（factor ∈ [0,1]）。 */
function shadeColor(color: number, factor: number): number {
  const f = Math.max(0, Math.min(1, factor));
  const r = Math.round(((color >> 16) & 0xff) * f);
  const g = Math.round(((color >> 8) & 0xff) * f);
  const b = Math.round((color & 0xff) * f);
  return (r << 16) | (g << 8) | b;
}

/** 8 邻域只扩张一圈的 1px 外描边（不覆盖已有像素，不二次级联）。 */
function applyOutline(
  filled: readonly (number | null)[],
  width: number,
  height: number,
  outlineColor: number,
): (number | null)[] {
  const result = filled.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (filled[y * width + x] !== null) continue;
      let touches = false;
      for (let dy = -1; dy <= 1 && !touches; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (filled[ny * width + nx] !== null) {
            touches = true;
            break;
          }
        }
      }
      if (touches) result[y * width + x] = outlineColor;
    }
  }
  return result;
}

/** 字符画 → 像素网格（'.' 透明，未知字符直接抛错以尽早暴露规格笔误）。 */
export function resolvePixelArt(spec: PixelArtSpec): PixelGrid {
  const { width, height, rows, palette, outlineColor } = spec;
  if (rows.length !== height) {
    throw new Error(
      `PixelArt height mismatch: expected ${height}, got ${rows.length}`,
    );
  }
  const filled: (number | null)[] = new Array<number | null>(width * height).fill(
    null,
  );
  for (let y = 0; y < height; y++) {
    const row = rows[y]!;
    if (row.length !== width) {
      throw new Error(
        `PixelArt row ${y} width mismatch: expected ${width}, got ${row.length}`,
      );
    }
    for (let x = 0; x < width; x++) {
      const glyph = row[x]!;
      if (glyph === '.' || glyph === ' ') continue;
      const color = palette[glyph];
      if (color === undefined) {
        throw new Error(
          `PixelArt unknown palette glyph "${glyph}" at row ${y} col ${x}`,
        );
      }
      filled[y * width + x] = color;
    }
  }
  return {
    width,
    height,
    colors: applyOutline(filled, width, height, outlineColor),
  };
}

function buildCharacterPalette(theme: ArchetypeTheme): Record<string, number> {
  return {
    S: SKIN_COLOR,
    K: DARK_COLOR,
    W: WHITE_COLOR,
    H: HANDLE_COLOR,
    M: METAL_LIGHT_COLOR,
    D: METAL_DARK_COLOR,
    P: theme.primary,
    Q: theme.secondary,
    R: theme.accent,
  };
}

/* ------------------------------------------------------------------ */
/* 5 职业身体像素网格（12×14）                                          */
/* P=主色 Q=辅色 R=点缀色 S=皮肤 K=暗部 W=白 H=握柄 M=金属亮 D=金属暗      */
/* ------------------------------------------------------------------ */

const WARRIOR_BODY_ROWS: readonly string[] = [
  '...Q..Q.....',
  '..QPPPPPPQ..',
  '..PSSKKSSP..',
  '.QPPPQQPPPQ.',
  'QPPPQRQQQQQ.',
  'QPPPQRQQQMQ.',
  '.QPPQRQ.QMQ.',
  '.QPPQQQ.QMQ.',
  '..PPPP..QRQ.',
  '..PPPP..QQQ.',
  '..PPPP......',
  '..PPP.PPP...',
  '..PPP.PPP...',
  '..QQQ.QQQ...',
];

const ASSASSIN_BODY_ROWS: readonly string[] = [
  '.....PP.....',
  '....PPPP....',
  '...PPPPPP...',
  '..PPSSSSPP..',
  '..PPSKKSPP..',
  '.PPRRRRRRPP.',
  '.PPPPRRPPPP.',
  '..PPPPPPPP..',
  '..PPPQQPPP..',
  '..PPPPPPPP..',
  '..PPR..RPP..',
  '...PP..PP...',
  '...PP..PP...',
  '...RR..RR...',
];

const MAGE_BODY_ROWS: readonly string[] = [
  '.....PP.....',
  '....PPPP....',
  '...PPPPPP...',
  '..QPPPPPPQ..',
  '.QQQQQQQQQQ.',
  '...PSSSSP...',
  '..PPSSSSPP..',
  '..PPPPPPPP..',
  '.PPPPQQPPPP.',
  '.PPPPPPPPPP.',
  '.PPPPQQPPPP.',
  'PPPPPPPPPPPP',
  'PQPPPPPPPPQP',
  '.QQQQQQQQQQ.',
];

const PRIEST_BODY_ROWS: readonly string[] = [
  '....RRRR....',
  '.....PP.....',
  '....PPPP....',
  '...PSSSSP...',
  '..PPSSSSPP..',
  '.PPPQQQQPPP.',
  '..WWWPPWWW..',
  '..WWWPPWWW..',
  '..WPPPPPPW..',
  '..WWWPPWWW..',
  '..WWWPPWWW..',
  '.WWWWWWWWWW.',
  'WPWWWWWWWWPW',
  '.PPPPPPPPPP.',
];

const NECROMANCER_BODY_ROWS: readonly string[] = [
  '....PPPP....',
  '...PPPPPP...',
  '..PPPPPPPP..',
  '..PPKKKKPP..',
  '..PPKRRKPP..',
  '.PPPPPPPPPP.',
  '.PPPQQQQPPP.',
  '.PPPPPPPPPP.',
  '.PPPPPPPPPP.',
  '.PPPPPPPPPP.',
  '.PPPPPPPPPP.',
  '.PP.PPP.PP..',
  '..P.PPP..P..',
  '...P..P.P...',
];

const BODY_ROWS_BY_ARCHETYPE: Record<ArchetypeId, readonly string[]> = {
  WARRIOR: WARRIOR_BODY_ROWS,
  ASSASSIN: ASSASSIN_BODY_ROWS,
  MAGE: MAGE_BODY_ROWS,
  PRIEST: PRIEST_BODY_ROWS,
  NECROMANCER: NECROMANCER_BODY_ROWS,
};

export const BODY_PIXEL_SPECS: Record<ArchetypeId, PixelArtSpec> = {
  WARRIOR: {
    width: BODY_WIDTH,
    height: BODY_HEIGHT,
    rows: WARRIOR_BODY_ROWS,
    palette: buildCharacterPalette(ARCHETYPE_THEMES.WARRIOR),
    outlineColor: PIXEL_OUTLINE_COLOR,
  },
  ASSASSIN: {
    width: BODY_WIDTH,
    height: BODY_HEIGHT,
    rows: ASSASSIN_BODY_ROWS,
    palette: buildCharacterPalette(ARCHETYPE_THEMES.ASSASSIN),
    outlineColor: PIXEL_OUTLINE_COLOR,
  },
  MAGE: {
    width: BODY_WIDTH,
    height: BODY_HEIGHT,
    rows: MAGE_BODY_ROWS,
    palette: buildCharacterPalette(ARCHETYPE_THEMES.MAGE),
    outlineColor: PIXEL_OUTLINE_COLOR,
  },
  PRIEST: {
    width: BODY_WIDTH,
    height: BODY_HEIGHT,
    rows: PRIEST_BODY_ROWS,
    palette: buildCharacterPalette(ARCHETYPE_THEMES.PRIEST),
    outlineColor: PIXEL_OUTLINE_COLOR,
  },
  NECROMANCER: {
    width: BODY_WIDTH,
    height: BODY_HEIGHT,
    rows: NECROMANCER_BODY_ROWS,
    palette: buildCharacterPalette(ARCHETYPE_THEMES.NECROMANCER),
    outlineColor: PIXEL_OUTLINE_COLOR,
  },
};

export const SUMMON_BODY_SPEC: PixelArtSpec = {
  width: 8,
  height: 8,
  rows: [
    '........',
    '..WWWW..',
    '.WWWWWW.',
    '.WKWWKW.',
    '..WWWW..',
    '..WWWW..',
    '..W..W..',
    '........',
  ],
  palette: buildCharacterPalette(NEUTRAL_THEME),
  outlineColor: PIXEL_OUTLINE_COLOR,
};

/* ------------------------------------------------------------------ */
/* 5 职业武器像素网格（12×6，朝向 +x，握柄在左）                          */
/* ------------------------------------------------------------------ */

const WARRIOR_WEAPON_ROWS: readonly string[] = [
  '.....QMMMM..',
  '.HHQQQQMMMM.',
  '.HHQQQQMMMM.',
  '.HHQQQQMMMM.',
  '.....QMMMM..',
  '............',
];

const ASSASSIN_WEAPON_ROWS: readonly string[] = [
  '..H.QQQRRRR.',
  '..HHQQRRRRRR',
  '..H.QQQRRRR.',
  '.H...QQQRRR.',
  '.HH.QQRRRRRR',
  '.H...QQQRRR.',
];

const MAGE_WEAPON_ROWS: readonly string[] = [
  '............',
  '.......QQQ..',
  '.HHHHHHQRQ..',
  '.HHHHHHQRQ..',
  '.......QQQ..',
  '............',
];

const PRIEST_WEAPON_ROWS: readonly string[] = [
  '.....RRRR...',
  '.....QQQQQQ.',
  '.HHHHQQRQQQ.',
  '.HHHHQQRQQQ.',
  '.....QQQQQQ.',
  '.....RRRR...',
];

const NECROMANCER_WEAPON_ROWS: readonly string[] = [
  '.......QQQM.',
  '......QMMMMM',
  '.HHHHHHQMMMM',
  '.HHHHHHQQM..',
  '........Q...',
  '............',
];

const WEAPON_ROWS_BY_ARCHETYPE: Record<ArchetypeId, readonly string[]> = {
  WARRIOR: WARRIOR_WEAPON_ROWS,
  ASSASSIN: ASSASSIN_WEAPON_ROWS,
  MAGE: MAGE_WEAPON_ROWS,
  PRIEST: PRIEST_WEAPON_ROWS,
  NECROMANCER: NECROMANCER_WEAPON_ROWS,
};

function buildWeaponSpec(archetypeId: ArchetypeId): PixelArtSpec {
  return {
    width: WEAPON_WIDTH,
    height: WEAPON_HEIGHT,
    rows: WEAPON_ROWS_BY_ARCHETYPE[archetypeId],
    palette: buildCharacterPalette(ARCHETYPE_THEMES[archetypeId]),
    outlineColor: PIXEL_OUTLINE_COLOR,
  };
}

export const WEAPON_PIXEL_SPECS: Record<ArchetypeId, PixelArtSpec> = {
  WARRIOR: buildWeaponSpec('WARRIOR'),
  ASSASSIN: buildWeaponSpec('ASSASSIN'),
  MAGE: buildWeaponSpec('MAGE'),
  PRIEST: buildWeaponSpec('PRIEST'),
  NECROMANCER: buildWeaponSpec('NECROMANCER'),
};

/* ------------------------------------------------------------------ */
/* 场地：暖灰同心石砖 + 中央暗金星盘                                     */
/* ------------------------------------------------------------------ */

function hashCell(x: number, y: number): number {
  let h = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * 场地底图：
 * - 暖灰错缝石砖（20×10 格，确定性色差 + 顶部微高光）；
 * - 以中心为圆心的同心环沟；
 * - 中央暗金星盘（深色圆盘 + 暗金环 + 8 角长星 / 8 角短星叠加 + 中心高光 + 八向刻度）。
 */
export function generateFloorPixels(width: number, height: number): PixelGrid {
  const colors: (number | null)[] = new Array<number | null>(width * height).fill(
    FLOOR_BRICK_COLORS[0]!,
  );
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;

  const brickHeight = 10;
  const brickWidth = 20;
  const astrolabeRadius = Math.min(27, Math.min(width, height) * 0.216);
  const ringRadii = [astrolabeRadius + 17, astrolabeRadius + 31];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // 1) 错缝暖灰石砖
      const brickRow = Math.floor(y / brickHeight);
      const localY = y - brickRow * brickHeight;
      const rowOffset = (brickRow % 2) * (brickWidth / 2);
      const brickCol = Math.floor((x + rowOffset) / brickWidth);
      const localX = (x + rowOffset) % brickWidth;

      let color: number;
      if (localY === 0 || localX === 0) {
        color = FLOOR_GROUT_COLOR;
      } else {
        const variant =
          FLOOR_BRICK_COLORS[hashCell(brickCol, brickRow) % FLOOR_BRICK_COLORS.length]!;
        color = localY === 1 && localX < brickWidth - 1
          ? lightenColor(variant, 0.09)
          : variant;
        // 底部一行砖压暗，制造轻微体积感
        if (localY === brickHeight - 1) color = shadeColor(color, 0.9);
      }

      // 2) 同心环沟（浅槽 + 外沿高光）
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      for (const ringRadius of ringRadii) {
        if (ringRadius <= 0) continue;
        if (Math.abs(r - ringRadius) < 0.7) {
          color = FLOOR_RING_GROOVE_COLOR;
          break;
        }
        if (r > ringRadius + 0.7 && r < ringRadius + 1.7) {
          color = lightenColor(color, 0.1);
        }
      }

      // 3) 中央暗金星盘
      if (r <= astrolabeRadius) {
        color = FLOOR_ASTROLABE_BASE_COLOR;
        const theta = Math.atan2(dy, dx);

        // 外圈暗金环（外侧深、内侧亮）
        if (r >= astrolabeRadius - 2.2 && r <= astrolabeRadius - 0.3) {
          color =
            r > astrolabeRadius - 1.1
              ? FLOOR_GOLD_MID_COLOR
              : FLOOR_GOLD_DEEP_COLOR;
        }

        // 内部细环
        if (r >= astrolabeRadius * 0.44 && r <= astrolabeRadius * 0.48) {
          color = FLOOR_GOLD_DEEP_COLOR;
        }

        // 8 角长星（主星）
        const longStarRadius =
          astrolabeRadius * 0.27 +
          astrolabeRadius * 0.48 * Math.pow(Math.abs(Math.cos(theta * 4)), 1.7);
        if (r <= longStarRadius) {
          color = FLOOR_GOLD_MID_COLOR;
          // 旋转 22.5° 的 8 角短星叠加
          const shortStarRadius =
            astrolabeRadius * 0.12 +
            astrolabeRadius * 0.23 *
              Math.pow(Math.abs(Math.cos(theta * 4 + Math.PI / 4)), 1.5);
          if (r <= shortStarRadius) color = FLOOR_GOLD_BRIGHT_COLOR;
        }

        // 中心高光核
        if (r <= Math.max(2.6, astrolabeRadius * 0.12)) {
          color = FLOOR_GOLD_HIGHLIGHT_COLOR;
        }
      } else if (r > astrolabeRadius && r <= astrolabeRadius + 4.2) {
        // 八向刻度（暗金短线）
        const theta = Math.atan2(dy, dx);
        const sector = (theta + Math.PI) / (Math.PI / 4);
        const arcDistance = Math.abs(sector - Math.round(sector)) * (Math.PI / 4) * r;
        if (arcDistance < 0.85) color = FLOOR_GOLD_DEEP_COLOR;
      }

      colors[y * width + x] = color;
    }
  }

  return { width, height, colors };
}

/* ------------------------------------------------------------------ */
/* 石柱顶面（32×32）                                                    */
/* ------------------------------------------------------------------ */

export function generatePillarPixels(width: number, height: number): PixelGrid {
  const colors: (number | null)[] = new Array<number | null>(width * height).fill(
    null,
  );
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const maxRadius = Math.min(width, height) / 2 - 1;
  const goldRingOuter = maxRadius * 0.6;
  const goldRingInner = maxRadius * 0.48;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      if (r > maxRadius) continue;

      let color: number;
      if (r > maxRadius - 1.5) color = PILLAR_RIM_COLOR;
      else if (r > maxRadius - 2.8) color = PILLAR_OUTER_COLOR;
      else if (r > maxRadius - 4.6) color = PILLAR_MID_COLOR;
      else color = PILLAR_INNER_COLOR;

      // 暗金嵌环
      if (r >= goldRingInner && r <= goldRingOuter) {
        color = r < (goldRingInner + goldRingOuter) / 2
          ? PILLAR_GOLD_DARK_COLOR
          : PILLAR_GOLD_BRIGHT_COLOR;
      }

      // 中心四角星纹
      const theta = Math.atan2(dy, dx);
      const starRadius =
        maxRadius * 0.12 +
        maxRadius * 0.32 * Math.pow(Math.abs(Math.cos(theta * 2)), 3);
      if (r <= starRadius) color = PILLAR_GOLD_DARK_COLOR;
      if (r <= maxRadius * 0.11) color = PILLAR_GOLD_BRIGHT_COLOR;

      colors[y * width + x] = color;
    }
  }

  return {
    width,
    height,
    colors: applyOutline(colors, width, height, PIXEL_OUTLINE_COLOR),
  };
}

/* ------------------------------------------------------------------ */
/* 巨型新月刀光（32×32，白色基底，渲染层按职业主题色 tint）               */
/* ------------------------------------------------------------------ */

export function generateSlashArcPixels(width: number, height: number): PixelGrid {
  const colors: (number | null)[] = new Array<number | null>(width * height).fill(
    null,
  );
  const cx = width * SLASH_ARC_PIVOT_X;
  const cy = height * 0.5;
  const outerRadius = Math.min(width, height) * 0.453;
  const maxAngleRad = 1.32;
  const maxThickness = outerRadius * 0.36;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const r = Math.hypot(dx, dy);
      if (r > outerRadius) continue;
      const theta = Math.atan2(dy, dx);
      const absTheta = Math.abs(theta);
      if (absTheta > maxAngleRad) continue;

      const normalizedAngle = absTheta / maxAngleRad;
      const thickness =
        maxThickness * Math.pow(1 - normalizedAngle, 0.75) + 0.4;
      const innerRadius = outerRadius - thickness;
      if (r < innerRadius) continue;

      // 外缘刀锋亮白、内侧拖尾压暗，tint 后形成双色新月。
      const depth = (r - innerRadius) / thickness;
      colors[y * width + x] =
        depth >= 0.55 ? SLASH_EDGE_COLOR : SLASH_BODY_COLOR;
    }
  }

  return {
    width,
    height,
    colors: applyOutline(colors, width, height, SLASH_OUTLINE_COLOR),
  };
}

/* ------------------------------------------------------------------ */
/* 白色十字星芒（16×16）                                                */
/* ------------------------------------------------------------------ */

export function generateHitStarPixels(width: number, height: number): PixelGrid {
  const colors: (number | null)[] = new Array<number | null>(width * height).fill(
    null,
  );
  const cx = width / 2;
  const cy = height / 2;
  const armLength = Math.min(width, height) * 0.42;
  const armHalfWidth = Math.max(1, Math.min(width, height) * 0.0625);
  const diagonalLength = armLength * 0.55;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);

      let color: number | null = null;
      const horizontalArm =
        ax <= armLength &&
        ay <= armHalfWidth * (1 - ax / armLength) + 0.38;
      const verticalArm =
        ay <= armLength &&
        ax <= armHalfWidth * (1 - ay / armLength) + 0.38;
      if (horizontalArm || verticalArm) {
        color = STAR_CORE_COLOR;
      } else {
        const diagonalDistance = (ax + ay) / Math.SQRT2;
        const perpendicular = Math.abs(ax - ay) / Math.SQRT2;
        if (diagonalDistance <= diagonalLength && perpendicular <= 0.62) {
          color = STAR_DIAGONAL_COLOR;
        }
      }

      if (ax + ay <= 2.4) color = STAR_CORE_COLOR;
      colors[y * width + x] = color;
    }
  }

  return { width, height, colors };
}

/* ------------------------------------------------------------------ */
/* 像素能量弹（16×16，黑白灰 + 深色描边，尖端朝向水平向右）                 */
/* ------------------------------------------------------------------ */

export const PROJECTILE_ORB_SPEC: PixelArtSpec = {
  width: 16,
  height: 16,
  rows: [
    '................',
    '......OOOO......',
    '....OODDMMOO....',
    '..OODDMLLMWO....',
    '.ODDDMLLWWMMOO..',
    'DDDDMLLWWWMMMO..',
    'DDDDMLLWWWWMMMO.',
    'DDDDMLLWWWWMMMWW',
    'DDDDMLLWWWWMMMWW',
    'DDDDMLLWWWWMMMO.',
    'DDDDMLLWWWMMMO..',
    '.ODDDMLLWWMMOO..',
    '..OODDMLLMWO....',
    '....OODDMMOO....',
    '......OOOO......',
    '................',
  ],
  palette: {
    O: ORB_OUTLINE_COLOR,
    D: ORB_TAIL_COLOR,
    M: ORB_BODY_COLOR,
    L: ORB_LIGHT_COLOR,
    W: ORB_CORE_COLOR,
  },
  outlineColor: ORB_OUTLINE_COLOR,
};

/** 生成纯黑白灰、带深色描边且朝向水平向右的能量弹占位网格。 */
export function generateProjectileOrbPixels(
  width: number,
  height: number,
): PixelGrid {
  if (width === PROJECTILE_ORB_SPEC.width && height === PROJECTILE_ORB_SPEC.height) {
    return resolvePixelArt(PROJECTILE_ORB_SPEC);
  }
  const colors: (number | null)[] = new Array<number | null>(width * height).fill(
    null,
  );
  const cx = (width - 1) * 0.52;
  const cy = (height - 1) / 2;
  const rx = width * 0.42;
  const ry = height * 0.36;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) / Math.max(1, rx);
      const dy = (y - cy) / Math.max(1, ry);
      // 右侧收尖成弹头，左侧略拉出尾焰。
      const forward = dx > 0 ? dx / 1.08 : dx / 1.24;
      const r = Math.hypot(forward, dy);
      if (r > 1) continue;
      if (r > 0.82) colors[y * width + x] = ORB_OUTLINE_COLOR;
      else if (dx < -0.45) colors[y * width + x] = ORB_TAIL_COLOR;
      else if (r > 0.58) colors[y * width + x] = ORB_BODY_COLOR;
      else if (r > 0.3) colors[y * width + x] = ORB_LIGHT_COLOR;
      else colors[y * width + x] = ORB_CORE_COLOR;
    }
  }

  return {
    width,
    height,
    colors: applyOutline(colors, width, height, ORB_OUTLINE_COLOR),
  };
}

/** 按资产清单条目生成对应像素占位网格（世界尺寸由渲染层按 display* 缩放）。 */
export function getPlaceholderGrid(entry: AssetEntry): PixelGrid {
  switch (entry.kind) {
    case 'arena-floor':
      return generateFloorPixels(entry.artWidth, entry.artHeight);
    case 'arena-pillar':
      return generatePillarPixels(entry.artWidth, entry.artHeight);
    case 'unit-body': {
      const archetypeId = entry.archetypeId;
      if (
        archetypeId !== null &&
        archetypeId !== 'SUMMON' &&
        isKnownArchetypeId(archetypeId)
      ) {
        return resolvePixelArt(BODY_PIXEL_SPECS[archetypeId]);
      }
      return resolvePixelArt(SUMMON_BODY_SPEC);
    }
    case 'unit-weapon': {
      const archetypeId = entry.archetypeId;
      if (
        archetypeId !== null &&
        archetypeId !== 'SUMMON' &&
        isKnownArchetypeId(archetypeId)
      ) {
        return resolvePixelArt(WEAPON_PIXEL_SPECS[archetypeId]);
      }
      return resolvePixelArt(WEAPON_PIXEL_SPECS.WARRIOR);
    }
    case 'vfx-slash':
      return generateSlashArcPixels(entry.artWidth, entry.artHeight);
    case 'vfx-star':
      return generateHitStarPixels(entry.artWidth, entry.artHeight);
    case 'vfx-projectile':
      return generateProjectileOrbPixels(entry.artWidth, entry.artHeight);
    default:
      throw new Error(`Unsupported asset kind for placeholder: ${entry.id}`);
  }
}
