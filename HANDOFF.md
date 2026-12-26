# HANDOFF.md — arena-wind-tunnel

## 当前阶段
Phase 1 · **Slice 3 已完成并封版**（下一切片：Slice 4）

## 已完成切片

### Slice 1：骨架、PRNG、五维推导与伤害/治疗结算管线
- 完成文件：
  - `src/types/combat.ts`：Prng、五维/衍生属性、战斗单位切片、伤害/治疗入参与结果、死斗/DR 类型
  - `src/config/balance.ts`：集中存放 docs/spec.md 全部平衡常量
  - `src/core/prng.ts`：Mulberry32 确定性 PRNG 与单测用 `SequencePrng`
  - `src/core/stats.ts`：五维推导、双曲线防御、50ms 对齐急速/CD/GCD、25s 死斗倍率、8s 滑动窗口连控递减（含 statusResist 折减、第 4 次 4000ms 霸体并清空连控链）
  - `src/core/damage.ts`：7 步伤害结算管线与受创伤上限截断的治疗函数
  - `tests/golden.test.ts`：Golden Case A/B、独立手算基线 A/B、PRNG 确定性回归
- 已固化规则（同步写入 `docs/spec.md`）：
  - 反伤（`isSecondary: true`）：真实伤害不吃防御，先由受击方（攻击者）护盾 1:1 吸收（不吃破盾倍率），溢出部分再扣血并按 18% 转化为创伤，不再触发任何钩子。
  - 连控 DR：基础时长先按 `1 - statusResist` 折减，再按 100%→50%→25% 衰减并 50ms 对齐；第 4 次触发 4000ms 霸体并清空连控链，霸体结束后重新从 100% 计算。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：21 / 21 通过
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

### Slice 2：2D 空间物理、圆碰撞软挤开、石柱与撞墙机制、伪 Z 轴
- 完成文件：
  - `src/types/spatial.ts`：`Vec2`、`SpatialEntity`、`PillarConfig`、`ArenaConfig`（含 `pillarsEnabled`）、`WallImpact`、`WallSlamResult`、`KnockbackInput/Result`（含可选 `elapsedSec`）、`ArenaClampResult`、`SeparationResult`、`VerticalStepResult`
  - `src/config/balance.ts`：`arena` 新增 `pillarsEnabled: true`；新增 `spatial`（`heroRadius=20`、`summonRadius=12`、`knockbackMaxStepPx=10`、`pillarResolveMaxPasses=4`、`gravity=900`、`airbornePassZ=30`）
  - `src/core/physics.ts`：`resolveSoftSeparation`、`clampToArena`、`applyKnockback`、`stepVerticalPhysics`（另导出 `isAirborne` / `AIRBORNE_PASS_Z`）
  - `tests/physics.test.ts`：Golden Case C 空间部分、石柱防隧穿与空场开关、质量加权挤开与重合防 NaN、常规钳位不触发撞墙、伪 Z 抛物线/落地归零/越障、无敌免伤免晕不污染连控链、30s 死斗撞墙 ×1.30、零方向与 mass 下限保护
- 已固化规则（同步写入 `docs/spec.md`）：
  - 击退：`actualKb = baseKb / max(0.1, mass)`，每步 ≤ 10px 分段步进防石柱隧穿；同一步同时碰边界与石柱时记为石柱；撞墙后立即停止并钳位至合法边缘。
  - 撞墙伤害：固定物理伤害 `raw = 8% * maxHp`（`isSecondary: true`，不可闪避/暴击/±8% 浮动、不计格挡，走 `pDef` 双曲线减伤，死斗增伤按 `elapsedSec` 透传且默认 0，护盾 1:1 吸收不吃破盾倍率，溢出扣血转 18% 创伤）；撞墙眩晕 600ms 走 `statusResist` 与连控 DR。
  - 无敌目标撞墙同时免疫伤害与眩晕，直接跳过 `resolveHardCc` 不计入连控 DR 链；非无敌目标即使伤害被护盾全额吸收仍正常触发眩晕。
  - 软挤开按反质量比推开，坐标完全重合时按 `id` 字典序确定默认方向（无 NaN）；高空（`z >= 30px`）与地面单位不同层不互相挤开，同层仍互相挤开；推开后各自钳位（靠墙接受微量重叠）。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：36 / 36 通过
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

### Slice 3：动作状态机、Buff/Debuff 与连控驱动、500ms 心跳与死斗疲劳
- 完成文件：
  - `src/types/action.ts`：动作状态枚举、施法上下文、冷却/充能/GCD 槽位、状态效果（限时护盾、DoT、HoT、无敌、格挡、霸体、眩晕、属性修正）与 `ActionUnit`
  - `src/config/balance.ts`：新增 `action`（`defaultMaxEnergy = 100`、`interruptCdPenaltyRatio = 0.5`、`interruptEnergyPenaltyRatio = 0.5`）
  - `src/core/status.ts`：`applyStatus`、`tickStatuses`、`applyHardControl`、`cleanseDebuffs`、`stepHeartbeat`
  - `src/core/action.ts`：`startCast`、`stepActionState`、`interruptCast`
  - `tests/state-machine.test.ts`：Golden Case C 时间轴、前摇打断、逐 Tick 连控递减与霸体、500ms 心跳与 30s 死斗、净化、护盾到期与 Buff 时长缩放等 13 项
- 已固化规则（同步写入 `docs/spec.md`）：
  - 前摇归零 Tick 置 `ACTIVE` 并在该刻扣完整能量/进完整 CD/GCD/消耗充能，下一 Tick 转 `RECOVERY`；打断仅扣 50% 能量与 50% 对齐冷却。
  - 每 Tick 顺序 `tickStatuses → stepActionState → stepHeartbeat`；心跳仅在 `tick > 0 && tick % 10 === 0` 执行，DoT 走 7 步管线（`isSecondary: true`、可致死）。
  - 状态刷新/净化/护盾到期清零/霸体与 DR 链约定；HoT 施加时按施法者 `healShieldMult` 预乘快照；Phase 1 护盾共用 `id: 'shield'` 槽位。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：49 / 49 通过
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

## 下一切片（Slice 4）
- 目标：战场实体（弹道、地面区域、召唤物防崩铁律、拾取物）与事件流回放器（跑通 Golden Case C 全部）。
- 约束：继续遵守单切片推进，严禁提前实现 Slice 5+（技能池、AI、千场风洞等）。
