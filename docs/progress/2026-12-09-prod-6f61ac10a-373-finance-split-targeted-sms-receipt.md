# 2026-12-09 生产上线回执：`6f61ac10a`（373 迁移基线 + 会计/出纳职责拆分、精准短信催办与资金账户直达复核）

- **上线日期**：2026-12-09 12:45（+08:00）
- **线上主干提交**：`6f61ac10ac825b50a0f2e1e84a8e23190705267d`（`main` CI Run `48229979428`：13/13 项全部 **completed / success**，含 3 组 PostgreSQL 16 核心门禁与浏览器 P0 烟雾测试）
- **合入变更**（相对上一线上版本 `082c3b9f8`，数据库迁移基线从 `371` 推进至 `373`）：
  1. PR `#616`（迁移 `#372`：`20261209120000_public_cash_company_daily_operational_payment`）：允许公共现金实付扣减日常资金池并防止原值泄漏。
  2. PR `#617`（迁移 `#373`：`20261209150000_finance_accountant_role_and_cashier_label`）：正式拆分财务「钱账分离」岗位——新增 `finance_accountant`（「会计」）、将 `finance_staff` 显示名规范为「出纳」、放宽 `ProjectFinancingQuota_request_snapshot_check` 约束；收口全站待办与 09:30 逾期催办短信至精确责任人（出纳/会计/财务主管/综合部主管按职责与资金渠道严格隔离，财务主管专管审批与合同履约确认第 2 节点、不再收日常经办短信；入职初审仅催办综合部主管）；手动「短信催办」弹窗在多位待办人时默认不全选并标注职责；「资金账户」页顶部与账户卡片直接展示「待财务主管复核」标签及一键「处理复核」按钮。详见本地 T1 验收回执 [2026-12-09-finance-split-targeted-sms-t1-receipt.md](2026-12-09-finance-split-targeted-sms-t1-receipt.md)。
- **所有者确认**：已向业务所有者完整交底改动范围、风险与回滚点并获明确确认「确认合并并上线」。

## 1. 发版前备份、同机隔离演练与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-124019`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-124019.sql.gz`（947K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-124019.tar.gz`（78K）
- **同机隔离库迁移与切岗演练（`371 -> 373`）**：
  - 将 `db-20261209-124019.sql.gz` 还原至临时库 `jiangkong_rehearsal_373`（演练前 `371` 条迁移）；
  - 执行 `prisma migrate deploy` 一次性成功应用 `#372` 与 `#373`（演练后 `373` 条迁移、`0` 未完成/失败，`Position` 为 `finance_accountant=会计` / `finance_director=财务部主管` / `finance_staff=出纳`）；
  - 在隔离库内预演将曾颖从 `finance_staff` 切换为 `finance_accountant`（全局 1 条 + 项目成员 6 条），实跑 `OrganizationService.evaluatePermissionIntegrity` 返回 `blockingIssues: 0`、`warningIssues: 0`；演练完成后彻底删除 `jiangkong_rehearsal_373`（残留演练库 `0`）。
- **独立发布产物目录**：`/srv/jiangkong/releases/6f61ac10ac825b50a0f2e1e84a8e23190705267d`。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-6f61ac10a/{api,web-admin}`（完整保留切换前的运行产物与依赖软链）。
- **平滑切换**：`2026-12-09 12:45:31 CST` 停止后端、完成生产库 `371 -> 373` 迁移、原子切换前后端目录并启动服务，`nginx -t && systemctl reload nginx` 一次通过。

## 2. 上线验收与线上岗位切换

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `NestApplication` 于 `12:45:37` 正常启动，`journalctl -u jiangkong-api --since "2026-12-09 12:45:31" -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-i9OW5IzP.js`；
  - 8 组核心受控接口（含 `/api/fund-accounts`、`/api/organization/permission-integrity` 等）未鉴权均返回 `401`。
- **线上岗位切换与实时权限完整性体检**：
  - 原子事务完成 **曾颖**（`fa7de253-4fb1-4bd6-937a-0450769685a3`）从 `finance_staff` 切换至 `finance_accountant`（全局 1 条 + 全部 6 个启用项目 `JGXM-001`~`JGXM-006` 共 6 条），并写入审计日志 `organization.user_role.switch_finance_accountant`；
  - 核验 **梁昆艳**（`trial-user-finance-staff-2`）保持 `finance_staff`（出纳，全局 1 条 + 全部 6 个启用项目 6 条）；
  - 核验待复核余额更正 `b3e548d2-6248-4413-a5f2-585a0e89d17f` 状态完好；
  - 使用线上运行库凭据实时执行 `OrganizationService.evaluatePermissionIntegrity`：**`globalAssignments: 10`、`canonicalProjectAssignments: 45`、`blockingIssues: 0`、`warningIssues: 0`**；
  - 最终 `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；主机可用内存 `2.7Gi`、根分区磁盘占用 `57%`（剩余 `25G`）。
