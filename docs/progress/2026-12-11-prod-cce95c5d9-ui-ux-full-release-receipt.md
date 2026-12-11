# 2026-12-11 生产全量上线验收回执（`cce95c5d9` · 迁移 390 → 391 · 全站 UI/UX 三阶段收官 + 统一表单草稿箱）

## 1. 发布概况

- **发布与验收时间**：2026-12-11 20:56 CST（已获所有者明确确认「确认上线」）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，`NODE_OPTIONS=--max-old-space-size=2560`，耗时 `4m08s`，`stage`/`snapshot`/`installed` 文件清单比对 `0` 差异）
- **线上版本 SHA**：`cce95c5d9b64925297bae43555370d97eab6cd68`（由前一线上基线 `70339a8af` 升版，合入 PR `#745`、`#746`、`#747`、`#748`）
- **数据库迁移基线**：由 **390** 平滑升至 **391**（新增 `20261211150000_user_form_draft_box`，新建 `UserFormDraft` 与 `UserFormDraftAttachment` 两表并完成最小权限授权，0 修改既有业务账务表）
- **发版前 CI 证据**：`main` 全量 CI Run `#48776382976` 全部门禁通过（`success`），含 PostgreSQL 16 核心门禁 3 组、API 单元测试 4 分片、Web 单元测试（321 文件 / 2,349 用例）、Shared Domain 单元测试、Playwright P0 浏览器冒烟（17/17 含 4 条几何哨兵）与 `check:ui --strict-baseline` 棘轮门禁。

## 2. 隔离演练、备份与回滚点

- **隔离临时库演练**：基于上线前既有全库备份 `/srv/jiangkong-backups/db/jiangkong-20261211-170446.dump` 在临时库 `jiangkong_rehearsal_cce95c5d` 完成 `390 → 391` 迁移演练、5 份最小权限授权脚本与 `verify-operating-ledger-runtime-role.sh` 校验，核实 `jiangkong_runtime` 对两张草稿表具备 `SELECT/INSERT/UPDATE/DELETE` 权限且 `jiangkong_backup_reader` 具备只读 `SELECT` 权限（`t|t|t`），20 秒全绿后自动销毁临时库。
- **上线前全库异机备份**：`/srv/jiangkong-backups/db/jiangkong-20261211-205548.dump`（`11,899,538` 字节，已核验 `.sha256` 与成都 COS `.offsite.json` 回执）。
- **应用运行目录回滚快照**：`/srv/jiangkong/.deploy-evidence.8jUOOT09/previous-runtime/{api,web-admin}`（上一版 `70339a8af` 完整运行目录，文件清单比对 `0` 差异）。

## 3. 线上验收结果（`2026-12-11 20:56 CST` 实测）

| 验收项 | 实测结果 |
| --- | --- |
| 8 项核心服务与定时守护 | `jiangkong-api`、`nginx`、`postgresql`、`jxc-erp`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer` **8/8 全部 `active`** |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 **`runtime health ok`** |
| 数据库迁移基线 | `_prisma_migrations` 已达 **391**（`20261211150000_user_form_draft_box`），5 份运行角色权限脚本与角色校验 `0` 报错 |
| 外网金丝雀（`https://jgzg.site`） | 首页 `/` `200`（`<title>建工智管</title>`，命中新入口 **`/assets/index-CiqUcmri.js`** `200`）；`/api/health` `200`；`/api/health/readiness` `200`（`database: ok`）；未鉴权 `/api/contracts` 与 `/api/user-form-drafts` 均返回 `401`；缺失资源 `/assets/nonexistent-check.js` `404` 且无 `Cache-Control: immutable` |
| API 日志与资源余量 | `jiangkong-api`（`MainPID=2488412`，`20:55:55 CST` 启动）重启后警告日志 **0 条**；可用内存 **`2.8Gi`**（总量 `3.6Gi`，已用 `863Mi`）；根分区 `/` 占用 **`40%`**（剩余 `35G`） |
