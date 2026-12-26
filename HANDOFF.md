# HANDOFF.md — arena-wind-tunnel

## 当前阶段
Phase 1 · **Slice 5 已完成并封版**（下一切片：Slice 6）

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

### Slice 4：战场实体（弹道/地面区域/召唤物防崩铁律/拾取物）与无头主循环事件流
- 完成文件：
  - `src/types/events.ts`：`BattleEvent` 可辨识联合（CAST_START/ACTIVATE/INTERRUPT、DAMAGE、HEAL、WALL_SLAM、STATUS_APPLY/EXPIRE、PROJECTILE_SPAWN/HIT、ZONE_SPAWN/TICK、SUMMON_SPAWN/DESPAWN/OVERFLOW/DECAY、PICKUP_SPAWN/COLLECT、UNIT_DEATH、BATTLE_END）与 `BattleResult` / `BattleStats` / `BattleTeamSummary` / `BattleUnitSnapshot`
  - `src/types/entities.ts`：`BattleUnit` 完整运行态、`BattleUnitSetup`（含可选 `shield` / `trauma`）、`Projectile`、`GroundZone`、`Pickup`、轻量 `SkillDef`、`DecisionProvider` / `DecisionContext` / `UnitCommand`
  - `src/config/balance.ts`：`action.defaultInitialEnergy = 30`；新增 `summon`（`overflowRadius = 150`、`killCdRefundRatio = 0.30`、`spawnSpacing = 30`、`defaultSpawnOffset = {40, 0}` 等）与 `pickup`（`radius = 24`、`maxLifetimeMs = 10000`）
  - `src/core/entities.ts`：`stepProjectiles`、`stepGroundZones`、`stepPickups`、`spawnSummon`（FIFO 驱逐）、`stepSummonDecay`、`handleSummonKilled`（溢出溅射 + 返 CD）、`despawnSummonsOfOwner`、`activateSkill`、`buildDecisionContext`、`recordDamageOutcome`、`settleUnitDeaths` 等
  - `src/core/engine.ts`：`runBattle(config)`，固定 50ms / 20Hz、`MAX_TICKS = 1200`、单 Tick 确定性顺序、60s 超时裁决、`BattleStats` 与终局快照
  - `tests/entities-engine.test.ts`：Golden Case C 场景 1/2、召唤人口 FIFO 驱逐、弹道/地面区域/拾取物、确定性回放与日志开关、60s 硬超时裁决共 11 项
- 已固化规则（同步写入 `docs/spec.md`）：
  - 开局能量默认 `30`（未显式传 `energy` 时）；单 Tick 顺序 `决策钩子 → tickStatuses → stepActionState(ACTIVE 生效) → 移动/伪Z轴/软挤开/钳位 → 弹道/区域/拾取物 → 500ms 心跳 → 死亡清算与胜负`；`elapsedTicks = 决胜/超时 Tick 序号 + 1`，`BATTLE_END` 记录当前 tick/timeMs。
  - 弹道直线匀速（`projSpeedScale` 缩放）、自动瞄准最近敌方、边界与启用中石柱销毁不穿墙、超射程销毁；区域半径走 `aoeScale`、按 `tickIntervalMs` 周期生效、到期 Tick 先结算最后一次再销毁；拾取物仅存活英雄可拾取（24px 圆心距）、超时消失。
  - 召唤上限 FIFO 驱逐仅发 `SUMMON_DESPAWN(CAP_EVICTED)`（不发 `SUMMON_OVERFLOW`）；`SUMMON_OVERFLOW` 仅用于召唤物被击杀的溢出溅射（150px 内优先召唤主，`isSecondary` 真伤，返击杀者剩余 CD 30% 对齐 50ms）；本体阵亡同 Tick 全消（`OWNER_DEAD`）；新增 `SUMMON_DECAY` 事件；生成当 Tick 不衰减；`mass = 0.2`、半径 12px。
  - `recordEvents` 默认 `false`（`events` 为 `[]`，其余结果与开启录制一致）；同 seed/阵容/决策 100% 复现；60s 超时按剩余英雄血量百分比 → 总有效伤害 → 阵营 ID 字典序裁决（硬上限防死循环）。
  - 撞墙由 `performKnockback` 追加 `applyHardControl` 并同发 `WALL_SLAM` + `STATUS_APPLY`（不补发 `DAMAGE`）；`HEAL` 仅 `actualHeal > 0` 时发射。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：60 / 60 通过
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

### Slice 5：5 大职业原型 × 45 技能池与确定性英雄构筑生成器
- 完成文件：
  - `src/types/skills.ts`：`ArchetypeId`、`SkillSlot`、`SkillIntent`（10 标签含 `CLEANSE`）、`ArchetypeConfig`、`PoolSkillDef`、`HeroBuildOptions`、`HeroBuild`
  - `src/config/archetypes.ts`：5 大职业精确五维面板（`pDef/mDef`，死灵 `summonCap = 3`）
  - `src/config/skills.ts`：45 技能池（每职业 `1 BASIC + 2 MOBILITY + 4 CORE + 2 ULTIMATE`），覆盖近战/弹道/区域/治疗/护盾/召唤/位移/净化/状态/开局常驻被动
  - `src/types/entities.ts`：新增 `SkillExecuteConfig`、`DashSkillEffect`（`DASH_TO_TARGET`/`LEAP_TO_TARGET`/`BACKSTEP`）、`CleanseSkillEffect`、`PassiveSkillEffect` 与 `BattleUnit.passiveApplied`
  - `src/core/entities.ts`：`applyInitialPassives`（挂 `ensureUnitStat` 首次调用、`passiveApplied` 防重入）、`resolveExecuteMultiplier`（残血严格 `< thresholdPct` 同乘 `baseDmg`/`scalingStat`）、`activateDashSkill`、`activateCleanseSkill`（复用 `cleanseDebuffs` + `STATUS_EXPIRE`）；`shield` 技能最终护盾值吃 `healShieldMult × suddenDeathHealMult`；技能 `hot` 施加瞬间按施法者 `healShieldMult` 预乘快照
  - `src/core/roster.ts`：`generateHeroBuild` 确定性无放回抽 6 技能（5 次 PRNG）+ 可选零和五维波动（9 次 PRNG，默认关闭）；默认 `energy = BALANCE.action.defaultInitialEnergy (30)`
  - `tests/skills-archetypes.test.ts`：静态完整性、确定性盲盒抽签、45 技能全量引擎冒烟与关键机制专项（位移/净化/打断大奶/斩杀/死灵被动/召唤溢出/5 被动/厚盾与 HoT 倍率）共 19 项
- 已固化规则（同步写入 `docs/spec.md`）：
  - 五维面板与 45 技能池骨架；所有时间参数 50ms 对齐；意图标签合法不重复且 10 标签全覆盖；每职业 1 个开局常驻质变被动（全零时间/耗能、`ignoresGcd`）。
  - 被动大招可抽可主动释放为空操作；**Slice 6 Utility AI 必须过滤 `effect.kind === 'passive'`，永不主动施放被动**。
  - 净化复用 `cleanseDebuffs` 并对每个移除状态发 `STATUS_EXPIRE`；位移三模式终点统一 `clampToArena`、ACTIVE 帧一次性到达不新增事件、跳劈同帧设 `z/vz` 并立即结算落点命中；斩杀严格 `< thresholdPct` 同乘伤害与缩放属性。
  - `shield` 技能最终护盾值 `Math.round(baseAmount * caster.derived.healShieldMult * suddenDeathHealMult)`（神官「圣光厚盾」基础值 180 → 34 SPI 下 272 盾，30s 死斗 ×0.75 = 204）；技能施加 `hot` 时按 `Math.round(baseHealPerTick * caster.derived.healShieldMult)` 预乘快照，心跳不再重复乘倍率。
  - 目标选择：`lowest-ally` 含自身（血量百分比最低，平手按 unitId 字典序）；自动索敌/范围筛选按距离升序、平手按 unitId 字典序；后撤远离最近敌方。
  - `generateHeroBuild` 默认 `energy = BALANCE.action.defaultInitialEnergy (30)`、`unitId = ${archetype}-hero`、`teamId = team-a`、坐标 `(200, 250)`；PRNG 消费顺序 5（抽技能）+ 9（开启波动）；未知职业抛错。
  - `statMod` 暂未落地到属性结算，45 技能不使用 `statMod`。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：79 / 79 通过（既有 60 + Slice 5 共 19）
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

## 下一切片（Slice 6）
- 目标：Utility AI（3 轴性格 + 怪癖 + 技能意图评分）与 1v1 完整可运行对局。
- 约束：单切片推进，严禁提前实现 Slice 7；Utility AI 必须过滤 `effect.kind === 'passive'`，永不主动施放被动。

