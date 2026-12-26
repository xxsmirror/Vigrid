import type { ArchetypeConfig, ArchetypeId } from '../types/skills';

/** 5 大标准测试职业原型固定顺序。 */
export const ARCHETYPE_IDS: readonly ArchetypeId[] = [
  'WARRIOR',
  'ASSASSIN',
  'MAGE',
  'PRIEST',
  'NECROMANCER',
];

/**
 * 5 大标准测试职业基础面板（docs/spec.md 第 4 节）。
 * 五维总和严格 = 100；防御面板按职业定位给出。
 */
export const ARCHETYPES: Record<ArchetypeId, ArchetypeConfig> = {
  /** 重装/斗士：高 CON / STR，撞墙控制、破盾削韧、残血反杀测试。 */
  WARRIOR: {
    id: 'WARRIOR',
    name: '重装/斗士',
    role: '撞墙控制、破盾削韧、残血反杀',
    five: { con: 30, str: 32, agi: 18, int: 8, spi: 12 },
    pDef: 55,
    mDef: 35,
  },

  /** 刺客/游侠：高 AGI / STR，闪避暴击、拉扯风筝、打断奶妈前摇测试。 */
  ASSASSIN: {
    id: 'ASSASSIN',
    name: '刺客/游侠',
    role: '闪避暴击、拉扯风筝、打断奶妈前摇',
    five: { con: 18, str: 26, agi: 36, int: 10, spi: 10 },
    pDef: 30,
    mDef: 30,
  },

  /** 元素法师：高 INT / SPI，急速循环、弹道/地面区域 AoE、清召唤溢出测试。 */
  MAGE: {
    id: 'MAGE',
    name: '元素法师',
    role: '急速循环、弹道/地面区域 AoE、清召唤溢出',
    five: { con: 16, str: 8, agi: 18, int: 38, spi: 20 },
    pDef: 25,
    mDef: 45,
  },

  /** 神官/辅助：高 SPI / CON，短时厚盾、净化、可打断大奶、防拖平测试。 */
  PRIEST: {
    id: 'PRIEST',
    name: '神官/辅助',
    role: '短时厚盾、净化、可打断大奶、验证创伤与 25s 死斗防拖平',
    five: { con: 24, str: 10, agi: 14, int: 18, spi: 34 },
    pDef: 40,
    mDef: 50,
  },

  /** 死灵/召唤师：高 INT / SPI，召唤人口/掉血/挤开/本体阵亡全消与溅射平衡验证。 */
  NECROMANCER: {
    id: 'NECROMANCER',
    name: '死灵/召唤师',
    role: '召唤人口/掉血/挤开/本体阵亡全消与溅射平衡验证',
    five: { con: 18, str: 8, agi: 14, int: 32, spi: 28 },
    pDef: 30,
    mDef: 45,
    summonCap: 3,
  },
};
