# HANDOFF.md — arena-wind-tunnel

## 当前阶段
Phase 1 · **Slice 1 已完成并封版**（下一切片：Slice 2）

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

## 下一切片（Slice 2）
- 目标：2D 空间物理、圆碰撞/软挤开、石柱与撞墙机制、伪 Z 轴（跑通 Golden Case C 空间部分）。
- 约束：继续遵守单切片推进，严禁提前实现 Slice 3+（动作状态机、心跳、实体、技能池、AI 等）。
