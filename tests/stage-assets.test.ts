import { describe, expect, it } from 'vitest';
import { ARCHETYPE_IDS } from '../src/config/archetypes';
import {
  ASSET_MANIFEST,
  getArenaFloorEntry,
  getArenaPillarEntry,
  getAssetEntry,
  getHitStarEntry,
  getProjectileOrbEntry,
  getSlashArcEntry,
  getUnitBodyEntry,
  getUnitWeaponEntry,
  HERO_BODY_DISPLAY,
  normalizeAssetPath,
  requireAssetEntry,
  resolveAssetUrl,
  type AssetEntry,
} from '../src/client/stage/assets/assetManifest';
import {
  computeFloorCoverLayout,
  computePillarDiameter,
  PILLAR_ANCHOR_Y,
} from '../src/client/stage/assets/arenaLayout';
import { resolveAssetWithFallback } from '../src/client/stage/assets/assetFallback';
import {
  ARCHETYPE_THEMES,
  NEUTRAL_THEME,
  isKnownArchetypeId,
  resolveArchetypeTheme,
} from '../src/client/stage/assets/archetypeTheme';
import {
  BODY_PIXEL_SPECS,
  PIXEL_OUTLINE_COLOR,
  WEAPON_PIXEL_SPECS,
  generateFloorPixels,
  generatePillarPixels,
  generateSlashArcPixels,
  generateHitStarPixels,
  generateProjectileOrbPixels,
  getPlaceholderGrid,
  resolvePixelArt,
  type PixelGrid,
} from '../src/client/stage/assets/placeholderSpec';

const EXPECTED_PATHS: readonly string[] = [
  'arena/floor.png',
  'arena/pillar.png',
  'units/summon_body.png',
  'vfx/slash_arc.png',
  'vfx/hit_star.png',
  'vfx/projectile_orb.png',
  ...ARCHETYPE_IDS.flatMap((id) => [
    `units/${id.toLowerCase()}_body.png`,
    `weapons/${id.toLowerCase()}_weapon.png`,
  ]),
];

function countColors(grid: PixelGrid): number {
  const set = new Set<number>();
  for (const color of grid.colors) {
    if (color !== null) set.add(color);
  }
  return set.size;
}

function countOpaque(grid: PixelGrid): number {
  let count = 0;
  for (const color of grid.colors) {
    if (color !== null) count += 1;
  }
  return count;
}

describe('asset manifest (hot-swappable paths)', () => {
  it('declares the 16 expected lowercase hot-swap PNG paths with unique ids', () => {
    expect(ASSET_MANIFEST).toHaveLength(16);
    expect(EXPECTED_PATHS).toHaveLength(16);
    expect(ASSET_MANIFEST.map((entry) => entry.path).sort()).toEqual(
      [...EXPECTED_PATHS].sort(),
    );
    const ids = new Set(ASSET_MANIFEST.map((entry) => entry.id));
    expect(ids.size).toBe(ASSET_MANIFEST.length);
    for (const entry of ASSET_MANIFEST) {
      expect(entry.path.endsWith('.png')).toBe(true);
      expect(entry.path).toBe(entry.path.toLowerCase());
      expect(entry.displayWidth).toBeGreaterThan(0);
      expect(entry.displayHeight).toBeGreaterThan(0);
      expect(entry.artWidth).toBeGreaterThan(0);
      expect(entry.artHeight).toBeGreaterThan(0);
    }
  });

  it('resolves URLs without double slashes and falls back body/weapon lookups safely', () => {
    const floor = getArenaFloorEntry();
    expect(resolveAssetUrl(floor)).toBe('/assets/arena/floor.png');
    expect(resolveAssetUrl(floor, '/assets/')).toBe('/assets/arena/floor.png');
    expect(resolveAssetUrl(floor, '')).toBe('/arena/floor.png');

    expect(getArenaPillarEntry().path).toBe('arena/pillar.png');
    expect(getSlashArcEntry().path).toBe('vfx/slash_arc.png');
    expect(getHitStarEntry().path).toBe('vfx/hit_star.png');
    expect(getProjectileOrbEntry().path).toBe('vfx/projectile_orb.png');
    expect(resolveAssetUrl(getProjectileOrbEntry())).toBe('/assets/vfx/projectile_orb.png');

    // 大小写路径映射：任意大写 archetypeId 或混合大小写路径均落到纯小写 URL。
    expect(normalizeAssetPath('/Units/WARRIOR_Body.PNG')).toBe('units/warrior_body.png');
    expect(resolveAssetUrl({
      ...getUnitBodyEntry('WARRIOR'),
      path: 'Units/WARRIOR_Body.PNG',
    })).toBe('/assets/units/warrior_body.png');
    expect(getUnitBodyEntry('WARRIOR').path).toBe('units/warrior_body.png');
    expect(getUnitBodyEntry('SUMMON').path).toBe('units/summon_body.png');
    expect(getUnitBodyEntry('UNKNOWN_CLASS').path).toBe('units/summon_body.png');

    for (const id of ARCHETYPE_IDS) {
      expect(getUnitWeaponEntry(id)?.path).toBe(
        `weapons/${id.toLowerCase()}_weapon.png`,
      );
    }
    expect(getUnitWeaponEntry('SUMMON')).toBeNull();
    expect(getUnitWeaponEntry('UNKNOWN_CLASS')).toBeNull();

    expect(getAssetEntry('missing.asset')).toBeUndefined();
    expect(() => requireAssetEntry('missing.asset')).toThrow();
  });
});

describe('pixel placeholder specs', () => {
  it('keeps every character palette glyph resolvable and outlines body/weapon sprites', () => {
    for (const id of ARCHETYPE_IDS) {
      const body = resolvePixelArt(BODY_PIXEL_SPECS[id]);
      const weapon = resolvePixelArt(WEAPON_PIXEL_SPECS[id]);
      expect(body.width).toBe(12);
      expect(body.height).toBe(14);
      expect(weapon.width).toBe(12);
      expect(weapon.height).toBe(6);
      expect(body.colors).toContain(PIXEL_OUTLINE_COLOR);
      expect(weapon.colors).toContain(PIXEL_OUTLINE_COLOR);
      expect(countColors(body)).toBeGreaterThanOrEqual(3);
      expect(countColors(weapon)).toBeGreaterThanOrEqual(2);
    }
  });

  it('gives all 5 archetypes distinct silhouettes, palettes and weapon shapes', () => {
    const bodies = ARCHETYPE_IDS.map((id) =>
      JSON.stringify(resolvePixelArt(BODY_PIXEL_SPECS[id]).colors),
    );
    const weapons = ARCHETYPE_IDS.map((id) =>
      JSON.stringify(resolvePixelArt(WEAPON_PIXEL_SPECS[id]).colors),
    );
    expect(new Set(bodies).size).toBe(ARCHETYPE_IDS.length);
    expect(new Set(weapons).size).toBe(ARCHETYPE_IDS.length);

    // 职业主色必须进入身体像素（一眼可辨的配色差异）。
    for (const id of ARCHETYPE_IDS) {
      const grid = resolvePixelArt(BODY_PIXEL_SPECS[id]);
      expect(grid.colors).toContain(ARCHETYPE_THEMES[id].primary);
    }
  });

  it('rejects malformed pixel specs early (height / width / unknown glyph)', () => {
    const base = BODY_PIXEL_SPECS.WARRIOR;
    expect(() =>
      resolvePixelArt({ ...base, height: base.height + 1 }),
    ).toThrow(/height/);
    expect(() =>
      resolvePixelArt({
        ...base,
        rows: ['....', ...base.rows.slice(1)],
      }),
    ).toThrow(/width/);
    expect(() =>
      resolvePixelArt({
        ...base,
        rows: [`${'X'.repeat(base.width - 1)}.`, ...base.rows.slice(1)],
      }),
    ).toThrow(/glyph/);
  });

  it('draws warm-grey brick floor with a dark-gold central star chart', () => {
    const grid = generateFloorPixels(200, 125);
    expect(grid.width).toBe(200);
    expect(grid.height).toBe(125);
    expect(grid.colors).toHaveLength(200 * 125);
    expect(countColors(grid)).toBeGreaterThanOrEqual(6);

    // 中央星盘区域（中心 vs 外环）与角落石砖明显不同。
    const center = grid.colors[62 * 200 + 100];
    const corner = grid.colors[0];
    expect(center).not.toBeNull();
    expect(corner).not.toBeNull();
    expect(center).not.toBe(corner);

    // 暗金星盘金色系必须出现。
    const goldPalette = [0x8f6f33, 0xc39a4a, 0xe0c070, 0x6b5228];
    const hasGold = grid.colors.some(
      (color) => color !== null && goldPalette.includes(color),
    );
    expect(hasGold).toBe(true);
  });

  it('draws pillar, slash arc and hit star placeholders with transparent margins', () => {
    const pillar = generatePillarPixels(32, 32);
    expect(pillar.width).toBe(32);
    expect(countOpaque(pillar)).toBeGreaterThan(100);
    expect(pillar.colors[0]).toBeNull();

    const slash = generateSlashArcPixels(32, 32);
    expect(slash.width).toBe(32);
    expect(slash.height).toBe(32);
    // 新月刀光保留透明负空间，弧体集中在右侧。
    expect(slash.colors).toContain(null);
    expect(slash.colors[0]).toBeNull();
    expect(slash.colors[16 * 32 + 4]).toBeNull();
    expect(slash.colors[16 * 32 + 24]).not.toBeNull();

    const star = generateHitStarPixels(16, 16);
    expect(star.width).toBe(16);
    expect(star.colors[8 * 16 + 8]).not.toBeNull();
    expect(star.colors[0]).toBeNull();
    expect(star.colors[2 * 16 + 8]).not.toBeNull();

    const orb = generateProjectileOrbPixels(16, 16);
    expect(orb.width).toBe(16);
    expect(orb.height).toBe(16);
    // 纯黑白灰（RGB 三通道等值）+ 深色描边，右侧尖端比左侧尾焰更亮。
    const grays = new Set<number>();
    for (const color of orb.colors) {
      if (color === null) continue;
      expect((color >> 16) & 0xff).toBe((color >> 8) & 0xff);
      expect((color >> 8) & 0xff).toBe(color & 0xff);
      grays.add(color);
    }
    expect(grays.has(0x141414)).toBe(true);
    expect(grays.has(0xffffff)).toBe(true);
    expect(orb.colors[7 * 16 + 15]).toBe(0xffffff);
    expect(orb.colors[7 * 16 + 0]).not.toBe(0xffffff);
    expect(orb.colors[0]).toBeNull();
  });

  it('scales hero bodies ~17% larger for full-map readability', () => {
    expect(HERO_BODY_DISPLAY.width / 36).toBeGreaterThanOrEqual(1.15);
    expect(HERO_BODY_DISPLAY.width / 36).toBeLessThanOrEqual(1.2);
    expect(HERO_BODY_DISPLAY.height / 42).toBeGreaterThanOrEqual(1.15);
    expect(HERO_BODY_DISPLAY.height / 42).toBeLessThanOrEqual(1.2);
  });

  it('maps every manifest entry to a placeholder grid of the declared art size', () => {
    for (const entry of ASSET_MANIFEST) {
      const grid = getPlaceholderGrid(entry);
      expect(grid.width).toBe(entry.artWidth);
      expect(grid.height).toBe(entry.artHeight);
      expect(countOpaque(grid)).toBeGreaterThan(0);
      expect(grid.colors).toHaveLength(entry.artWidth * entry.artHeight);
    }
    // 未知职业的 body 条目回退到召唤物占位（不抛错）。
    const unknownBody: AssetEntry = {
      id: 'unit.UNKNOWN.body',
      path: 'units/UNKNOWN_body.png',
      kind: 'unit-body',
      archetypeId: null,
      displayWidth: 24,
      displayHeight: 24,
      artWidth: 8,
      artHeight: 8,
    };
    expect(getPlaceholderGrid(unknownBody).width).toBe(8);
  });
});

describe('arena layout (cover floor & calibrated pillar)', () => {
  it('uses a single uniform scale for floor cover, keeping the star chart circular', () => {
    // 1024×1024 方形底图铺 800×500 竞技场：等比放大且上下居中裁切。
    const square = computeFloorCoverLayout(800, 500, 1024, 1024);
    expect(square.scale).toBeCloseTo(800 / 1024, 10);
    expect(square.offsetX).toBeCloseTo(0, 10);
    expect(square.offsetY).toBeCloseTo(-150, 10);
    expect(1024 * square.scale).toBeCloseTo(800, 10);

    // 宽图场景：左右裁切，仍保持单一 scale（绝无非等比拉伸）。
    const wide = computeFloorCoverLayout(800, 500, 1600, 800);
    expect(wide.scale).toBeCloseTo(0.625, 10);
    expect(wide.offsetX).toBeCloseTo(-100, 10);
    expect(wide.offsetY).toBeCloseTo(0, 10);

    expect(computeFloorCoverLayout(800, 500, 0, 0).scale).toBeGreaterThan(0);
  });

  it('anchors the 3/4 pillar base near its physical collision circle', () => {
    expect(PILLAR_ANCHOR_Y).toBeCloseTo(0.78, 10);
    expect(computePillarDiameter(40)).toBeCloseTo(84, 10);
    expect(computePillarDiameter(-1)).toBeGreaterThan(0);
  });
});

describe('archetype themes', () => {
  it('provides 5 distinct themed slash colors and a neutral fallback', () => {
    const slashColors = ARCHETYPE_IDS.map((id) => ARCHETYPE_THEMES[id].slash);
    expect(new Set(slashColors).size).toBe(ARCHETYPE_IDS.length);
    expect(resolveArchetypeTheme('SUMMON')).toBe(NEUTRAL_THEME);
    expect(resolveArchetypeTheme('UNKNOWN')).toBe(NEUTRAL_THEME);
    expect(resolveArchetypeTheme('MAGE')).toBe(ARCHETYPE_THEMES.MAGE);

    for (const id of ARCHETYPE_IDS) {
      expect(isKnownArchetypeId(id)).toBe(true);
    }
    expect(isKnownArchetypeId('SUMMON')).toBe(false);
    expect(isKnownArchetypeId('toString')).toBe(false);
  });
});

describe('asset fallback decision', () => {
  const entry = getArenaFloorEntry();

  it('prefers the external PNG when it loads', async () => {
    const result = await resolveAssetWithFallback<string>(entry, '/assets', {
      tryLoad: (url) => Promise.resolve(`ext:${url}`),
      createPlaceholder: () => 'placeholder',
    });
    expect(result.source).toBe('external');
    expect(result.value).toBe('ext:/assets/arena/floor.png');
    expect(result.url).toBe('/assets/arena/floor.png');
    expect(result.entry).toBe(entry);
  });

  it('silently falls back to the placeholder on missing (null) or failed (throw) loads', async () => {
    const missing = await resolveAssetWithFallback<string>(entry, '/assets', {
      tryLoad: () => Promise.resolve(null),
      createPlaceholder: (target) => `placeholder:${target.id}`,
    });
    expect(missing.source).toBe('placeholder');
    expect(missing.value).toBe('placeholder:arena.floor');

    const failed = await resolveAssetWithFallback<string>(entry, '/assets', {
      tryLoad: () => Promise.reject(new Error('404')),
      createPlaceholder: () => 'placeholder',
    });
    expect(failed.source).toBe('placeholder');
    expect(failed.value).toBe('placeholder');
  });

  it('surfaces errors thrown by the placeholder generator itself', async () => {
    await expect(
      resolveAssetWithFallback<string>(entry, '/assets', {
        tryLoad: () => Promise.resolve(null),
        createPlaceholder: () => {
          throw new Error('no canvas');
        },
      }),
    ).rejects.toThrow('no canvas');
  });
});
