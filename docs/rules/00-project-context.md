# 00 - Project Context

## 项目定位
- **产品形态**：2D 平面纯自动竞技场战斗（电子斗蛐蛐），核心爽点为英雄养成、小人反杀与赛季榜单。
- **信息分层**：前台面向玩家保留悬念与模糊评级，后台内核全透明，完整记录每帧战斗事件与底层数值。

## 两阶段边界
- **Phase 1（当前）**：纯 TypeScript 无头仿真内核 + 1,000 场批量模拟风洞 + 4 份体检报表（CLI / JSON / Markdown 输出）。**严禁引入任何 DOM、Canvas、PixiJS、React 或音频依赖。**
- **Phase 2（未来）**：接入 Vite + React + PixiJS v8 + Howler.js，直接消费 Phase 1 输出的确定性 `seed` 与 `BattleEvent[]` 回放流。

## 技术栈
- 运行时：Node 20+（ESM，`"type": "module"`）
- 语言与工具：`typescript`、`tsx`、`vitest`、`@types/node`（零额外重型运行时依赖）