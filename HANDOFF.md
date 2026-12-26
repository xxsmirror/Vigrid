# HANDOFF.md — arena-wind-tunnel

## 当前阶段
Phase 2 · **S0 工程骨架 + S1 最小可运行竞技场回放器已完成并封片**（Phase 1 Slice 1～7B 全部完成并封版，里程碑标签：`v1.0.0-wind-tunnel`；下一切片：Phase 2 S2 代码打击感底座，见文末遗留备忘）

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

### Slice 6：Utility AI（3 轴性格 + 怪癖 + 技能意图评分）与 1v1 完整自动对局
- 完成文件：
  - `src/types/ai.ts`：`RiskAppetite`（`BERSERKER`/`CAUTIOUS`/`STEADY`）、`TeamFocus`（`PROTECTOR`/`FINISHER`/`GIANT_SLAYER`）、`CastStyle`（`BURST_DUMP`/`REACTIVE`）、`QuirkId`（`WALL_BANGER`/`BLOODLUST`/`OVERCAUTIOUS`/`SPELL_WEAVER`）、`PersonalityProfile`、`DEFAULT_PERSONALITY`、`PersonalityProfileLookup`、`UtilityAiOptions`/`UtilityAiConfig` 及 roster 交叉扩展类型（`HeroBuildPersonalityOptions`/`HeroBuildWithPersonality`/`BattleUnitSetupWithPersonality`）
  - `src/core/roster.ts`：新增确定性 `generatePersonality(prng)`（3 轴 + 0～1 怪癖，固定消费 4 次 PRNG）；`generateHeroBuild` 支持可选 `personality?: boolean | PersonalityProfile`（默认不附带且不额外消费 PRNG，显式传 `true` 时在技能与波动之后消费）
  - `src/core/ai.ts`：`createUtilityAi(profilesByUnitId, options?)` 实现 Slice 4 `DecisionProvider`——硬过滤（永不施放 passive；冷却/能量/射程满足；满血 HEAL、无 Debuff CLEANSE、召唤人口已满均硬拦截）、索敌降权（敌方召唤物 ×0.35 除非射程内无本体；`FINISHER` 低血 / `GIANT_SLAYER` 高血上限 / `PROTECTOR` 贴脸近战加权）、技能意图效用评分 + 3 轴/怪癖修正（含 `REACTIVE` 对 `WINDUP`（前摇 ≥300ms 大倍率）提升 CC/SHIELD/KITE）、移动与确定性切向绕柱、`isSummon` 单位内置确定性 AI
  - `tests/ai.test.ts`：性格差异行为（`REACTIVE` 刺客打断读条大奶、30% 残血 `CAUTIOUS` vs `BERSERKER`、满血 HEAL / 无 Debuff CLEANSE / passive 过滤、正向 CLEANSE、纯被动零施放）、召唤降权与召唤物行动（本体与召唤物同射程锁本体、真实死灵骷髅移动、带技能召唤物接近并造成伤害）、隔柱绕行防卡死、50 场全职业不变式与确定性回放、性格生成器与 `generateHeroBuild` 扩展共 13 项
- 已固化规则（同步写入 `docs/spec.md`）：
  - 满血 HEAL 既评分 ×0.05 又在候选硬过滤中拒绝；无负面状态 CLEANSE 不进入候选；召唤人口已满跳过 SUMMON 施法；同分按 `skillId` 字典序较小者胜。
  - 引擎 `SkillDef` 不含 `intents`，AI 以类型安全可选读取 + 按 `effect` 形态推断兜底。
  - 射程门槛按最近任意敌方判定、走位/风筝/撤退按选中目标距离判定；近战停步阈值 `min(ideal + 15, max(27.5, attackReach - 5))`。
  - 绕柱按 `pillar.radius + unit.radius + 14` 扩张做切向绕行，等代价平手按「更小 y 优先、再更小 x」；引擎近战判定按圆心距、不检查石柱遮挡（贴柱仍可命中），绕柱逻辑只服务移动寻路。
  - 召唤物优先追击最近的敌方非召唤英雄本体，无敌方英雄时攻击最近的任意敌方单位。
- 50 场抽样基线（5 职业 × 5 职业 × 2 站位变体 = 50，种子 `5000 + n*17`，`recordEvents: true`）：
  - **超时 0 场**（50/50 `ELIMINATION`），平均 `439.3 ticks ≈ 21,966 ms ≈ 22.0s`；最短 166 ticks（`MAGE vs ASSASSIN v0`），最长 1030 ticks（`PRIEST vs PRIEST v0`）。
  - 职业胜负：`WARRIOR` 18/20（均 397.3 ticks / 均伤 1620）、`PRIEST` 14/20（733.8 / 1564）、`ASSASSIN` 8/20（307.4 / 1046）、`MAGE` 5/20（354.1 / 1457）、`NECROMANCER` 5/20（404.0 / 1260）。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：92 / 92 通过（既有 79 + Slice 6 共 13）
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

### Slice 7A：千场数值风洞调度器 + 4 份体检报表聚合器 + CLI + 调参前基线
- 完成文件：
  - `src/types/sim.ts`：`WindTunnelConfig` / `ResolvedWindTunnelConfig`、`MatchParticipantRecord` / `MatchRecord`、`ArchetypeMatrixReport`、`DurationReport`、`UpsetReport`、`SkillRadarReport`、`PersonalityRadarReport`、`WindTunnelReport` 等结构化类型
  - `src/sim/runner.ts`：确定性批量调度器 `runWindTunnel(config)`（纯内存无 I/O）；默认 `matches = 1000`、`baseSeed = 20260101`；`buildArchetypePairings()` 5x5 有序轮转（1000 场 = 每种对阵各 40 场，镜像 200 / 非镜像 800）；`mixSeed(base, salt)` 确定性子种子；每场 `generateHeroBuild(..., { personality: true })` 生成双方 6 技能与性格，站位左右对称 x=140/660、纵道 y=150/250 交替；强制 `recordEvents: false`；配置消毒（场次钳位 [1, 10000]、种子转 uint32）
  - `src/sim/report.ts`：纯函数 `buildWindTunnelReport(records, config?)` 与 `formatReportMarkdown(report)`；`REPORT_TARGETS` 集中存放目标阈值（健康区间 44%~56%、极端克制 >70%/<30%、时长 [18s, 35s]、硬超时 <1%、爆冷率 [15%, 25%]、强弱分明差 ≥10%、雷达样本 ≥20 且偏离 >±12%）
  - `src/cli/wind-tunnel.ts`：批量入口（`--matches/--seed/--out/--json/--pillars/--variance/--no-out/--no-json`）与单场回放（`--replay --seed --a --b`）；用 `process.hrtime.bigint()` 计时（无 `Date.now()`）；文件首行加 `/// <reference types="node" />`（`tsconfig.json` 未配置 node types 且不在本切片文件边界内）
  - `tests/sim.test.ts`：50 场两次确定性报告全等、25 配对均衡与站道交替、双方构筑合法、4 份报表字段完整与零 NaN/Infinity、Markdown 冒烟、空记录鲁棒、合成记录阈值（极端克制 / 健康区间 / 时长判定 / 爆冷率 / OP/UP 与 12% 严格边界）共 14 项
  - `package.json`：`sim` → `tsx src/cli/wind-tunnel.ts`，新增 `replay`
  - `.gitignore`：追加 `reports/`（基线报告与大 JSON 不入库）
- 已固化口径（同步从类型注释与 Markdown 口径说明可查）：
  - 矩阵单元 `cell[a][b]` 统计 a 对 b 的全部遭遇战（双站序合并，非镜像 1 场 = 1 次登场，镜像 1 场 = 2 次登场）；镜像格恒约 50%；对阵胜率互逆和为 1。
  - 死斗阈值 `elapsedMs > 25000`（引用 `BALANCE.suddenDeath.startSec`），硬超时 `outcome === 'TIMEOUT'`（60s）；P50/P90 用最近秩法；均值目标 [18s, 35s] 含端点，硬超时率 <1% 严格小于。
  - 爆冷率仅在非镜像中统计：先验劣势方 = 对阵综合胜率较低（< 50%）一方，其获胜即爆冷；`|wrA - wrB| >= 10%` 计入强弱分明口径。
  - 雷达场均伤害/治疗/护盾因强制 `recordEvents: false` 且禁改 core，取携带该技能/性格的英雄 `BattleStats.perUnit` 均值（不含召唤物）；样本 < 20 或 0 登场不标红、`deviation = 0`。
- 1,000 场调参前原始基线（`baseSeed = 20260101`，石柱开、五维波动关，单次耗时 4,163.7 ms ≈ 4.16s，产物 `reports/baseline.md` / `reports/baseline.json`）：
  - 5x5 职业总胜率：**WARRIOR 89.3%（+314） / PRIEST 60.0%（+80） / MAGE 41.3%（-70） / ASSASSIN 29.8%（-162） / NECROMANCER 29.8%（-162）**；5 职业全部超出 [44%, 56%] 健康区间；16 组极端克制格（WARRIOR 对非刺客 3 职业 97.5%~100%，PRIEST 对 ASSASSIN 100%/对 MAGE 85%，MAGE 对 ASSASSIN 81.3%，ASSASSIN 对 NECROMANCER 78.8%）。
  - 对局时长：均值 **21.8s**（达标 [18s, 35s]）、P50 16.5s、P90 40.0s、最短 5.0s、最长 58.8s；死斗（>25s）38.0%（380 场），硬超时 0 场（0.0%）→ 判定 **PASS**（P90 偏长与 38% 死斗率是被大量短局拉低均值的长尾形态）。
  - 盲盒爆冷率：全量非镜像 **13.6%（109/800）**，强弱分明口径同样 13.6%（109/800，800 场非镜像对局胜率差均 ≥10%）→ 判定 **FAIL**（距 15% 下界差 1.4pp）。
  - 雷达：OP 13 项（9 个 WARRIOR 技能 + 4 个 PRIEST 技能），UP 20 项（9 ASSASSIN + 9 NECROMANCER + 2 MAGE）；3 轴性格 + 怪癖均无标红（胜率 46.9%~52.7%）。注意技能胜率继承了所属职业整体胜率，调参时需结合职业内相对差异解读。
- 验收记录：
  - `npx tsc --noEmit`：通过
  - `npm test`：106 / 106 通过（既有 92 + Slice 7A 共 14）
  - 零 `Math.random()`、零 `Date.now()`、零 `any`；`src/sim/` 零 node 导入 / 零 I/O

### Slice 7B：召唤物内置普攻 + `BASIC` 攻速接入 + 首轮 5 职业平衡调参 + 千场风洞验收
- 完成文件：
  - `src/core/entities.ts`：新增 `SUMMON_BASIC_SKILL`（`id: summon_basic_strike`、`slot: 'BASIC'`、意图 `SUSTAIN`、`windupMs 0` / `recoveryMs 100`、0 耗能、`cooldownMs 1000`、近战 `range 55`、伤害 `baseDmg 18 + 0.26 × 召唤主 magicAtk`、物理可闪避）；`buildSummonUnit` 注入 `skills: [SUMMON_BASIC_SKILL]` 并写入 `magicAtk = Math.max(0, owner.derived.magicAtk)`
  - `src/core/action.ts`：`startCast` 对 `isBasicSlotSkill`（技能表内 `slot === 'BASIC'`）的技能按 `roundTo50(baseCd / atkSpeedMult)` 缩减实际冷却，下限 `max(300ms, 当前 GCD)`；不带 `skills` 的裸技能保持原口径（不影响 Golden A/B/C 与状态机单测）
  - `src/sim/report.ts`：4.2 技能雷达表新增「相对本职业偏差」列（= 技能登场胜率 − 所属职业总胜率）与口径说明
  - `src/config/skills.ts`：45 技能首轮平衡调参（WARRIOR 降伤/降盾/降续航收敛为高坦+控场；PRIEST 显著降 smite 输出；ASSASSIN 提爆发/斩杀/千刃乱舞/截脉踢打断；MAGE 加强 blink/arcane_overload 等弱势技能；NECROMANCER 骷髅移速 140/150→185/195 并微调召唤物血量与本体伤害）
- 已固化规则（同步写入 `docs/spec.md`）：
  - 召唤物内置普攻 18 + 0.26 × 召唤主魔攻，0 耗能/1000ms CD/近战 55px。
  - `BASIC` 实际冷却 = `max(300ms, GCD, roundTo50(baseCd / atkSpeedMult))`，与急速缩减叠加。
  - 指标修订备忘：当前风洞口径下「爆冷率 [15%, 25%]」与「5x5 全零极端格（每格 ≥30%）」**数学互斥**（10 组对阵劣势方均 ≥30% → 爆冷率必然 ≥30%）；同时消除极端格需在 Phase 2 修订指标口径。
- 最终基线（1,000 场，`seed = 20260101`，石柱开、五维波动关，产物 `reports/tuned-v1.md` / `reports/tuned-v1.json`，`reports/` 已列入 `.gitignore` 不入库）：
  - `npx tsc --noEmit`：通过；`npm test`：**106 / 106 全绿**（含 Golden Tests 与 50 场不变式测试）
  - 5x5 职业总胜率（全部落入 [44%, 56%] 健康区间）：**WARRIOR 54.3% / ASSASSIN 45.8% / MAGE 48.8% / PRIEST 49.3% / NECROMANCER 52.0%**（调参前：W 89.3 / A 29.8 / M 41.3 / P 60.0 / N 29.8）
  - 对局时长：均值 **22.1s**（P50 17.4s、P90 38.5s、min 4.0s、max 58.0s），死斗 (>25s) 38.4%，**硬超时 0.0%** → 时长目标 PASS
  - 盲盒爆冷率：全量非镜像 **24.1%（193/800）**，强弱分明口径同样 24.1% → PASS（贴上限，确定性种子下可复现）
  - 雷达：技能 OP 3 项（`mage_arcane_veil` 63.2%、`priest_benediction` 62.1%、`warrior_charge` 62.3%）、UP 2 项（`mage_blink` 33.7%、`priest_divine_hymn` 36.0%）；性格轴与怪癖 0 OP / 0 UP（胜率 45.4%～53.4%）
  - 极端克制格：因与爆冷率上限数学互斥，保留 7 组方向性天克（P≫A 100%、N≫P 93.8%、A≫W 82.5%、M≫A 78.8%、A≫N 75%、W≫P 72.5%、W≫N 71.3%）
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

## Phase 2 已完成切片

### S0：工程骨架与门禁
- Vite 8 + React 19 + Tailwind v4 + PixiJS v8 接入；双 `tsconfig`（core / client）隔离；`src/client/` 空目录骨架；`architecture-boundary.test.ts` 边界门禁。
- 验收记录：`npm test` 107 / 107 通过（Phase 1 106 + S0 门禁 1）；`npm run dev` 空白竞技场页无报错；千场风洞回归正常。

### S1：最小可运行竞技场回放器
- 完成文件：
  - `src/types/snapshot.ts`：`UnitSnapshot`、`ProjectileSnapshot`、`BattleFrameSnapshot`、`BattleReplayResult`（`BattleResult` + 只读 `frames`）
  - `src/core/engine.ts`：`runBattle` 新增 `recordSnapshots?: boolean`（默认 `false`）；关闭时 `recorder = null` 零分配并返回共享冻结 `EMPTY_FRAMES`；开启时每逻辑帧末记录只读 POJO 快照，包含 `vx/vy`、`facing`、`actionProgress`、`statusIds` 与 dash 激活 `teleported` 标记，并过滤 `despawned` 召唤物
  - `src/client/playback/interpolator.ts`（纯 TS）：`normalizeAngle` / `lerpAngleShortest` 最短弧角度插值；`interpolateFrames` 线性字段插值、离散字段取 A、`actionProgress` 仅在同状态同技能时插值、`frames[tick+1].teleported === true` 直接跳变、末帧钳位与空/非法输入保护
  - `src/client/playback/BattlePlayer.ts`（纯 TS）：独立视觉时钟 `visualTimeMs`、播放 / 暂停 / 重播 / `seek` / 倍速 `0.5x/1x/2x/4x`、事件游标按 `timeMs` 单次派发、状态变更订阅（常规 `advance` 不触发订阅）
  - `src/client/stage/ArenaApp.ts`：PixiJS v8 `Application` 生命周期与 StrictMode 防泄漏（局部实例 `await init` 后若已 `destroyed` 立即销毁且不挂载 canvas；`destroy` 幂等）、`ResizeObserver` 响应式缩放、ticker 独占逐帧采样渲染；最小视觉占位（边界 + 网格 + 石柱 + 阵营色圆形小人 + 朝向线 + 头顶血条 + 投射物 + 死亡变暗）
  - `src/client/ui/PlaybackControls.tsx`、`src/client/App.tsx`：React 低频控制条（播放/暂停、重播、倍速、进度条拖拽、时间显示）；`App.tsx` 以 `seed=20260101` 生成 WARRIOR vs MAGE 回放，进度 100ms 节流同步，结束显示胜负徽章
  - `tests/architecture-boundary.test.ts`：新增播放层门禁（`src/client/playback/**` 禁止 `react` / `react-dom` / `pixi.js` / `howler`）
  - `tests/replay-snapshot.test.ts`（17 项）：快照开关零分配与引用共享、开关不影响 `seed=20260101` 战果/事件流、逐帧 POJO 结构、dash 瞬移标记（`windup=0` 与 `windup=100` 两条路径）、插值器全场景、BattlePlayer 状态机与 60fps 回放确定性
  - `package.json`：冒号脚本名改为连字符（`build-client` / `typecheck-core` / `typecheck-client`），规避 npm 8 Windows 冒号脚本名临时文件非法错误；`docs/spec-phase2.md` 同步命令名
- 已固化规则：
  - 快照开关默认关闭且零分配；`teleported` 语义为产生该帧的 tick 内发生 dash 技能激活，插值区间 `[tick-1, tick)` 直接采用该帧状态不插值。
  - 播放层纯 TS 禁依赖 React / PixiJS / 音频库；60fps 逐帧推进只走 PixiJS `app.ticker`，React 只保留低频控制状态。
  - 禁改战斗数值 / AI / 技能 / 伤害 / 物理与 `src/sim/**`、`src/cli/**`；风洞行为保持原样。
- 验收记录：
  - `npm run typecheck`：core + client 双 `tsconfig` 通过（零 `any`，`core/` 零 DOM 污染）
  - `npm test`：**125 / 125 全绿**（Phase 1 106 + S0 1 + S1 18：`replay-snapshot.test.ts` 17 + 播放层边界门禁 1）
  - 千场风洞回归：`npm run sim -- --no-out --no-json` 耗时 **3,792.3 ms（3.79s）**，对比 Phase 1 基线 4,163.7 ms 无回退
  - `npm run build-client`：通过，产出 `dist/client/`（783 modules，`index.html` + `assets/`）
  - 浏览器运行态实测 7/7 通过：`seed=20260101` WARRIOR vs MAGE 约 **11.80s** 自动播完（`MAGE 胜 · 击倒`）；StrictMode 下 `canvas` 恒为 1；暂停/播放/0.5x/1x/2x/4x/拖拽/重播均正常；Console 无 error/warn
  - 零 `Math.random()`、零 `Date.now()`、零 `any`

## 遗留调参备忘（留待 Phase 2 结合画面手感与多打多一并调整）
- **神官 vs 刺客 100% 压制**：PRIEST 的护盾/治疗/净化链对 ASSASSIN 形成完全克制，A 对 P 胜率 0.0%（同时 A 对 M 21.3%、对 W 17.5%）。后续需将 P 对 A 的压制从「能拖且能反杀」改为「能拖但输出不足以反杀」，并配合多打多稀释单挑天克。
- **法师位移槽二选一强度差**：`mage_arcane_veil` 63.2%（相对本职业 +14.5%）与 `mage_blink` 33.7%（相对本职业 −15.1%）同槽位强度方差过大，需拉平两者收益。
- **神官大招槽二选一强度差**：`priest_benediction` 62.1%（相对本职业 +12.8%）与 `priest_divine_hymn` 36.0%（相对本职业 −13.2%）抉择收益失衡，需调整 hymn 前摇/数值或 benediction 被动收益。
- **极端天克与爆冷率互斥**：当前口径下已保留 7 组方向性极端格以换取爆冷率 24.1% 达标；若 Phase 2 要求同时消除极端格，须同步修订验收指标口径（详见 `docs/spec.md` Slice 7B 固化条目）。

