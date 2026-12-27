import type { ArchetypeId } from '../../../types/skills';

/**
 * 职业主题配色（纯 TS，零 PixiJS / DOM 依赖）。
 * 用于：像素占位小人配色、巨型刀光染色、位移残影染色、蓄力光晕与法杖发光。
 */
export interface ArchetypeTheme {
  /** 中文主题名（仅用于调试与报表）。 */
  readonly label: string;
  /** 主色（护甲 / 长袍主体）。 */
  readonly primary: number;
  /** 辅色（金属边 / 帽檐 / 饰边）。 */
  readonly secondary: number;
  /** 点缀色（高光 / 眼睛 / 徽记）。 */
  readonly accent: number;
  /** 刀光新月弧染色。 */
  readonly slash: number;
  /** 位移残影染色。 */
  readonly afterimage: number;
  /** 蓄力光晕 / 法杖发光色。 */
  readonly glow: number;
}

/** 5 大职业主题色：重装赤金、刺客紫白、法师青蓝、神官圣金、死灵幽绿。 */
export const ARCHETYPE_THEMES: Record<ArchetypeId, ArchetypeTheme> = {
  WARRIOR: {
    label: '赤金',
    primary: 0xb91c1c,
    secondary: 0xf59e0b,
    accent: 0xfde68a,
    slash: 0xf59e0b,
    afterimage: 0xf97316,
    glow: 0xfb923c,
  },
  ASSASSIN: {
    label: '紫白',
    primary: 0x6d28d9,
    secondary: 0xc4b5fd,
    accent: 0xf5f3ff,
    slash: 0xc084fc,
    afterimage: 0xa78bfa,
    glow: 0xa855f7,
  },
  MAGE: {
    label: '青蓝',
    primary: 0x0369a1,
    secondary: 0x38bdf8,
    accent: 0xe0f2fe,
    slash: 0x38bdf8,
    afterimage: 0x0ea5e9,
    glow: 0x22d3ee,
  },
  PRIEST: {
    label: '圣金',
    primary: 0xfacc15,
    secondary: 0xfef3c7,
    accent: 0xffffff,
    slash: 0xfde047,
    afterimage: 0xfef08a,
    glow: 0xfde68a,
  },
  NECROMANCER: {
    label: '幽绿',
    primary: 0x15803d,
    secondary: 0x4ade80,
    accent: 0xbbf7d0,
    slash: 0x4ade80,
    afterimage: 0x22c55e,
    glow: 0x34d399,
  },
};

/** 召唤物（骷髅）与未知职业的中性骨灰色。 */
export const NEUTRAL_THEME: ArchetypeTheme = {
  label: '骨灰',
  primary: 0x94a3b8,
  secondary: 0xcbd5e1,
  accent: 0xf1f5f9,
  slash: 0xcbd5e1,
  afterimage: 0x94a3b8,
  glow: 0xcbd5e1,
};

/** 按快照 archetypeId 解析主题色（SUMMON / UNKNOWN 回退到中性骨灰，不抛错）。 */
export function resolveArchetypeTheme(archetypeId: string): ArchetypeTheme {
  if (Object.prototype.hasOwnProperty.call(ARCHETYPE_THEMES, archetypeId)) {
    return ARCHETYPE_THEMES[archetypeId as ArchetypeId];
  }
  return NEUTRAL_THEME;
}

/** 是否为 5 大标准职业 id（类型守卫）。 */
export function isKnownArchetypeId(value: string): value is ArchetypeId {
  return Object.prototype.hasOwnProperty.call(ARCHETYPE_THEMES, value);
}
