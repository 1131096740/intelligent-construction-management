# 2026-12-20 生产全量上线（`2d5c0ae8e` · PR-E + PR-A）与 Batch 1A 零撞车先行导入验收回执

- **上线时间**：2026-12-20 01:22:06 – 01:23:18 CST（UTC 2026-12-19 17:22:06 – 17:23:18，总耗时 `72s`，一次成功；获业务所有者明确确认后执行）
- **Batch 1A 导入时间**：2026-12-20 01:25 – 01:36 CST（纯合规零绕过、原生 COS 上传 + 真实双人复核，Pass 2 幂等 `0` 新建）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，OpenSSL `3.0.13`，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`2b98ad2b20468142683bed16e785d60e71329d8e` → `2d5c0ae8ee29cb6b3f7c9a2e0ef204c2a49ae677`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：**保持 `412` 项有效迁移**（零新增数据库迁移，`prisma migrate deploy` 报告 `412 migrations found in prisma/migrations` / `No pending migrations to apply.`；`_prisma_migrations` 只读核查 `total=413 | effective=412 | failed_unresolved=0 | rolled_back=1`；5 份运行时最小权限脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`--rm`，`Node v22.24.0` / `pnpm 9.15.9`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261220-2d5c0ae8ee29.tar.gz`（`120,758,604` 字节，SHA256 `e4a65ba5ded18403703c91c5c44ebdcbd2c312f840a0ce732a08718465dedfe6`，`16,963` 份文件全部通过 `SHA256SUMS` 校验；上传核验后本地临时大文件与远端 `.deploy-bundles/` 暂存均已清理），生产机全程 `0` 次 `pnpm install`，API/Web 安装清单核验 `0` 差异。

## 1. 涵盖的已合并 PR 清单（`main` 终态全量 CI `#50514968317` 与 Gitleaks `#50514968304` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#859` | `2d5c0ae8e` | **PR-E（历史接管影响分录唯一键防冲突）**：`OperatingTakeoverService` 将行级 `sourceBusinessId` 纳入 `OperatingImpactEntry.idempotencyKey`（`${sourceBusinessId}:${key}:${amountCents}`），与冻结快照 `sourceSnapshot.fact.impacts` 同源构造，写入与重放 100% 一致，消除同金额历史费用触发 PG `23505` 冲突风险；**PR-A（公司统筹费用总表补聚合）**：`FinanceReportsService.getCompanyOverheadReport()` 零破坏既有字段补聚合已生效 `CompanyHistoryExpenseFact`（剔除冲销链防双计）与无项目非借款已生效 `OfflinePaidBackfillRecord`（双防排除 `employee_loan`） |
| 2 | `#858` | `d8ae7ca2a` | 上一版（`2b98ad2b2`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261220-012253.dump`（`14,095,313` 字节，`14M`，SHA256 `bf052246b812f2324225556ef74049e90949929f1d41f9939f6c313b2df86b6c`）；同步落盘成都 COS（`jiangkong-prod-db-backups-1438687719/database-backups/daily/2026/12/20/jiangkong-20261220-012253.dump`，`uploadedAt: 2026-12-19T17:22:55Z`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.VeXNcPbK/previous-runtime/{api,web-admin}`（上一版 `2b98ad2b2`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`2d5c0ae8e`、`2b98ad2b2`、`11a227941`），自动清理更旧的 `9b1a19894`

## 3. 代码上线验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中 `/assets/index-CkKJQ5la.js`（`200`），`Strict-Transport-Security`、`X-Frame-Options: DENY` 与 `Content-Security-Policy-Report-Only` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`/api/project-fund-plans`、`/api/project-fund-plans/create-capability`、`/api/finance-reports/counterparties`、`/api/fund-account-internal-bank` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 7 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 1224333`（`2026-12-20 01:23:07 CST` 启动），重启后 `0` 条 warning/error 日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）

## 4. Batch 1A 零撞车先行导入实机验收证据

**合规红线**：全程 `0` 次绕过密码二次确认、`0` 条伪造审批记录、`0` 个悬空审批实例、新增 `35` 份凭证 PDF 100% 走原生 `FileService` 上传至成都私有 COS 桶 `jiangkong-prod-files-1438687719`（`file_orphans = 0`）、未触碰任何 `OperatingTakeoverBatch`（仍仅既有未激活草稿 `OT-20261023044551`）或带 `projectId` 的项目成本/回流记录（`0` 笔）。

| 序号 | Batch 1A 项目 | 状态 | 笔数 | 金额（元） | Pass 2 幂等重跑 |
| --- | --- | --- | ---: | ---: | --- |
| 1 | `JGXM-007` 补配财务成员（曾颖 `finance_accountant` + 梁昆艳 `finance_staff`） | 已生效 | `2` | — | `created: 0` |
| 2 | 3 家公司 `11-30` 前历史日常费用 | 已激活（`4` 批次） | `1,057` | `1,951,727.16` | `created: 0` |
| 3 | 银行贷款期初未还本金（`included_in_opening`） | 双人复核确认 | `2` | `2,759,822.65` | `created: 0` |
| 4 | 员工暂支期初余额（`included_in_opening`，保留刘梦期初 `6,000.00`） | 双人复核确认 | `14` | `342,765.90` | `created: 0` |
| 5 | 资金池零双计入账（亘旭 `+1,200,000.00` / 雄程 `+45,000.00`） | 双人复核确认 | `2` | `1,245,000.00` | `created: 0` |
| 6 | `12-15` 亘旭借出（`CJBL20261220-001` 法正 `26,700.00` + `CJBL20261220-002` 建业 `30,500.00`） | `pending_review`（待财务主管 UI 输密码确认） | `2` | `57,200.00` | `created: 0` |
| 7 | `12-14 ~ 12-17` 银行手续费 | 双人复核确认 | `15` | `21.10` | `created: 0` |
| — | 凭证 PDF（原生 COS 私有桶） | `active` | `35` | — | `created: 0` |

- **Pass 2 幂等重跑**：`created: {}`（全 `0` 新建）、`uploadedFileIds: []`、`reconciliationDiffYuan: "0.00"`、`isBalanced: true`。
- **内部银行总表（`InternalBankLedgerService.getSummary()`）**：`isBalanced = true`（`总分一致 · 账实严丝合缝`），`physicalTotalBalanceYuan = "1276702.21"`，`sumOfAllInternalPositionsYuan = "1276702.21"`，`reconciliationDiffYuan = "0.00"`，`inTransitTransferHeldYuan = "0.00"`，`interAccountTransferNetDeltaYuan = "0.00"`（`public_cash 13,000.56`、亘旭 `1,201,642.30`、雄程 `60,617.57`、署舜 `1,441.78`）。
- **公司统筹费用总表（`PR-A` 实机 `FinanceReportsService.getCompanyOverheadReport()`）**：2025 年 `235,885.22` + 2026 年 `1,860,256.37`（历史日常 `1,715,841.94` + 既有报销 `144,393.33` + 手续费 `21.10`）= **`2,096,141.59`**，`employee_loan` 泄露 **`0` 笔**（待财务核销 5 张无项目原单 `+141,043.30` 后精确落至 `2,237,184.89`）。
- **场景 D 非特权只读巡检（`jiangkong-reconcile`）**：`7/7` 个项目 **`0` 差异**（累计核验 `193` 条经营事实），`JGXM-007 missing_finance_actor = 0`，`sql_critical = 0`，`file_orphans = 0`（`FileObject` `372/372` 全在私有 COS 桶，`active = 370`），`runtime health ok`。
- **`DutyNotificationOutbox` 现况（未删除、如实记录）**：原 `2` 条 `2026-12-14` `fund_balance_review_duty_notification`（`pending`）+ 原 `7` 条 `2026-12-18` `pending` + 本次批处理跳过启动 worker 产生的 `18` 条 `fund_receipt_review_duty_notification`（`pending`），均不影响资金平衡与对账。
- **临时文件清理**：生产机临时执行目录已彻底删除，`/srv/jiangkong` 及 `/srv/jiangkong/apps/api` 无残留临时文件。

## 5. 后续收口步骤

1. **财务 UI 操作单**：① 财务主管（桂丽）在「已出借补录 · 待复核」输本人密码确认 `CJBL20261220-001`（`26,700.00`）与 `CJBL20261220-002`（`30,500.00`）；② 发起审批实付 4 笔 `12-14 ~ 12-16` 新建公司互转（毛额 `710,000.00`，净额 `0.00`）；③ 撤回作废 `ZFK-20261215-002`（`150,000.00`，防三计）；④ 按操作单核销 3 笔既有互转、5 张无项目公司费用原单（`141,043.30`）、`LXFY-20261214-001` 及署舜项目/暂支原单并作废重复草稿 `LXFY-20261215-001`（`ZFK-20261215-003` 与 `CJ20261216-002` 待程全航主任回表后处置）。
2. **Batch 1B 收口**：财务完成互转与 `ZFK-20261215-002` 撤单后，补齐雄程 `-150,000.00` 余额更正、署舜 `-21,500.00` 余额暂扣、刘梦暂支 `-2,000.00` / 冲销 `4,021.23`，最终 4 容器精确落至 **`773,620.94`**（差额 `0.00`）、员工暂支精准落至 **`343,744.67`**。
3. **Batch 2 融入**：待程全航、杨颖回传人工确认表后，使用已自测通过的自动读表引擎导入项目历史经营台账（`PR-E` 已上线就绪，8 笔跨期甲代发工资原生放行）。
