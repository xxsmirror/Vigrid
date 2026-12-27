import { ARCHETYPE_IDS } from '../../../config/archetypes';
import type { ArchetypeId } from '../../../types/skills';

/**
 * 热插拔资产清单（纯 TS，零 PixiJS / DOM 依赖）。
 *
 * 约定外部真实 PNG 放在 `public/assets/` 下：
 * - `arena/floor.png`、`arena/pillar.png`
 * - `units/<archetypeId 小写>_body.png`、`weapons/<archetypeId 小写>_weapon.png`、`units/summon_body.png`
 * - `vfx/slash_arc.png`、`vfx/hit_star.png`、`vfx/projectile_orb.png`
 *
 * 所有路径统一全小写，规避 Vite / 静态服务器大小写敏感回退到 `index.html`；
 * PNG 缺失或加载失败时，加载器会用同尺寸像素风程序占位贴图自动降级，不报错、不阻塞。
 */
export type AssetKind =
  | 'arena-floor'
  | 'arena-pillar'
  | 'unit-body'
  | 'unit-weapon'
  | 'vfx-slash'
  | 'vfx-star'
  | 'vfx-projectile';

/** 资产可绑定的职业：5 大职业、召唤物（快照 archetypeId 为 'SUMMON'）或空。 */
export type AssetArchetype = ArchetypeId | 'SUMMON';

export interface AssetEntry {
  /** 全局唯一 id，例如 `arena.floor` / `unit.WARRIOR.body`。 */
  readonly id: string;
  /** 相对 `public/assets/` 的路径。 */
  readonly path: string;
  readonly kind: AssetKind;
  readonly archetypeId: AssetArchetype | null;
  /** 在世界坐标中的目标显示尺寸（px，真实 PNG 与占位贴图共用同一显示尺寸）。 */
  readonly displayWidth: number;
  readonly displayHeight: number;
  /** 程序占位贴图的低分辨率像素网格尺寸（格数）。 */
  readonly artWidth: number;
  readonly artHeight: number;
}

export const ASSET_BASE_PATH = '/assets';

/** 单张 PNG 加载超时（ms）：超时后直接降级占位，避免任何资源缺失阻塞舞台启动。 */
export const ASSET_LOAD_TIMEOUT_MS = 1200;

/** 全图视角角色放大倍率（约 +17%），提升小人存在感。 */
export const HERO_RIG_SCALE = 1.17 as const;

/** 默认英雄身体显示尺寸（命中/刀光尺寸均以此为基准，已按 HERO_RIG_SCALE 放大）。 */
export const HERO_BODY_DISPLAY = { width: 42, height: 50 } as const;
export const SUMMON_BODY_DISPLAY = { width: 28, height: 28 } as const;
export const WEAPON_DISPLAY = { width: 56, height: 28 } as const;
export const SLASH_ARC_DISPLAY = { width: 128, height: 128 } as const;
export const HIT_STAR_DISPLAY = { width: 64, height: 64 } as const;
export const PROJECTILE_ORB_DISPLAY = { width: 24, height: 24 } as const;
export const ARENA_FLOOR_ART = { width: 200, height: 125 } as const;
export const ARENA_PILLAR_ART = { width: 32, height: 32 } as const;

/** 刀光新月贴图的旋转轴心（归一化坐标，外部 PNG 需保持同构图）。 */
export const SLASH_ARC_PIVOT_X = 11 / 32;

const HERO_BODY_ART = { width: 12, height: 14 } as const;
const WEAPON_ART = { width: 12, height: 6 } as const;
const SUMMON_BODY_ART = { width: 8, height: 8 } as const;
const SLASH_ARC_ART = { width: 32, height: 32 } as const;
const HIT_STAR_ART = { width: 16, height: 16 } as const;
const PROJECTILE_ORB_ART = { width: 16, height: 16 } as const;

/** 路径统一转小写：避免大小写差异导致静态服务回退到 index.html。 */
export function normalizeAssetPath(path: string): string {
  return path.replace(/^\/+/u, '').toLowerCase();
}

function buildManifest(): readonly AssetEntry[] {
  const entries: AssetEntry[] = [
    {
      id: 'arena.floor',
      path: 'arena/floor.png',
      kind: 'arena-floor',
      archetypeId: null,
      displayWidth: 800,
      displayHeight: 500,
      artWidth: ARENA_FLOOR_ART.width,
      artHeight: ARENA_FLOOR_ART.height,
    },
    {
      id: 'arena.pillar',
      path: 'arena/pillar.png',
      kind: 'arena-pillar',
      archetypeId: null,
      displayWidth: 64,
      displayHeight: 64,
      artWidth: ARENA_PILLAR_ART.width,
      artHeight: ARENA_PILLAR_ART.height,
    },
    {
      id: 'unit.SUMMON.body',
      path: 'units/summon_body.png',
      kind: 'unit-body',
      archetypeId: 'SUMMON',
      displayWidth: SUMMON_BODY_DISPLAY.width,
      displayHeight: SUMMON_BODY_DISPLAY.height,
      artWidth: SUMMON_BODY_ART.width,
      artHeight: SUMMON_BODY_ART.height,
    },
    {
      id: 'vfx.slash_arc',
      path: 'vfx/slash_arc.png',
      kind: 'vfx-slash',
      archetypeId: null,
      displayWidth: SLASH_ARC_DISPLAY.width,
      displayHeight: SLASH_ARC_DISPLAY.height,
      artWidth: SLASH_ARC_ART.width,
      artHeight: SLASH_ARC_ART.height,
    },
    {
      id: 'vfx.hit_star',
      path: 'vfx/hit_star.png',
      kind: 'vfx-star',
      archetypeId: null,
      displayWidth: HIT_STAR_DISPLAY.width,
      displayHeight: HIT_STAR_DISPLAY.height,
      artWidth: HIT_STAR_ART.width,
      artHeight: HIT_STAR_ART.height,
    },
    {
      id: 'vfx.projectile_orb',
      path: 'vfx/projectile_orb.png',
      kind: 'vfx-projectile',
      archetypeId: null,
      displayWidth: PROJECTILE_ORB_DISPLAY.width,
      displayHeight: PROJECTILE_ORB_DISPLAY.height,
      artWidth: PROJECTILE_ORB_ART.width,
      artHeight: PROJECTILE_ORB_ART.height,
    },
  ];

  for (const archetypeId of ARCHETYPE_IDS) {
    // 文件名统一全小写：Git 大小写敏感差异与跨平台部署更稳妥。
    const fileKey = archetypeId.toLowerCase();
    entries.push({
      id: `unit.${archetypeId}.body`,
      path: `units/${fileKey}_body.png`,
      kind: 'unit-body',
      archetypeId,
      displayWidth: HERO_BODY_DISPLAY.width,
      displayHeight: HERO_BODY_DISPLAY.height,
      artWidth: HERO_BODY_ART.width,
      artHeight: HERO_BODY_ART.height,
    });
    entries.push({
      id: `unit.${archetypeId}.weapon`,
      path: `weapons/${fileKey}_weapon.png`,
      kind: 'unit-weapon',
      archetypeId,
      displayWidth: WEAPON_DISPLAY.width,
      displayHeight: WEAPON_DISPLAY.height,
      artWidth: WEAPON_ART.width,
      artHeight: WEAPON_ART.height,
    });
  }

  return entries.map((entry) => ({
    ...entry,
    path: normalizeAssetPath(entry.path),
  }));
}

/** 完整热插拔资产清单（16 项：2 场地 + 5 职业身体 + 1 召唤物 + 5 职业武器 + 3 特效）。 */
export const ASSET_MANIFEST: readonly AssetEntry[] = buildManifest();

const ENTRY_BY_ID: ReadonlyMap<string, AssetEntry> = new Map(
  ASSET_MANIFEST.map((entry) => [entry.id, entry]),
);

const HERO_ID_SET: ReadonlySet<string> = new Set<string>(ARCHETYPE_IDS);

export function getAssetEntry(id: string): AssetEntry | undefined {
  return ENTRY_BY_ID.get(id);
}

export function requireAssetEntry(id: string): AssetEntry {
  const entry = ENTRY_BY_ID.get(id);
  if (!entry) throw new Error(`Unknown asset id: ${id}`);
  return entry;
}

/** 拼接资产 URL（规范化 basePath 末尾斜杠，避免出现双斜杠）。 */
export function resolveAssetUrl(
  entry: AssetEntry,
  basePath: string = ASSET_BASE_PATH,
): string {
  const base = basePath.replace(/\/+$/u, '');
  const relative = normalizeAssetPath(entry.path);
  return base.length > 0 ? `${base}/${relative}` : `/${relative}`;
}

/** 单位身体资产：召唤物 / 未知 archetypeId 自动回退到召唤物身体占位，永不为空。 */
export function getUnitBodyEntry(archetypeId: string): AssetEntry {
  if (HERO_ID_SET.has(archetypeId)) {
    return requireAssetEntry(`unit.${archetypeId}.body`);
  }
  return requireAssetEntry('unit.SUMMON.body');
}

/** 单位武器资产：仅 5 大职业拥有独立武器（召唤物与未知职业返回 null）。 */
export function getUnitWeaponEntry(archetypeId: string): AssetEntry | null {
  if (!HERO_ID_SET.has(archetypeId)) return null;
  return requireAssetEntry(`unit.${archetypeId}.weapon`);
}

export function getArenaFloorEntry(): AssetEntry {
  return requireAssetEntry('arena.floor');
}

export function getArenaPillarEntry(): AssetEntry {
  return requireAssetEntry('arena.pillar');
}

export function getSlashArcEntry(): AssetEntry {
  return requireAssetEntry('vfx.slash_arc');
}

export function getHitStarEntry(): AssetEntry {
  return requireAssetEntry('vfx.hit_star');
}

export function getProjectileOrbEntry(): AssetEntry {
  return requireAssetEntry('vfx.projectile_orb');
}
