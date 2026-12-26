# 10 - Architecture

## 目录边界（单向依赖，严禁循环引用）
- `src/types/`：纯类型定义与常量枚举（实体、技能、事件流、性格轴、配置契约）。零逻辑。
- `src/config/`：数值平衡表（五维系数、防崩阈值、竞技场尺寸）、5 职业原型与技能池静态数据。
- `src/core/`：无头战斗仿真内核（**必须 100% 确定性、纯内存、无 I/O**）：
  - `prng.ts`：种子随机数（Mulberry32）
  - `physics.ts`：圆碰撞、软挤开、边界/石柱撞墙与伪 Z 轴
  - `damage.ts`：7 步伤害与治疗结算管线（含创伤、护盾、事件钩子）
  - `status.ts`：Buff/Debuff、韧性与连控递减（DR）
  - `ai.ts`：Utility AI 效用打分（3 轴性格 + 怪癖 + 技能意图标签）
  - `engine.ts`：固定步长主循环（20Hz / 50ms Tick）与事件流发射器
- `src/sim/`：批量风洞调度器（并发/串行跑 1,000 场、配对生成）与 4 份体检报表统计器。
- `src/cli/`：命令行入口（单场详细战报回放、千场风洞体检导出）。
- `tests/`：单元测试、手算 Golden Tests、确定性回放校验测试。

## 依赖方向红线
- `core/` 只能依赖 `types/` 与 `config/`，**禁止**读取文件系统、环境变量或调用 `console.log`。
- `sim/` 依赖 `core/`，负责汇总指标；`cli/` 依赖 `sim/` 与 `core/`，负责格式化输出。

## Phase 2：前后端边界红线与快照协议

### 1. 模块依赖方向（单向硬隔离）
同仓新增 `src/client/` 承载前端演出与 UI，依赖关系严格单向：

- **允许**：`src/client/**` -> `src/core/**`, `src/config/**`, `src/types/**`
- **禁止**：`src/core/**`, `src/config/**`, `src/types/**` 导入任何 `src/client/**`、浏览器 API（`window` / `document` / `requestAnimationFrame` / WebGL / AudioContext）或前端依赖（`react` / `pixi.js` / `howler`）。
- **禁止**：`src/client/**` 导入 `src/sim/**` 或 `src/cli/**`（避免 Node 专属模块如 `node:fs` 泄漏进浏览器打包产物）。
- **禁止**：`src/core/**` 使用任何 Node 专属内置模块（`node:*`），确保同一份内核代码既能在 Node 千场风洞运行，也能被 Vite 直接打包到浏览器。

### 2. 双重自动门禁
1. **编译期门禁**：`tsconfig.core.json` 仅包含 `ES2022`（不含 `DOM`），任何在 `core/` 内误写 DOM/WebGL 引用均直接编译报错。
2. **测试期门禁**：在 `tests/architecture-boundary.test.ts` 中静态扫描 `src/core/`、`src/config/`、`src/types/` 的 `import` 语句，禁止出现 `client/`、`sim/`、`cli/`、`react`、`pixi.js`、`howler`、`node:`。

### 3. React 与 PixiJS 职责红线（严禁 60fps 进 React）
- **PixiJS 舞台层（`src/client/stage/`）**：独占 60fps 渲染循环（`app.ticker`），负责场地、小人部件动画、帧间插值、顿帧、震屏、刀光/粒子、飘字、头顶微型血条/护盾/创伤/能量条。
- **回放驱动层（`src/client/playback/`）**：纯 TypeScript，不依赖 React 或 PixiJS。负责持有预计算战报、推进 `visualTimeMs`、处理倍速/暂停/顿帧计时、将跨越的 `BattleEvent` 分发给 VFX 与音频订阅者。
- **React UI 层（`src/client/ui/`）**：仅处理低频交互与信息面板（战前选角/盲盒、播放控制条、顶部低频状态栏、战后折叠数据明细）。严禁把单位逐帧坐标 `(x, y)` 塞入 React `useState`。

### 4. `src/core/` 渲染快照最小协议（Zero-Cost When Off）
`BattleEvent[]` 只记录离散事件，无法单独支撑 60fps 平滑位移与状态插值；渲染层又严禁持有 `core/` 内部可变实体的活引用。因此 `runBattle()` 扩展一个**默认关闭、开启才分配内存**的最小只读快照协议：

- **开关**：`RunBattleOptions` 新增 `recordSnapshots?: boolean`（默认 `false`）。
- **零开销约束**：当 `recordSnapshots` 为 `false` 时，千场风洞（`src/sim/`）与既有 106 项测试不得产生额外对象分配，运行耗时不得出现可观测回退。
- **不可变纯数据（POJO）**：每 1 个逻辑帧（50ms / 20Hz）结束时，若开启开关，向 `BattleResult.frames` 推入一份扁平、可 JSON 序列化的 `BattleFrameSnapshot`：

```ts
// 建议置于 src/types/snapshot.ts（仅纯类型，零运行时依赖）
export interface UnitSnapshot {
  readonly id: string;
  readonly teamId: number;
  readonly archetypeId: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: number;       // 弧度
  readonly z: number;            // 伪 Z 轴高度（默认 0，用于击飞/跳跃落地烟尘）
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly trauma: number;       // 创伤值（血量上限压制量）
  readonly energy: number;
  readonly maxEnergy: number;
  readonly actionState: 'idle' | 'move' | 'windup' | 'active' | 'recover' | 'stunned' | 'dead';
  readonly actionId: string | null;
  readonly actionProgress: number; // 0~1，用于前摇蓄力/挥砍动作对齐
  readonly teleported: boolean;    // 本帧是否发生瞬移，通知渲染层跳过 lerp 插值
  readonly statusIds: readonly string[];
}

export interface ProjectileSnapshot {
  readonly id: string;
  readonly ownerId: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
}

export interface BattleFrameSnapshot {
  readonly tick: number;
  readonly timeMs: number;
  readonly units: readonly UnitSnapshot[];
  readonly projectiles: readonly ProjectileSnapshot[];
}
```