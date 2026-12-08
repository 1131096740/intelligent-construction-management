# 2026-12-08 生产上线 `73758e01a`（365 迁移基线 + 并联报销岗位影响修复 + 独立管理员拆号完成）

- **线上版本**：`73758e01a2835034b7cf58c27c5f38903df1cf4c`（`main`，合入 PR `#552`；与 `221580e6f` 代码树一致，0 新增数据库迁移，维持 **365 条**迁移基线）。
- **本次上线增量（相对上一版 `64e6b243e`）**：
  - 仅增量更新后端 `services/api/src/organization/permission-impact.service.ts`：抽离 `collectCandidateNodeIndexes()` 供「新增岗位」与「撤销岗位」影响预览共用，对已启用并联审批的 `expense_claim` 与 `general_procurement` 实例跳过已完结并联职责节点、仅扫描未完结待办节点；若所有并联节点均已完结仍停留在 `in_progress` 状态则维持 fail-closed 报错 `invalid_approval_instance_data`。
  - 前端 `apps/web-admin`、`packages/shared-domain`、`pnpm-lock.yaml` 与 Prisma Schema 相对 `64e6b243e` 均无变动。
- **验证证据**：
  - PR `#552` 本地定向单测 `services/api/src/organization/` 11/11 套件 289/289 通过、本地独立 PG16 `verify:issue420-approval-center:local` 3/3 通过、PR CI（运行号 `48009513417`）全绿通过；
  - `main` 全量 CI（运行号 `48012788988`，同代码树 `221580e6f`）13/13 全部通过（含 4 分片后端全量单测、Web 单测、3 组 PostgreSQL 16 核心门禁、质量与构建冒烟）。
- **备份与回滚点**：
  - 发布前全库与文件快照：`20261208-154832`（`db-20261208-154832.sql.gz` 848K + `files-20261208-154832.tar.gz` 78K）。
  - 旧后端运行目录快照：`/srv/jiangkong/apps/.rollback-20261208-pre-73758e01a/api/`（完整保留 `64e6b243e`，0 迁移变动，可秒级回退）。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务（`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-draft-retention.timer`）均为 `active`；重启就绪后 `journalctl -p warning` 为 `0` 条。
  - `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`https://jgzg.site/` 返回 `HTTP 200`；`pdf.worker-CLesOks4.mjs` 返回 `HTTP 200` + `content-type: application/javascript`。
  - 5 组核心受控接口（`/api/me/work-items`、`/api/projects`、`/api/contracts`、`/api/payments`、`/api/organization/directory`）未鉴权均返回 `HTTP 401`。
  - 发布后磁盘占用 `52%`（剩余 `28G`），数据库迁移表确认 `365` 条全部成功（0 失败 / 0 回滚）。
- **线上官方管理端闭环完成（独立技术管理员拆号）**：
  - 上线后通过 `https://jgzg.site/员工管理` 官方岗位影响预览与密码二次确认流程（全链路经审计留痕，未直接改动数据库）：
    1. 为新账号 `177****5574` 授予「技术管理员（`super_admin`）」并撤销建号过渡岗位「综合部综合员」；
    2. 使用 `177****5574` 首次登录实名设为 `系统管理员` 并完成改密验证可用；
    3. 由 `系统管理员` 撤销 `杨济旭`（`133****6681`）名下的「技术管理员」，保留纯「董事长（`chairman`）」。
  - 生产只读核验最终结果：`系统管理员`（`3286d8fe-8cef-45d3-8237-7a89cbf6be50`，启用、已改密）持有 `{super_admin}`；`杨济旭`（`trial-user-chairman`，启用、已改密）持有 `{chairman}`；全公司已无「技术管理员兼任业务审批岗」的双岗账号。
- **未覆盖边界**：本次为同机无迁移后端应用层发布与只读冒烟；整机故障与跨机接管仍属已知残余风险。
