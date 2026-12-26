# Vigrid Phase 2 规格说明书：视觉与打击感演出层

## 1. 核心架构决策：预演回放驱动（Pre-Run Deterministic Playback）
Phase 1 单场战斗在 JS 中仅需约 4ms 即可演算完毕。Phase 2 默认采用**“先演算，后回放”**模式：
1. 战前确定 `seed` 与阵容配置，调用 `runBattle({ ..., recordEvents: true, recordSnapshots: true })`，在 5ms 内拿到完整的 `frames[]`（20Hz 快照）与 `events[]`（离散战斗事件）。
2. `BattlePlayer` 维护独立的演出时钟 `visualTimeMs`（由 60fps `app.ticker` 驱动）：
   - **丝滑插值**：根据 `tick = Math.floor(visualTimeMs / 50)` 与 `alpha = (visualTimeMs % 50) / 50`，对 `frames[tick]` 与 `frames[tick + 1]` 做坐标与朝向插值；若 `frames[tick + 1]` 标记 `teleported: true`，则跳过插值直接跳变坐标。
   - **原生支持顿帧（Hitstop）**：暴击、重击、撞墙时，`BattlePlayer` 暂停推进 `visualTimeMs` 40~90ms（角色与物理动作冻结，但震屏、闪白、粒子火花按真实时间 `dt` 播放）。逻辑核完全不知道顿帧存在，确定性零风险。
   - **原生支持倍速/重播/进度条**：0.5x / 1x / 2x / 4x 切换、暂停、重播同种子、拖拽时间轴复盘 1v5 反杀瞬间全部免费获得。

## 2. 目录结构规划（`src/client/`）

```text
src/client/
├── main.tsx                 # React 挂载入口 + Tailwind CSS 引入
├── App.tsx                  # 顶层状态机（战前 / 战斗中 / 战后）
├── index.css                # @import "tailwindcss"; 及自定义主题变量
├── playback/
│   ├── BattlePlayer.ts      # 演出时钟、倍速、顿帧、事件游标分发（纯 TS）
│   └── interpolator.ts      # 20Hz -> 60fps 帧间插值（含瞬移跳变、角度最短路径）
├── stage/
│   ├── ArenaApp.ts          # PixiJS v8 Application 生命周期与响应式缩放
│   ├── layers/              # 分层容器：地面/柱子、阴影、角色、特效、头顶血条、飘字
│   ├── rig/                 # 程序化部件拼装小人 + Shader 换色 + 动作程序动画
│   ├── vfx/                 # 刀光、拖尾、残影、落地烟尘、撞墙碎石、震屏、闪白
│   └── hud/                 # 世界空间血条/创伤条/护盾条/能量条
├── audio/
│   └── SoundManager.ts      # Howler.js 封装（音高微随机防听觉疲劳、打击权重映射）
└── ui/
    ├── PreBattlePanel.tsx   # 选角/盲盒抽签/性格与怪癖展示/种子输入
    ├── PlaybackControls.tsx # 暂停、倍速、重播同种子、进度条
    └── PostBattleDrawer.tsx # 折叠式硬核数据明细面板（伤害/承伤/控制/事件流）
```

## 3. Slice 切片路线（严格单切片循环）

| Slice | 主题 | 核心交付 | 验收标准（DoD） |
| :--- | :--- | :--- | :--- |
| **S0** | 工程骨架与门禁 | Vite + React + Tailwind v4 + PixiJS v8 接入；双 `tsconfig`；空目录骨架；边界门禁测试 | `npm test` 106+1 全绿；`npm run dev` 打开空白竞技场页无报错；`npm run build:client` 通过；千场风洞回归正常 |
| **S1** | 最小可运行回放器 | `core/engine.ts` 增加 `recordSnapshots`；`BattlePlayer` + `interpolator`；PixiJS 场地/柱子/几何占位小人；React 播放控制条 | 输入 `seed=20260101` 可完整观看 60fps 丝滑回放；同种子重播轨迹像素级一致；关闭快照时千场风洞耗时无回退 |
| **S2** | 代码打击感底座 | 顿帧（Hitstop）、受击闪白、方向性震屏、分层飘字（暴击/擦伤/护盾/创伤/治疗）、撞墙冲击波与碎石粒子 | 暴击与撞墙能明显感受到“停顿 + 闪白 + 方向后坐力”；飘字不重叠遮挡；顿帧不改变最终战局结果 |
| **S3** | 程序化小人与动作演出 | 5 职业部件拼装骨架、Shader 动态换色、前摇蓄力/挥砍拉伸（Squash & Stretch）、武器刀光拖尾、位移残影、伪 Z 轴投影与落地烟尘 | 不看文字标签即可凭轮廓、武器与动作区分 5 职业；攻击前摇与命中帧在视觉上严格对齐事件帧 |
| **S4** | 信息分层 UI（战中 + 战后） | 世界空间四合一状态条（血量 + 创伤灰条 + 护盾白条 + 能量条 + 关键状态图标）；顶部极简对局栏；战后折叠式硬核数据面板 | 战斗中画布占比不低于 80%；点击战后展开可核对每位英雄的伤害构成、减伤、控场时长与关键事件 |
| **S5** | 音效与打击反馈层 | Howler.js 接入；轻/重/暴击/破盾/撞墙/死亡音效映射；±8% 音高随机防机械感；全局静音与音量控制；首次交互解锁 AudioContext | 2x/4x 倍速下音效自动节流不爆音；无外部音频资源缺失导致的运行时异常 |
| **S6** | 战前盲盒与编队流程 | 战前职业/技能/种子配置面板、盲盒抽签悬念过场、3 轴性格与 4 怪癖可视化标签；支持 1v1 与多打多渲染适配 | 完整跑通“盲盒抽签 -> 看打架 -> 战后复盘 -> 换种子或重播”闭环 |
| **S7** | 养成外观进化与手感联调 | 英雄养成阶位对应的程序化外观叠层；结合画面手感集中处理 Phase 1 遗留调参项（神官 vs 刺客、法师位移槽与神官大招槽） | 外观阶位切换平滑无卡顿；调参后 1,000 场风洞 5 职业胜率、均时、爆冷率全部维持健康区间 |

## 4. 明确非目标（Phase 2 不做）
- 不做手动操作输入（坚持零手操纯自动战斗）。
- 不做后端联机服务器与持久化数据库（赛季排行与存档留待 Phase 3）。
- 不采购或手绘整套帧动画序列图（坚持程序化拼装 + Shader 驱动）。