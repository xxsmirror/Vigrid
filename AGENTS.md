# AGENTS.md — arena-wind-tunnel

本项目为 2D 俯视角自动战斗游戏的 **Phase 1 无头战斗内核与千场数值风洞**（纯 TypeScript + ESM + Vitest）。

## 强制阅读顺序（每次新会话 / 新切片前）
1. `HANDOFF.md`（当前进度、已完成切片、下一切片目标）
2. `docs/spec.md`（首期数值公式、数据契约与 Slice 路线）
3. `docs/rules/00-project-context.md`（项目定位与两阶段边界）
4. `docs/rules/10-architecture.md`（目录隔离与无头内核约束）
5. `docs/rules/20-coding-standards.md`（编码规范与确定性红线）
6. `docs/rules/30-testing.md`（Golden Tests 与验收门禁）
7. `docs/rules/40-security.md`（边界防护与防死循环安全）

## 切片执行铁律
- **单切片推进**：每次只实现 `docs/spec.md` 中的一个 Slice，严禁跨切片提前写代码或重构无关目录。
- **先测后提交**：每个 Slice 必须通过 `npm test` 且经人工抽查输出后，才允许更新 `HANDOFF.md` 并执行 `git commit`。
- **零猜测公式**：所有数值与状态结算严格以 `docs/spec.md` 与 Golden Tests 为准，禁止擅自发明隐藏系数。