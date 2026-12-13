# 建工智管 Context Map

本文件是代码与领域文档的导航入口，不重复业务规格。开始任务时先读 `PROGRESS.md` 和 `AGENTS.md`，再按任务范围读取下表对应区域。

| 范围 | 代码入口 | 主要职责 | 继续读取 |
| --- | --- | --- | --- |
| 全局业务与发布 | `AGENTS.md`、`PROGRESS.md`、`docs/README.md` | 阶段范围、业务红线、当前进度、发布边界 | `docs/specs/`、`docs/adr/`、最新生产回执 |
| API | `services/api/src/`、`services/api/prisma/` | NestJS 业务服务、权限、事务、审计、迁移与运维验证 | `services/api/CONTEXT.md`、`docs/adr/` |
| Web Admin | `apps/web-admin/src/`、`apps/web-admin/e2e/` | 响应式业务工作台、TDesign UI、读模型、浏览器门禁 | `apps/web-admin/CONTEXT.md`、`docs/specs/platform-architecture-and-unified-entry.md` |
| Shared Domain | `packages/shared-domain/src/` | 角色、权限、状态、金额和跨端契约 | `packages/shared-domain/CONTEXT.md` |
| 产品治理证据 | `docs/product/` | 路由、页面动作、API wrapper 与能力矩阵 | 对应 manifest 和 `scripts/inspect-*.mjs` |
| 运维与发布 | `docs/runbooks/`、`scripts/ops/`、`.github/workflows/` | 巡检、部署、备份、恢复、停写与应急回滚 | `docs/runbooks/solo-maintenance.md` 及对应 runbook |

领域文档采用按需创建策略：没有真实术语或决策需要记录时，不创建空的 `CONTEXT.md`。新增或修改领域词汇、ADR 和上下文文件前，先遵守 `docs/agents/domain.md`。

日常开发遵循 `AGENTS.md` 中的单人极简安全维护模式与 `docs/agents/development-loop.md` 中的变更分档（T1/T2/T3）规程。
