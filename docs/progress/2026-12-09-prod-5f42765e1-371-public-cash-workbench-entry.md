# 2026-12-09 生产上线回执：`5f42765e1`（371 迁移基线 + 公共现金实付集中入口 & 第 10 批权限/删列）

- **上线日期**：2026-12-09 10:48（+08:00）
- **线上主干提交**：`5f42765e197f1440579569f3dcb7b500e43c03c6`（`main` CI Run `48214671879`：13/13 项全部 **completed / success**，含 3 组 PostgreSQL 16 核心门禁）
- **合入变更**（相对上一线上版本 `a7b7f247f`，数据库迁移基线从 `370` 推进至 `371`）：
  1. PR `#611`（T1，0 迁移）：综合部主管公共现金实付集中入口、待办分流与首任保管人防踩坑引导——`FundsWorkbenchPage`「待我办理」纳入已审批待付报销并支持行内「登记实付」直达弹窗（`?openPayment=1`）；首页与工作台按付款主体严格分流（公共现金归首任保管人/综合部主管，公司或待定归财务）；「付款台账」补齐跳转工作台引导；公共现金期初登记默认一步确认本人为首任保管人（`claimInitialCustody: true`），并在 5 个核心页面提供「未确认首任保管人」黄色强提示与一键跳转交接确认（`?tab=handover`）；详见本地验证回执 [2026-12-09-public-cash-workbench-entry-t1-receipt.md](2026-12-09-public-cash-workbench-entry-t1-receipt.md)。
  2. `#610` / PR `#612`（迁移 `#371`：`20261209100000_batch10_economic_review_acl_and_drop_wx_openid`）：为 `ContractEconomicReviewFileReference` 补齐最小权限（`jiangkong_runtime` 仅 `SELECT/INSERT`、`jiangkong_backup_reader` 仅 `SELECT`），并在零非空校验通过后物理删除已退役空列 `User.wxOpenid` 及索引 `User_wxOpenid_key`；详见 [2026-12-09-issue-610-batch10-economic-review-acl-and-drop-wx-openid-receipt.md](2026-12-09-issue-610-batch10-economic-review-acl-and-drop-wx-openid-receipt.md)。
- **所有者确认**：已向业务所有者完整交底改动范围（含 `#611` + `#612` 迁移 `#371`）、风险与回滚点并获明确确认「1（合并并上线）」。

## 1. 发版前备份、隔离演练与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-104550`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-104550.sql.gz`（910K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-104550.tar.gz`（78K）
- **同机隔离库迁移演练（`370 -> 371`）**：
  - 将 `db-20261209-104550.sql.gz` 还原至临时库 `jiangkong_rehearsal_371`（演练前 `370` 条迁移、`User.wxOpenid` 非空数 `0`）；
  - 执行 `prisma migrate deploy` 一次性成功应用 `20261209100000_batch10_economic_review_acl_and_drop_wx_openid`（演练后 `371` 条迁移、`0` 未完成/失败）；
  - 核验 `ContractEconomicReviewFileReference` 权限为 `t|t|f|f|t`、`User.wxOpenid` 与索引残留数 `0|0`；演练后立即删除临时库（残留演练库数 `0`）。
- **独立发布产物目录**：`/srv/jiangkong/releases/5f42765e197f1440579569f3dcb7b500e43c03c6`（本地 macOS 编译 `services/api/dist` 与 `apps/web-admin/dist` 后上传，服务器端安装依赖、生成 Prisma Client 并构建 `shared-domain`）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-5f42765e1/{api,web-admin}`（完整保留切换前的 `a7b7f247f` 前端产物与 `96b4af8a4` 后端产物及依赖软链）。
- **平滑切换**：`2026-12-09 10:48:04 CST` 短暂停止后端后完成生产库第 371 条迁移、前后端原子切换与服务启动，`nginx -t && systemctl reload nginx` 一次通过。

## 2. 上线后只读验收证据

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `NestApplication` 于 `10:48:08` 正常启动完成，`journalctl -u jiangkong-api --since "2026-12-09 10:48:04" -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-BiW-wnYw.js`；
  - `https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` -> `HTTP/2 200`（`content-type: application/javascript`，2,222,991 bytes）；
  - 7 组核心受控接口（`/api/funds-workbench`、`/api/project-cash-returns`、`/api/fund-accounts`、`/api/expense-claims`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `401`。
- **数据库与主机资源**：
  - `_prisma_migrations`：`371 | 20261209100000_batch10_economic_review_acl_and_drop_wx_openid | 0`（0 未完成/失败，0 演练库残留）；
  - `ContractEconomicReviewFileReference` 权限 `t|t|f|f|t`，`User.wxOpenid` 列及索引 `0|0`；
  - 业务单据完整无损：`BX-20261208-004` 保持 `approved_pending_payment`、`fundedAmountCents = 0`、`paymentSubjectNameSnapshot = 公共现金`；`PublicCashCustody` 仍为 `0` 行，待综合部主管在页面点击黄色提示一键确认首任保管人后直接办理实付；
  - 主机可用内存 `2.7Gi`（已用 `947Mi` / 总 `3.6Gi`），根分区磁盘占用 `56%`（剩余 `26G`）。
