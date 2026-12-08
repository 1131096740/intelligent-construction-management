# 2026-12-08 生产上线回执：`96b4af8a4`（370 迁移基线 + 项目现金回流登记、待补合同暂付款与退回单据清理）

- **上线日期**：2026-12-08 21:57（+08:00）
- **线上主干提交**：`96b4af8a472be05e5757a9f32ffb4e8b455b5a8a`（`main` CI Run `48073560065`：**13/13 全绿**）
- **合入变更**：
  1. PR `#584`（迁移 `#368` `20261208190000_general_procurement_abandoned_status`）：全站退回修改单据支持发起人与管理员放弃清理及「已结束」视图；
  2. PR `#581`（迁移 `#369` `20261208200000_temporary_contract_advance`）：待补合同暂付款全流程（发起审批、放款执行、补签合同转挂、退款核销、转无合同费用及逾期控制）；
  3. PR `#586`（迁移 `#370` `20261208210000_project_cash_return_registration`）：项目现金回流登记（支持表内合同 / 表外合同 / 其他无结算特例、整笔与部分混合回流、公共现金/项目合并经营账/我方主体公司分账三套账实时联动、综合部主管登记与原登记人受护直接冲销）。
- **所有者确认**：已按单人极简运维模式提前向业务所有者交底 `367 -> 370` 三项合并发布范围、风险与回滚点并获明确确认执行。

## 1. 发版前备份与同机隔离演练

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261208-215510`
  - 数据库备份：`/srv/backups/jiangkong/db-20261208-215510.sql.gz`（884K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261208-215510.tar.gz`（78K）
- **同机隔离迁移演练**：
  - 将 `db-20261208-215510.sql.gz` 恢复至临时库 `jiangkong_rehearsal_370`，通过 `/etc/jiangkong/db-migration.env` 执行 `prisma migrate deploy`（`367 -> 370`）；
  - 演练结果：`370 | 20261208210000_project_cash_return_registration | 0`（0 条未完成/失败）；
  - 权限核验：7 张新增表（`ProjectCashReturnRegistration` 与 6 张 `TemporaryContractAdvance*` 表）对 `jiangkong_runtime`（`SELECT/INSERT/UPDATE`）及 `jiangkong_backup_reader`（`SELECT`）权限均为 `t|t|t|t`；`FileObject` 非内部触发器数保持 `9` 不变；
  - 演练结束后自动删除临时库 `jiangkong_rehearsal_370`（生产库现存 `jiangkong_rehearsal_*` 数量为 `0`）。

## 2. 生产发布与回滚点

- **独立发布目录**：`/srv/jiangkong/releases/96b4af8a472be05e5757a9f32ffb4e8b455b5a8a`（Linux 原生 `pnpm install` + `prisma generate` + `@jiangkong/shared-domain build`，并上传本地编译的 `services/api/dist` 与 `apps/web-admin/dist`）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261208-pre-96b4af8a4/{api,web-admin}`（完整保留上一版 `efc0208cc` 前后端产物及依赖软链）。
- **生产库迁移**：`prisma migrate deploy` 依次完成 `#368`、`#369`、`#370` 三条迁移，0 报错。
- **平滑切换与重启**：`2026-12-08 21:57:29` 重启 `jiangkong-api` 并 `nginx -t && systemctl reload nginx`，第 5 秒探活返回 `runtime health ok`。

## 3. 上线后只读验收证据

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **启动日志与告警**：`Nest application successfully started +379ms`；`journalctl -u jiangkong-api --since "2026-12-08 21:57:28" -p warning` 返回 `-- No entries --`（0 警告/0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`；
  - `https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` -> `HTTP/2 200`（`content-type: application/javascript`）；
  - 7 组核心受控接口（`/api/project-cash-returns`、`/api/temporary-contract-advances`、`/api/fund-accounts`、`/api/expense-claims`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `401`。
- **数据库与主机资源**：
  - `_prisma_migrations`：`370 | 20261208210000_project_cash_return_registration | 0`；
  - 新增业务表初始可读（`ProjectCashReturnRegistration = 0`、`TemporaryContractAdvance = 0`），`BX-20261208-004` 仍保持 `approved_pending_payment`、`fundedAmountCents = 0`；
  - 主机可用内存 `2.7Gi`（已用 `957Mi` / 总 `3.6Gi`），根分区磁盘占用 `55%`（剩余 `26G`）。
