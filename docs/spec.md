# docs/spec.md — Arena Wind Tunnel (Phase 1)

## 1. 仿真时钟与战场规格
- **步长**：`TICK_MS = 50`（20 Hz，`dt = 0.05s`），每场硬上限 `1200 ticks`（60s）。
- **心跳周期**：`HEARTBEAT_TICKS = 10`（500ms），统一处理自回血、回能、持续伤害（DoT）与召唤物自然掉血。
- **竞技场**：矩形平面 `800 x 500` px，内置 2 根对称石柱（例如圆心 `(260, 250)` 与 `(540, 250)`，半径 `30px`，可配置开关用于测试空场与障碍场）。
- **确定性 PRNG**：`mulberry32(seed)`，按固定顺序消费随机数，保证 100% 可复现。

## 2. 基础五维推导公式（默认测试总点数 = 100）
| 属性 | 衍生指标与公式 | 备注 |
|---|---|---|
| **CON 体质** | `maxHp = 500 + CON * 25`<br>`mass = 1 + CON * 0.02`<br>`hpRegenPerSec = CON * 0.4` | `mass` 抵抗击退距离；自回按 500ms 心跳发放 |
| **STR 力量** | `physAtk = 40 + STR * 3`<br>`shieldBreakMult = 1 + STR * 0.008`<br>`poiseBreak = 10 + STR * 0.5` | `shieldBreakMult` 仅作用于护盾折算，不放大溢出扣血 |
| **AGI 敏捷** | `atkSpeedMult = 1 + AGI * 0.012`<br>`moveSpeed = 120 + AGI * 2.5`<br>`dodgeRate = clamp(AGI * 0.004, 0, 0.35)`<br>`critRate = clamp(0.05 + AGI * 0.006, 0, 0.75)` | 暴击基础倍率 `1.60`；闪避硬顶 35% 防无敌 |
| **INT 智力** | `magicAtk = 40 + INT * 3`<br>`haste = INT * 1.2`<br>`aoeScale = 1 + min(INT * 0.003, 0.25)`<br>`projSpeedScale = 1 + min(INT * 0.004, 0.35)` | 急速直接进双曲线 CD 公式 |
| **SPI 精神** | `energyRegenPerSec = 8 + SPI * 0.4`<br>`healShieldMult = 1 + SPI * 0.015`<br>`statusResist = SPI / (SPI + 100)`<br>`buffDurationMult = 1 + min(SPI * 0.005, 0.40)` | 双曲线异常抗性，永远无法达 100% 免疫 |

## 3. 核心防崩与结算公式
- **防御双曲线**：`mitigation = 100 / (100 + def)`（物理看 `pDef`，魔法看 `mDef`，真伤为 `1.0`）。
- **技能急速**：`actualCdMs = roundTo50(baseCdMs / (1 + haste / 100))`；GCD 默认 `400ms`（8 ticks，不受急速过度压垮，下限 `250ms`）。
- **7 步伤害结算管线**：
  1. **命中/闪避**：可闪避技能掷 `u1`，`u1 < dodgeRate` 则闪避终止。
  2. **无敌/格挡**：目标无敌则终止；若处于格挡态或触发格挡，乘 `blockMult = 0.50`。
  3. **基础伤害 + 浮动 + 单骰表（暴击/擦伤）**：
     - `raw = baseDmg + scalingStat * ratio`
     - `variance = 0.92 + u3 * 0.16`（±8%）
     - 单骰 `u4`：`u4 < critRate` 为暴击（`1.60`）；`critRate <= u4 < critRate + 0.10` 为擦伤（`0.65`）；其余为普通（`1.00`）。
     - `preMitDmg = raw * variance * hitTypeMult * blockMult * suddenDeathDmgMult`
  4. **防御减伤**：`postMitDmg = preMitDmg * (100 / (100 + def))`
  5. **护盾吸收（破盾不放大溢出）**：
     - `effectiveShieldAbsorb = target.shield / attacker.shieldBreakMult`
     - 若 `postMitDmg <= effectiveShieldAbsorb`：扣盾 `Math.round(postMitDmg * attacker.shieldBreakMult)`，`hpLoss = 0`。
     - 否则：护盾清零，`hpLoss = Math.round(postMitDmg - effectiveShieldAbsorb)`。
  6. **真实扣血与不可逆创伤**：
     - `actualHpLoss = Math.min(target.hp, hpLoss)`，`target.hp -= actualHpLoss`
     - `traumaAdd = Math.round(actualHpLoss * 0.18)`，`target.trauma += traumaAdd`
     - `effectiveMaxHp = Math.max(1, target.maxHp - target.trauma)`（任何治疗不可超过此上限）。
  7. **事件钩子（标记 `isSecondary` 防死循环）**：
     - 吸血：`Math.round(actualHpLoss * lifestealRate * suddenDeathHealMult)`（受创伤上限约束）
     - 反伤（`isSecondary: true` 的二次伤害）：伤害量 `Math.round(postMitDmg * thornsRate)`，按真实伤害处理不吃防御；先由受击方（攻击者）护盾 1:1 吸收（不消耗破盾倍率），剩余溢出再扣减生命值并按 18% 转化为不可逆创伤；不再触发反伤/吸血/涨怒等任何钩子。
     - 受击涨怒：`Math.min(25, (actualHpLoss / target.maxHp) * 60)`
     - 击杀钩子：若为召唤物，溢出伤害溅射给最近敌方（优先召唤主，范围 150px）并返还击杀技能剩余 CD 的 30%；若为英雄本体，立刻清除名下全部召唤物。

- **空间、动作状态机与防崩铁律**：
  - **动作状态**：`IDLE / MOVE / WINDUP(可被硬控打断) / ACTIVE(判定帧) / RECOVERY(后摇) / STUNNED / DEAD`。
  - **撞墙机制**：击退位移 `actualKb = baseKb / target.mass`（`mass` 下限 `0.1`），分段步进（每步 ≤ 10px）防石柱隧穿；若触碰竞技场边界或石柱，立即停止并钳位至合法边缘（同一步同时触碰边界与石柱时优先记为石柱），附加 `8% * target.maxHp` 固定物理伤害（`isSecondary: true`：不可闪避、不可暴击、无 ±8% 浮动、不计格挡，走 `pDef` 双曲线减伤，死斗增伤按传入 `elapsedSec` 计算（默认 0，25s 后同样作用于撞墙伤害），护盾 1:1 吸收不吃破盾倍率，溢出扣血转 18% 创伤）+ `600ms` 基础眩晕（走 `statusResist` 与连控递减）。目标处于 `invulnerable` 时撞墙同时免疫伤害与眩晕，且直接跳过连控结算（不计入连控 DR 链）；非无敌目标即使撞墙伤害被护盾全额吸收仍正常触发撞墙眩晕。常规移动/软挤开只做边界与石柱钳位，不触发撞墙伤害与眩晕。
  - **软挤开与伪 Z 轴**：圆碰撞重叠按反质量比推开（`pushA = overlap * mB/(mA+mB)`），坐标完全重合时按 `id` 字典序给确定性默认方向（防 `NaN`），推开后各自钳位至合法区域（靠墙可残留微量重叠）；高空（`z >= 30px`）与地面单位不同层不互相挤开，同层仍互相挤开。伪 Z 轴按 `dt = 0.05s`、重力 `900 px/s²` 运动学积分，下降穿越 `z <= 0` 时精确归零落地（`justLanded`）。
  - **连控保护（DR）**：硬控基础时长先受异常抗性折减（`baseDuration * (1 - statusResist)`），再进入 8 秒滑动窗口内的连续硬控时长衰减 `100% -> 50% -> 25%`（对齐 50ms）；第 4 次硬控触发 `4000ms` 霸体免疫并清空当前连控链，霸体结束后重新从 `100%` 计算。
  - **死斗疲劳（25s 起）**：`overtime = max(0, elapsedSec - 25)`；`suddenDeathDmgMult = 1 + overtime * 0.06`；`suddenDeathHealMult = max(0.15, 1 - overtime * 0.05)`。
  - **召唤铁律**：单人上限 `3`（特定被动可至 `4`）；每 500ms 心跳自然掉 `2.5% maxHp`（即 5%/s）；极低质量 `mass = 0.2`（英雄可直接挤开）；索敌权重降低（默认 `0.35x`，仅当无英雄在射程内或被嘲讽时优先打召唤物）。

### 动作状态机、状态效果与心跳约定（Slice 3 固化）
- **ACTIVE 判定帧**：前摇归零的 Tick 状态置为 `ACTIVE` 并返回触发判定信号；下一 Tick 转入 `RECOVERY` 并从该 Tick 起扣减后摇（200ms 前摇 + 250ms 后摇 → Tick 4 `ACTIVE`、Tick 9 回 `IDLE`）；前摇为 0 时 `startCast` 直接进入 `ACTIVE` 并立即结算。
- **资源结算点与打断**：前摇期间不预扣资源；踏入 `ACTIVE` 时一次性扣除完整能量、进入完整冷却、触发 GCD、消耗一层充能。前摇被硬控打断时不踏入 `ACTIVE`、不消耗充能，仅扣 50% 能量（不取整）并令技能进入 50% 实际冷却（对齐 50ms）；`RECOVERY`/`ACTIVE` 吃硬控直接转 `STUNNED`，不回滚已触发效果。
- **每 Tick 调用顺序与终态**：`tickStatuses → stepActionState → stepHeartbeat`；`STUNNED` 在生效眩晕全部消失后由 `stepActionState` 恢复 `IDLE`；`DEAD` 为终态，不再递减 CD、不再心跳。
- **心跳结算**：仅 `tick > 0 && tick % 10 === 0` 执行，顺序固定为自然回血 → 自然回能 → DoT → HoT。DoT 走 7 步伤害管线（固定 PRNG 0.5 无随机、`isSecondary: true` 不触发任何钩子、默认真伤、吃死斗增伤、可致死并转化 18% 创伤）；DoT 致死后立刻切 `DEAD` 并跳过本 Tick 剩余 DoT/HoT，后续心跳不复活。自然回血与 HoT 吃死斗回血衰减与创伤上限；自然回能不受死斗衰减、钳位至 `maxEnergy`。
- **HoT 与治疗倍率**：HoT 施加时按施法者 `healShieldMult` 预乘并快照为每心跳治疗量，心跳内不再乘；自然回血恒按倍率 1 处理。
- **状态刷新与净化**：同 id 状态默认 `replace`（覆盖前先回收旧盾值）；眩晕与霸体用 `extend` 取较长剩余；默认 id 取 `kind`。护盾到期按该状态授予的 `shieldAmount` 从 `shield` 扣减（下限 0）；`invulnerable`/`block` 标记在对应状态全部消失后回落。`cleanseDebuffs` 移除所有可净化 Debuff 与全部 `stun`，`DEAD` 不恢复 `IDLE`。Phase 1 护盾默认共用 `id: 'shield'` 槽位，不叠多条独立 ID 护盾。
- **霸体与连控 DR**：第 4 次连控同时清空 DR 链、写 `immunityUntilMs = nowMs + 4000` 并挂载 4000ms `unstoppable` 状态；`DEAD`/`invulnerable`/`unstoppable` 期间硬控直接免疫且不调用 `resolveHardCc`、不写 DR 链；霸体到期后重新从 100% 计算。
- **属性修正时长**：`statMod` 默认按非增益处理（时长不缩放、可净化），仅输入显式 `buff: true` 时享受 `buffDurationMult` 缩放且不可净化。

### 战场实体、无头主循环与事件流约定（Slice 4 固化）
- **开局能量**：`defaultInitialEnergy = 30`，`energy = setup.energy ?? 30`（需满能量开局的对局/测试显式传入 `energy`）；冷却与状态默认空。
- **无头主循环**：固定步长 `50ms`（20Hz）、硬上限 `1200 ticks`。单 Tick 确定性顺序：`决策钩子 → tickStatuses → stepActionState(含 ACTIVE 生效) → 移动/伪Z轴/软挤开/钳位 → stepProjectiles/stepGroundZones/stepPickups → 500ms 心跳(英雄+召唤物衰减) → 死亡清算(含本体亡清召唤)与胜负判定`。决策钩子最先执行，本 Tick 刚 `startCast` 成功的单位跳过本 Tick `stepActionState`（200ms 前摇在 Tick 1~4 递减、Tick 4 踏入 ACTIVE；`windupMs = 0` 时决策阶段立刻发 `CAST_ACTIVATE`）。
- **耗时与结束事件**：`elapsedTicks = 决胜/超时 Tick 序号 + 1`，`elapsedMs = elapsedTicks * 50`；`BATTLE_END` 记录当前 `tick` 与 `timeMs`（场景 2 为 tick 41 / 2050ms，超时为 tick 1199 / 59950ms、elapsed 1200 / 60000ms）。
- **日志开关与确定性回放**：`recordEvents` 默认 `false`，此时 `events` 为 `[]`，但胜负、耗时、`finalUnits` 与 `stats` 与开启录制时完全一致；相同 `seed` + 阵容 + 决策连续运行可 100% 复现（含完整 `events[]`）。
- **胜负与 60s 超时裁决**：仅统计存活英雄（召唤物不计入）；至少一方英雄全灭立即以 `ELIMINATION` 结束（仅一方存活即该方胜；0 队存活时按裁决选胜者）。1200 ticks 未分胜负判 `TIMEOUT`，裁决顺序：剩余英雄总血量百分比 → 阵营总有效伤害（含召唤物，取累计 `damageDealt`）→ 阵营 ID 字典序较小者胜；循环硬上限保证永不死循环。
- **弹道**：直线匀速飞行，速度乘施法者 `projSpeedScale`；未指定方向时自动瞄准最近敌方（距离升序、平手按 unitId 字典序），无敌人时沿施法者 `moveDir` 归一化方向，否则 `{1,0}`；支持 `pierceCount` 逐次扣减并继续飞行；命中敌方结算伤害/控制；触碰边界或启用中的石柱（`pillarsEnabled`）即销毁不穿墙；超过射程销毁；生成当 Tick 不步进。
- **地面区域与拾取物**：区域半径乘施法者 `aoeScale`，按 `tickIntervalMs` 周期对阵营相符单位生效；到期 Tick 若恰好赶上周期先结算最后一次再销毁（500ms duration / 250ms interval → Tick 5、10）；范围与拾取判定均用圆心距 `≤ radius`。拾取物仅存活英雄可拾取（召唤物踩过不触发），触发回血（受死斗与创伤上限约束）/回能（钳位至 `maxEnergy`）/增益后销毁；默认触发半径 `24px`、寿命 `10000ms`，超时自动消失；生成当 Tick 不结算也不计时。
- **召唤物防崩铁律**：人口上限默认 `3`（可按单位配置至 `4`），超限时按 FIFO 驱逐最早召唤的存活召唤物，只发 `SUMMON_DESPAWN(CAP_EVICTED)`（不发射 `SUMMON_OVERFLOW`）；`mass = 0.2`、半径 `12px`，直接复用 `resolveSoftSeparation`；生成当 Tick 不参与衰减；每 500ms 心跳直接扣 `2.5% maxHp`（不触发创伤/受击涨怒，归零销毁并发 `SUMMON_DECAY` + `UNIT_DEATH` + `SUMMON_DESPAWN(DECAY)`）；多只按 `spawnOffset` 且沿 X 每只递增 `30px` 排布（默认偏移 `{40, 0}`）。
- **召唤物击杀溢出与返 CD**：`SUMMON_OVERFLOW` 仅表示召唤物被击杀时的溢出伤害溅射。仅主伤害击杀且 `overflow = postMitDmg - hpBeforeHit > 0` 时发射 `SUMMON_OVERFLOW`（含 `summonId / ownerId / killerId / skillId / overflow / splashTargetId`），并将 `overflow` 作为 `isSecondary: true` 真实伤害（固定 0.5 PRNG 无随机、不暴击、`triggerSummonKill: false` 不递归）溅射给 `150px` 内最近敌方（优先召唤主）；同时立即返还击杀者该技能剩余冷却的 `30%`（`roundTo50` 对齐 50ms，新 CD = `roundTo50(remaining - refund)`）。
- **本体阵亡清场与离场事件语义**：召唤主 `hp <= 0` 时同 Tick 销毁名下全部存活召唤物并发 `SUMMON_DESPAWN(OWNER_DEAD)`（不再发 `UNIT_DEATH`）；被击杀/衰减死亡发 `UNIT_DEATH` + `SUMMON_DESPAWN(KILLED/DECAY)`；FIFO 驱逐只发 `SUMMON_DESPAWN(CAP_EVICTED)`。`settleUnitDeaths` 统一清算所有 `hp <= 0` 的存活单位；`BattleUnitSetup` 支持可选 `shield` / `trauma` 初始值。
- **撞墙事件**：`applyKnockback` 不直接改写 `drState`；技能击退撞墙由 `performKnockback` 追加 `applyHardControl` 复算 `cc`，同时发 `WALL_SLAM`（含 `stunAppliedMs`）与 `STATUS_APPLY`；`WALL_SLAM` 伤害只记统计并在事件中携带，不额外补发 `DAMAGE`。
- **心跳与治疗事件**：`HEAL` 仅在 `actualHeal > 0` 时发射（满血心跳不产生 `HEAL(0)`）；心跳自然回血 `sourceId = null`，HoT 的 `sourceId` 取状态来源、缺省为受疗者自身；DoT 致命在事件/统计中记为 `sourceKind: 'dot'`、`isSecondary: true`、`attackerUnitId: null`。

### 职业原型、技能池与构筑生成约定（Slice 5 固化）
- **职业面板与技能池**：5 大职业五维总和恒为 100（精确面板见 `src/config/archetypes.ts`）；每职业 9 技能（`1 BASIC + 2 MOBILITY + 4 CORE + 2 ULTIMATE`）共 45 技能，ID/名称全局唯一、`windupMs/recoveryMs/cooldownMs` 对齐 50ms，每技能至少 1 个意图标签且 10 个标签全覆盖；每职业恰 1 个开局常驻质变被动（ULTIMATE 槽位，全零时间/耗能、`ignoresGcd`）。
- **开局常驻被动入口**：`applyInitialPassives` 挂载在 `ensureUnitStat` 首次调用（`runBattle` 初始化每个单位必调），`passiveApplied` 防重入，不修改 `engine.ts`；被动大招可被构筑抽到，主动释放为空操作（仅发 `CAST_ACTIVATE`）；**Slice 6 Utility AI 必须过滤 `effect.kind === 'passive'`，永不主动施放被动**。
- **净化技能**：复用 Slice 3 `cleanseDebuffs`，对每个被移除状态发 `STATUS_EXPIRE { targetId, statusId, kind }`，不新增事件类型。
- **位移技能**：`DASH_TO_TARGET` / `LEAP_TO_TARGET` / `BACKSTEP`；`BACKSTEP` 远离最近敌方（无敌人时反向 `moveDir`，否则 `{-1,0}`），突进/跳劈选最近敌方并停在 `stopDistance` 外（`travel = min(max(0, dist - stopDistance), distance)`）；终点统一 `clampToArena` 防穿墙/穿柱；位移在 ACTIVE 帧一次性到达且不新增事件；跳劈同帧设 `z = max(z, leapZ)`、`vz = max(vz, leapVz)` 并立即结算落点范围内命中。
- **斩杀加成**：目标 `hp / maxHp` 严格 `< thresholdPct` 才触发，`baseDmg` 与 `scalingStat` 同乘 `multiplier`（不改变浮动/暴击/防御管线），等于阈值不触发。
- **目标选择**：`lowest-ally` 含施法者自身（当前血量百分比最低，平手按 unitId 字典序）；自动索敌与范围筛选按距离升序、平手按 unitId 字典序。
- **护盾与 HoT 倍率**：`shield` 技能最终护盾值 `Math.round(baseAmount * caster.derived.healShieldMult * suddenDeathHealMult)`（同时吃施法者 SPI 倍率与 25s 后死斗衰减；神官「圣光厚盾」基础值 `180`，34 SPI 下约 `272` 盾，30s 死斗 ×0.75 后为 `204`）；技能施加 `hot` 状态时在施加瞬间以 `Math.round(baseHealPerTick * caster.derived.healShieldMult)` 预乘快照，后续 500ms 心跳统一吃死斗衰减与创伤上限、不再重复乘倍率；`statMod` 暂未落地到属性结算，45 技能不使用 `statMod`。
- **构筑生成器**：`generateHeroBuild(archetype, prng, options?)` 从本职业池无放回抽 `1 BASIC + 1 MOBILITY + 3 CORE + 1 ULTIMATE`（按槽位骨架依次消费 5 次 PRNG，结果按池内原序输出）；默认 `unitId = ${archetype.toLowerCase()}-hero`、`teamId = 'team-a'`、坐标 `(200, 250)`、`energy = BALANCE.action.defaultInitialEnergy (30)`（满能量开局需显式传 `energy: 100`）；五维零和波动默认关闭，`variance: true` 时额外消费 9 次 PRNG（3 轮 from/to/delta，每轮转移 1~2 点），总和恒 100、单项 ≥5、单次偏离 ≤6；未知职业抛错。

## 4. 首批 5 大标准测试职业与 6 技能骨架
每名英雄拥有固定骨架：**1 普攻 + 1 位移/战术 + 3 核心主动 + 1 质变被动/大招**。每个技能均绑定 AI 意图标签（`intent: BURST | SUSTAIN | CC | GAP_CLOSE | KITE | SHIELD | HEAL | CLEANSE | SUMMON | EXECUTE`），供 Utility AI 统一评分。

| 职业原型 | 核心五维偏向 | 战斗定位与测试重点 |
|---|---|---|
| **重装/斗士** | 高 CON / STR | 撞墙控制、破盾削韧、残血反杀测试 |
| **刺客/游侠** | 高 AGI / STR | 闪避暴击、拉扯风筝、打断奶妈前摇测试 |
| **元素法师** | 高 INT / SPI | 急速循环、弹道/地面区域 AoE、清召唤溢出测试 |
| **神官/辅助** | 高 SPI / CON | 短时厚盾、净化、可打断大奶、验证创伤与 25s 死斗防拖平 |
| **死灵/召唤师** | 高 INT / SPI | 召唤人口/掉血/挤开/本体阵亡全消与溅射平衡验证 |

## 5. Utility AI（3 轴性格 + 怪癖）
- **轴 1 风险偏好**：`BERSERKER`（低血越敢贴脸换血）/ `CAUTIOUS`（低血拉扯保命）/ `STEADY`（均衡）。
- **轴 2 团队视角**：`PROTECTOR`（优先护/奶队友或打贴脸刺客）/ `FINISHER`（独狼收割残血）/ `GIANT_SLAYER`（锁敌方最高威胁/最高血量核心）。*(Phase 1 1v1 时主要影响对召唤物 vs 本体、残血斩杀权重；天然兼容未来多打多)*
- **轴 3 出手习惯**：`BURST_DUMP`（CD 一好倾泻连招）/ `REACTIVE`（留打断/盾反制敌方前摇）。
- **怪癖（Quirk）**：轻量级修正器（例如「撞墙狂魔」提高击退向墙角走位权重、「嗜血」残血提升激进系数），每名测试角色随机附带 0～1 个。

### Utility AI 硬过滤与行为约定（Slice 6 固化）
- **硬过滤**：永不评分/施放 `effect.kind === 'passive'`；满血（`missingHpRatio === 0`）除 HEAL 评分 ×0.05 外还在候选硬过滤阶段直接拒绝；无任何可净化负面状态时 CLEANSE 不进入候选（评分 0）；召唤主存活召唤物已达 `summonCap` 时跳过 SUMMON 施法（避免 FIFO 顶替浪费）；同分按 `skillId` 字典序较小者胜。
- **意图来源**：引擎 `SkillDef` 不含 `intents` 字段，AI 以类型安全可选读取方式取 `intents`，缺失时按 `effect` 形态推断兜底。
- **射程与走位距离口径**：技能可施放性（射程门槛）按场上最近的任意敌方单位判定（不区分是否为当前选中目标）；走位/风筝/撤退统一按已选中的索敌目标距离判定；近战停步阈值 `min(ideal + 15, max(27.5, attackReach - 5))`（理想近战距离 55、接敌缓冲 15、停步余量 5）。
- **隔柱绕行与近战命中**：石柱碰撞按 `pillar.radius + unit.radius + 14` 扩张做确定性切向绕行；等代价切向平手按「更小 y 优先、再更小 x」打破。引擎近战判定按圆心距、不检查石柱遮挡（贴柱时仍可命中），绕柱逻辑只服务移动寻路。
- **召唤物索敌**：`isSummon` 单位优先追击最近的敌方非召唤英雄本体；场上无敌方英雄时改为攻击最近的任意敌方单位（含敌方召唤物）。

## 6. 风洞 4 份体检报表（验收标准）
运行 `1,000` 场随机/轮转对局后，输出 JSON 与精简 Markdown 体检报告：
1. **5x5 职业胜率矩阵**：各职业对阵其余 4 职业胜率（健康区间：单职业总胜率 `44% ~ 56%`，无极端 >70% 绝对天克）。
2. **对局时长分布**：均值、P50、P90、触发死斗比例、硬超时比例（目标核心区间：**18s ~ 35s**，硬超时率 < 1%）。
3. **盲盒爆冷率**：定义战力/预设胜率低估方（或同模板随机不同 6 技能/性格组）的翻盘率（目标：**15% ~ 25%**，既有操作构筑深度又不纯靠骰子）。
4. **超模/废品技能与性格雷达**：统计各技能与性格轴组合的「登场胜率、场均有效伤害/护盾/治疗、命中打断率」，自动标红偏离均值 ±12% 的异常项。

### 机制修复与平衡口径（Slice 7B 固化）
- **召唤物内置普攻**：`buildSummonUnit` 为召唤物注入唯一技能 `summon_basic_strike`（`slot: 'BASIC'`、意图 `SUSTAIN`、`windupMs 0` / `recoveryMs 100`、0 耗能、`cooldownMs 1000`、近战 `range 55`、伤害 `baseDmg 18 + 0.26 × 召唤主 magicAtk`，物理伤害、可闪避）；召唤物 `derived.magicAtk` 取召唤主当前值，骷髅追到敌人后可真实造成伤害。
- **`BASIC` 技能冷却接入攻速**：`startCast` 对技能表中标注 `slot === 'BASIC'` 的技能按 `roundTo50(baseCd / atkSpeedMult)` 计算实际冷却（`atkSpeedMult` 下限 `BALANCE.cooldown.minHasteFactor = 0.1`），实际冷却下限 `max(300ms, 当前 GCD)`；未携带 `skills` 或未标注 `slot` 的裸技能保持原冷却口径不变（Golden Tests A/B/C 与状态机单测不受影响）。`BASIC` 攻速缩减与急速（`haste`）缩减叠加。
- **报表口径补充**：技能雷达新增「相对本职业偏差」列 = 该技能登场胜率 − 所属职业总胜率（见报表 1.1），用于区分「职业强弱」与「单技能强弱」。
- **指标修订备忘（Phase 2 及后续扩充参考）**：在当前风洞口径下（10 组无序对阵的弱势方胜率均值即盲盒爆冷率），「爆冷率落入 `[15%, 25%]`」与「5x5 矩阵全零极端格（每格 ≥30%）」存在**数学互斥**——若 10 组对阵弱势方胜率均 ≥30%，则爆冷率必然 ≥30% 而超出 25% 上限；因此达成爆冷率上限时必然残留约 4～5 组弱方 <30% 的方向性天克。后续如需同时消除极端格，须同步修订验收指标口径（例如：放宽爆冷率上限、引入多打多/装备与构筑多样本稀释先验胜率，或将「极端格」仅作为软性观察项而非硬门禁）。

## 7. Slice 切片开发路线（Phase 1）
- **Slice 1：骨架、PRNG、五维推导与伤害/治疗结算管线**（跑通 Golden Case A & B）
- **Slice 2：2D 空间物理、圆碰撞/软挤开、石柱与撞墙机制、伪 Z 轴**（跑通 Golden Case C 空间部分）
- **Slice 3：动作状态机（前摇/判定/后摇/打断）、韧性与连控递减、500ms 心跳与死斗疲劳**
- **Slice 4：战场实体（弹道、地面区域、召唤物防崩铁律、拾取物）与事件流回放器**（跑通 Golden Case C 全部）
- **Slice 5：5 大标准职业 × 结构化随机 6 技能池（每职业 8～10 技能供抽取，约 45 技能）**
- **Slice 6：Utility AI（3 轴性格 + 怪癖 + 技能意图评分）与 1v1 完整可运行对局**
- **Slice 7：千场数值风洞调度器 + 4 份体检报表 CLI + 首次调参验证与收尾打标**（7A 风洞与基线 / 7B 机制修复与首轮调参 → `v1.0.0-wind-tunnel`，Phase 1 封版）