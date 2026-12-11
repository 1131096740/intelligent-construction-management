# 2026-12-11 生产全量上线、Outbox 监控修复与全绿对账验收回执（`70339a8af` · UI/UX 阶段一 P0 与全绿健康基线）

## 1. 发布概况

- **发布与验收时间**：2026-12-11 17:06 CST（已获所有者明确确认，采用选项 A：先完成 PR `#744` 修复并盯绿 `main` CI，再全量发版 `70339a8af`、受守卫清理 1 条 `2026-12-08` 历史通知并完成加固沙箱 `--dry-run` 全绿终验）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，耗时 `3m57s` 完成，`stage`/`snapshot`/`installed` 全部文件清单比对 `0` 差异，发布后 `/srv/jiangkong/.deploy.lock` 已释放）+ 单条既有历史通知受守卫清理 + 沙箱 `--dry-run` 全绿验收
- **线上版本 SHA**：`70339a8af4ee6d860e6850adbb69485f5479f66b`（由前一线上基线 `19aa26435` 升版，共涵盖 `19aa26435..70339a8af` 16 条提交，核心合入 PR `#740`、`#741`、`#742`、`#744`）
- **数据库迁移基线**：维持 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`，本次 **0 新增/修改 Prisma Schema 与数据库迁移**，`No pending migrations to apply`；5 份最小权限脚本与 `verify-operating-ledger-runtime-role.sh` 全部通过）
- **发版前 CI 证据**：
  - PR `#744`（https://github.com/1131096740/intelligent-construction-management/pull/744，验证分档 `T2`）：已合入并清理分支 `fix/reconciliation-outbox-dead-letter-query`；
  - `main` 全量 CI Run `#48747302965`（https://github.com/1131096740/intelligent-construction-management/actions/runs/48747302965）：**13/13 全部门禁通过（`success`）**（含 `Detect changes`、`Quality gates`、`Build and smoke gates`、`PostgreSQL 16 core gate` 3 组、`Unit test gates` 6 组与 `Release gates`，`failedJobs: []`）。

## 2. 本次上线核心交付

1. **UI/UX 阶段一 P0 完整落地（PR `#740`、`#741`）**：
   - PR `#740`（https://github.com/1131096740/intelligent-construction-management/pull/740，PR-P0-1）：全局微交互、表格滚动阴影、无障碍设计变量、1280px 侧边栏布局修复，并同步刷新全站 `web-api` 与 `page-action` 清单；
   - PR `#741`（https://github.com/1131096740/intelligent-construction-management/pull/741，PR-P0-2 / P0-3 / P0-4）：升级 `SensitiveActionDialog` 并加固 12 项高风险操作二次确认与 4 项反馈缺陷；升级 V3 基础组件与记录链接默认行为并保留 `JgDetailHeader` `.business-detail-header` 兼容类；基于 V3 底座重建结算旗舰工作台，并补齐结算工作台、合同 4 视图与审批单留存的服务端真实筛选及单测。
2. **`DutyNotificationOutbox` 3 处 `dead` 与 `nextAttemptAt` 监控查询修复（PR `#744`）**：
   - `services/api/src/scripts/daily-operating-reconciliation.ts`：`outbox_dead_letters` SQL 修正为 `"status" = 'dead' OR ("status" = 'pending' AND "nextAttemptAt" < NOW() - INTERVAL '1 hour')`，按 `'dead'` 优先及 `"nextAttemptAt" ASC, "id" ASC` 排序，标题更新为“待办通知队列存在发送失败或超预定时间 1 小时积压”；
   - `services/api/src/system-health/system-health.service.ts`：`probeOutbox(checkedAt)` 死信统计改为查 `status: "dead"`（保持 `failedCount` 字段向后兼容），新增按 `status: "pending" + nextAttemptAt < now - 1h` 统计的 `overdueCount`，消除正常工作日排期延后短信的误报黄灯；
   - `scripts/ops/weekly-consistency-and-boss-digest.mjs`：同步修复同源 `outbox_dead_letters` SQL 的 `'failed'` / `createdAt` 口径，并补齐 3 处对应单测（API Jest 2 suites / 20 tests、ops `node --test` 10/10 全绿）；
   - 线上守护脚本核验：`/usr/local/bin/jiangkong-daily-reconciliation` 与 `releases/70339a8af.../scripts/ops/daily-reconciliation-watchdog.sh` SHA-256 完全一致（`0247d378...`），`/usr/local/bin/jiangkong-weekly-watchdog.sh` 动态指向 `releases/70339a8af.../scripts/ops/weekly-consistency-and-boss-digest.mjs`。
3. **单条 `2026-12-08` 既有历史通知受守卫清理**：
   - 在显式事务守卫下仅对已完结业务留存的 1 条历史记录 `audit:5dada736...` 执行更新，守卫校验返回 **`GUARD_PASSED: UPDATE 1`** 后提交（置为 `status='dispatched'`、`lastError='historical_returned_before_outbox_migration'`），不触碰任何业务表与 `AuditLog`；
   - 清理后全表 `dispatched=5`、`pending=2`：当日 `15:48` 正常排期下周一 `09:30 CST` 发送的 2 条待发记录（`audit:634dd6ca...`、`audit:92759a87...`）完好保留，新口径下 `new_logic_overdue=0`。

## 3. 加固沙箱 `--dry-run` 全绿对账终验摘要

- **执行环境与退出状态**：在完整 systemd 加固沙箱（`User=root` / `UMask=0077` / `ProtectSystem=strict`）中运行成功（`exit=0`，耗时 `5.040s`，未发外部邮件）。
- **总体状态**：**`overallStatus: "healthy"`**、`runtimeHealthStatus: "ok"`（全部转绿）。
- **项目经营账核对（100% 一致）**：**6/6 个已启用经营账项目全部 `0` 差异**，累计核验 **50 条经营事实 / 82 条资金影响**。
- **5 项全局只读资金与队列红线（全部 `0` / `ok`）**：
  - `overpaid_settlements=0`（结算已付金额未超应付上限）
  - `overpaid_payment_requests=0`（付款申请实付金额未超批准上限）
  - `settlement_on_non_effective_contract=0`（无关联非生效合同版本的生效结算）
  - `orphaned_active_files=0`（无缺存储键或零字节有效文件）
  - **`outbox_dead_letters=0`**（证实下周一 `09:30 CST` 排期的 2 条正常短信不再误报黄灯）
- **权限与 API 可读性**：`/var/lib/jiangkong/status` `0755 root:root`、`/var/lib/jiangkong/status/daily-reconciliation.json` **`0644 root:root`**、`/var/lib/jiangkong/reconciliation-watchdog` `0700 root:root`；`sudo -u ubuntu test -r /var/lib/jiangkong/status/daily-reconciliation.json` 返回 **`api-readable-ok`**。

## 4. 备份与已验证回滚锚点

1. **本次上线前全库异机备份**：
   `/srv/jiangkong-backups/db/jiangkong-20261211-170446.dump`（`11,898,500` 字节，已核验 `.sha256` 与成都 COS `.offsite.json` 回执）。
2. **本次上线前应用运行目录回滚快照**：
   `/srv/jiangkong/.deploy-evidence.M7iKMfW6/previous-runtime/{api,web-admin}`（上一版 `19aa26435` 完整运行目录，文件清单比对 `0` 差异）。
3. **环境变量与定时巡检回滚点**：
   - `api.env` 备份：`/etc/jiangkong/api.env.bak-20261211-pre-reconcile`（`0600 root:root`）；
   - 一步停用每日 `07:30` 对账巡检：`sudo systemctl disable --now jiangkong-daily-reconciliation.timer`。
- *(非阻塞附注：发布末尾自动清理最旧快照时，对早期 root 属主历史目录 `.deploy-evidence.XUy3NEJL` 报过权限提示，不影响本次生效版本及新快照。)*

## 5. 线上验收结果（`2026-12-11 17:06 CST` 实测）

| 验收项 | 实测结果 |
| --- | --- |
| 发版前并发核验 | 无在途构建/发版进程，`/srv/jiangkong/.deploy.lock` 空闲，上线前基线 `19aa26435`；发版后锁已释放 |
| 8 项核心服务与定时守护 | `jiangkong-api`、`nginx`、`postgresql`、`jxc-erp`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer` **8/8 全部 `active`**；下次巡检 **`Sat 2026-12-12 07:30:00 CST`** |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 **`runtime health ok`** |
| 外网金丝雀（`https://jgzg.site`） | 首页 `/` `200`（命中新前端入口 **`/assets/index-3arcGdeM.js`** `200`）；`/api/health` `200`（`ok`）；`/api/health/readiness` `200`（`ready / database: ok`）；未鉴权 `/api/contracts` `401`；缺失资源 `/assets/nonexistent-check.js` `404` 且无 `Cache-Control: immutable` |
| API 日志与资源余量 | `jiangkong-api`（`MainPID=2429255`，`17:04:54 CST` 启动）重启后告警日志 **0 条**；可用内存 **`2.7Gi`**（总量 `3.6Gi`，已用 `950Mi`）；根分区 `/` 占用 **`39%`**（剩余 `35G`） |
