# 2026-12-30 生产上线验收回执（`0af4a7fd4` · 方案 A 全周期口径、全系统三批次深审收口、迁移 `426 → 430` 与已审批 1~3 项存量收口）

- **上线时间**：2026-12-31 00:01:32 – 00:02:48 CST（总耗时 `76s`，于 2026-12-30 晚间获业务所有者明确授权后脱机构建并于零点切换上线，含上线前全库本机 + 成都 COS 异机加密备、迁移 `426 → 430` 落库、5 份运行角色最小权限赋权与核验、10 份零差异清单核验及外网 HTTPS 金丝雀验收，一次成功；随后严格按授权完成第 1~3 项存量收口并核验 4 个资金账户余额零分差）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`9b6eeabd17377bb2eacedff908be406087dc517b` → `0af4a7fd4399ae9bb955dc4ce4c33bb9c4b22d4f`
- **前置门禁**：
  - 最终候选 `main` `0af4a7fd4` 全量 `CI` Run `#52750117910` 全绿与 `Secret Scan (Gitleaks)` Run `#52750117834` 双绿通过；
  - `Build Release Bundle` Run `#52759295747`（`ubuntu-latest` / `linux/x64`，`Node v22.24.0` / `pnpm 9.15.9`，`2m35s`）官方脱机构建并完成离线 `prisma`、`sharp`、`PrismaClient`、`AppModule` 运行冒烟与 `SHA256SUMS` 全量校验。
- **数据库迁移基线**：**`426 → 430`**（新增 4 项向后兼容幂等迁移全部一次落库：`#427` `20261230130000_audit_1b3_expense_reversal_debtor_and_spot_freeze`、`#428` `20261230160000_audit_2d_spot_opening_paid_and_public_cash_refund_guards`、`#429` `20261230180000_work_completion_fact_serial_trigger_alignment`、`#430` `20261230183000_audit_3c_third_party_repayment_triggers`；`_prisma_migrations` 有效已完成严格为 `430`，`unfinished_failed = 0`；5 份运行角色最小权限赋权脚本与 `verify-operating-ledger-runtime-role.sh` 核验全绿）。
- **防泄密水印守恒**：`apps/web-admin/src/app/design-tokens.css` 与 `apps/web-admin/src/styles/print.css` 在 `9b6eeabd1..0af4a7fd4` 区间零改动，全站及打印防泄密水印 **100% 原样保留**。
- **发布方式**：通过 GitHub Actions 官方工作流 `Build Release Bundle`（Run `#52759295747`）在 `ubuntu-latest`（`linux/x64`）脱机构建不可变发布包 `jiangkong-release-20261230T132539Z-0af4a7fd4399.tar.gz`（`114,380,620` 字节，SHA256 `bbb529e5605f505eafab6617b3e3e57defd8aed343d1dca5ce7e2892533f19cc`，`15,283` 份校验文件，API 剥离 `1,028` 份 `.d.ts` / `1,029` 份类型文件，含 `343` 份 `.gz` / `343` 份 `.br` 预压缩静态资源与 4 份 API 字体资产）；本地核验 `shasum -a 256 -c` 后上传至 `jgzg-prod:/srv/jiangkong/.deploy-bundles/` 并复核 `sha256sum -c`，随后由 `/srv/jiangkong/releases/0af4a7fd4399ae9bb955dc4ce4c33bb9c4b22d4f/scripts/ops/deploy-production-server.sh --bundle` 在 `/srv/jiangkong/.deploy.lock` 排他锁下一次完成切换；生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**；上线验收完毕后已清空远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-0af4a7fd4`，零残留。

## 1. 涵盖的已合并 PR 清单（`9b6eeabd1` 之后 20 次提交，含 `#1027` 上版回执与 `#1028`–`#1046` 共 19 个业务/深审修复与体验升级 PR）

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#1027` | `adc789833` | 归档 `9b6eeabd1` 生产上线验收回执并更新 `PROGRESS.md`。 |
| `#1028` | `136ad8a8b` | **Audit-1B1**：修复审批委托撤销失效、施工企业更正半边确认与合同废弃变更变砖。 |
| `#1029` | `1db3a64e2` | 审批中心隐藏已退役的非历史费用 `OperatingTakeoverBatch` 记录。 |
| `#1030` | `e3c5226e1` | 同步 PR `#1028` 页面动作清单行号基线。 |
| `#1031` | `59d14e1bb` | **Audit-1A（方案 A 核心）**：落地业主结算收款方案 A 全周期口径、消除经营账公司互转虚增与修复 3 项线上展示缺陷。 |
| `#1032` | `171f5091c` | **Audit-1B2**：修复历史预付抵扣与质保金口径、同号红冲结算吞没及出借抵扣更正重放漂移。 |
| `#1033` | `b061e0558` | **Audit-1B3（迁移 `#427`）**：修复 P0-8/P0-9/P0-10 报销冲销、报销债务主体对齐及零采作废冻结防护。 |
| `#1034` | `b09a785a7` | **Audit-2B**：加固公司互转、借款台账、表 3 矩阵、资金账户与资金流水正负口径。 |
| `#1035` | `e3b53ecb9` | **Audit-2A**：统一付款短结清余款作废口径并修复期初结算状态、施工企业留存与资金计划缺陷。 |
| `#1036` | `12030e255` | 对上合同结算优先拦截 `400` 再检结算生效态（修复期初 `paid` 结算触发 `409` 回归）。 |
| `#1037` | `01391c5e2` | **Audit-2E**：补齐撤岗风控 9 类流程、报销退款待办、审批中心真筛选与前端 Store 防竞态。 |
| `#1038` | `570d7d128` | 合同录入升级手感 B 两级防错、全链路双徽标与钉钉式付款引导。 |
| `#1039` | `a5ee07599` | **Audit-2C**：修复 V2 合同 `amountYuan` 全链路、作废合同禁付、对账单、已签结算台账与审批风控。 |
| `#1040` | `802679d39` | **Audit-2D（迁移 `#428`）**：修复报销、零采、综采、暂付款与历史费用状态机及金额口径并补齐期初零采与公共现金退款守卫。 |
| `#1042` | `f9ceeabc4` | 劳务/专业分包未配项目技术总工自动跳过、补岗解死锁、移除技术负责人与全站审批附件权限修复。 |
| `#1043` | `33b9eec2e` | 防止未配置资金平衡通知队列积压死信，并规范化 Pre-Wave-3A/3B 只读重放快照演进对比。 |
| `#1041` | `09d8aec80` | **迁移 `#429`**：零业务已生效合同类型受控纠偏、防漏成本双提醒与履约确认触发器修复。 |
| `#1044` | `41161d7a3` | **Audit-3B**：收口全前端 P2 文案精度、状态词典、归档门禁与银行手续费冲销提示。 |
| `#1045` | `4d99a1d1e` | **Audit-3A**：全后端 P2 金额精度、口径一致性与状态机清理（零迁移）。 |
| `#1046` | `0af4a7fd4` | **Audit-3C（迁移 `#430`）**：补齐第三方代还写侧归还闭环与幂等触发器/最小权限迁移 `#430`。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261231-000223.dump`（`16,154,085` 字节，SHA256 `ee1677cdf6a7a3f667238de4806c1dd56d7a5e58f4218a2a503ab71be044cd3c`，同目录含 `.sha256` 与 `.offsite.json`，已于 `2026-12-30T16:02:25Z` 上传至成都私有桶 `jiangkong-prod-db-backups-1438687719`，对象键 `database-backups/daily/2026/12/31/jiangkong-20261231-000223.dump`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.Lc2DbbQw/previous-runtime/{api,web-admin}`（上一版 `9b6eeabd1`）
- **项 3 结算状态校准前备份**：`/srv/jiangkong-backups/ops/20261230-settlement-status-pre-calibration.json`（`14,703` 字节，`0600 root:root`，保存 68 条校准前的 `id`/`code`/`status`/`paidAmountCents`/`payableAmountCents`/`updatedAt` 完整快照）
- **回滚边界说明**：本次包含 4 项向后兼容迁移（`#427`–`#430`，均为触发器/约束加固，无破坏性删表删列）。若仅应用层回退，经所有者确认后可停止 `jiangkong-api`、将 `/srv/jiangkong/.deploy-evidence.Lc2DbbQw/previous-runtime/{api,web-admin}` 原子切回并重启；若需整库还原，使用上述上线前全库加密备或 PG16 连续 WAL 归档执行恢复，严禁手工篡改 `_prisma_migrations`。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`0af4a7fd4`、`9b6eeabd1`、`1fedde34f`），自动清理更旧的 `c31ab1d52`。

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，新版入口脚本 `/assets/index-N5yoNM8W.js` → `HTTP/2 200`（`287,039` 字节，较上版 `303,112` 字节再减 `16.1 KB`），基础组件样式 `/assets/vendor-tdesign-core-DeV3A6LQ-r2.css` → `HTTP/2 200`（`202,388` 字节），主样式 `/assets/index-DfmUQUam-r2.css` → `HTTP/2 200`（`88,716` 字节）
  - 自托管 Web 字体：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`（`font/woff2`、`33,816` 字节、`public, max-age=31536000, immutable`）
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线全部通过：`/api/contracts`、`/api/contracts/workbench-unified`、`/api/payments/workbench-unified`、`/api/settlements/workbench-unified`、`/api/me/notifications`、`/api/expense-claims`、`/api/general-procurements`、`/api/approval-progress`、`/api/fund-accounts` 共 9 项受保护接口全返 `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 959638`（`2026-12-31 00:02:38 CST` 启动），启动及存量收口全程 `journalctl -u jiangkong-api -p warning --since "2026-12-31 00:01:32"` 为 `-- No entries --`（`0` 告警）
  - 运行时 `Node v22.24.0`，`sharp 0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 function linux x64`）；离线 Playwright Chromium 完好（`/home/ubuntu/.cache/ms-playwright` 合计 `681M`）；`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体完好，宿主机 `fc-match` 精确命中 `NotoSansCJK-Bold.ttc`、`NotoSerifCJK-Regular.ttc` 与 `NotoSerifCJK-Bold.ttc`
- **PostgreSQL 与 `#430` ACL 只读核验**：
  - `_prisma_migrations` 有效已完成迁移精确为 **`430`**，`unfinished_failed = 0`（`#427`/`#428`/`#429`/`#430` 均已于 `2026-12-30 16:02:27 UTC` 完成落库）；
  - `#430` 权限收口实测：`public.company_transfer_debt_limit("CompanyTransfer", timestamp without time zone)` 对 `PUBLIC` 零权限、对 `jiangkong_runtime` 仅具非转授 `EXECUTE (is_grantable = f)`；`public.jg_company_repayment_ownership_date(text, text, text)` 仅 `jiangkong` owner 具备 `EXECUTE`、零非 owner ACL。
- **主机资源与收尾清理**：`uptime` 连续运行 `182 days`，可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（`22G / 59G`，剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-0af4a7fd4` 全部清空零残留。

## 4. 已审批 1~3 项存量收口与实机口径核验（严守授权边界，未触碰项 4 及项 5A/5B/5C）

- **项 1（4 条零结算纯预付缺失 `OperatingFact` 纯追加重放，合计 ¥151,607.00）**：
  - 通过已部署 `/srv/jiangkong/apps/api` 编译后的官方 `OperatingSourceReplayService.replaySource` 仅对以下 4 条执行纯追加重放（零手写 SQL 写经营事实）：
    - `JGXM-002` `CHYB-材-2026-025`（`simple-opening-paid:c4d4e859-1c56-41e3-b76d-f10810c67e51`）：`factId = d92e8a4e-48b3-452a-8944-36ea6e6407dd`，¥102,000.00；
    - `JGXM-003` `HT-2026-003`（`simple-opening-paid:dbb9716b-2ef7-4ccd-9ccb-a918b605ce7e`）：`factId = c74c1596-8043-4179-b4a8-aa0a45d5ad96`，¥1,100.00；
    - `JGXM-003` `HT-2026-006`（`simple-opening-paid:968ece9a-dd06-406d-a5d0-62ab6fd5e46d`）：`factId = 8af2a451-7e57-453c-9b0c-02a88947a9e2`，¥12,208.60；
    - `JGXM-003` `HT-2026-011`（`simple-opening-paid:8ed69cf3-014b-4dd1-bceb-f2355559714d`）：`factId = 3dae1d45-94f6-4741-875e-1776b7f2595b`，¥36,298.40。
  - 核验结果：`OperatingFact` 严格 `+4`（`393 → 397`），`OperatingImpactEntry` 严格 `+4`（`565 → 569`，全为 `impactKind = evidence_gap_notice`、`sourceImpactKey = advance_opening_paid_notice`）。
- **项 2（2 条 2026-12-14 已办结 `DutyNotificationOutbox` 死信归档）**：
  - 单事务按精确主键更新 `audit:f27d703ea408114e0fd30c8f0fe31e100df54af5103d656a02f94b645b447315` 与 `audit:02e0f743c14ae80fdc083f1e6eeaeac9a03f90f62b1461ab9caf85a8538dee43`（`WHERE status = 'pending'`）为 `status = 'dispatched'`、`lastError = 'already_confirmed_on_20261214_worker_unconfigured'`，断言精确影响 `2` 行后提交，未补发任何短信。
- **项 3（68 条历史期初 `Settlement.status` 状态校准）**：
  - 导出备份至 `/srv/jiangkong-backups/ops/20261230-settlement-status-pre-calibration.json`（`0600`），单事务 `FOR UPDATE` 锁定并断言 `0` 条在途付款申请后精确更新 `68` 行（`34 paid` + `34 partially_paid`），历史期初结算分布校准为 `effective 32 / paid 34 / partially_paid 35`。
- **4 个资金账户余额收口前后 100% 零分差核验**（通过部署态 `FundAccountService.list` 实测对比）：
  - 云南亘旭商贸有限责任公司：`¥181,224.85`（收口前后一致）；
  - 云南署舜建筑有限公司：`¥6,472.45`（收口前后一致）；
  - 云南雄程商贸有限公司：`¥592,544.58`（收口前后一致）；
  - 公共现金：`¥22,815.89`（收口前后一致）；合计 `¥803,057.77`，零分差。
- **方案 A 与 `JGXM-002` 线上真实数据只读抽检**：
  - `JGXM-001` 业主结算收款（`ProjectService.getOwnerSettlementPaymentOverview`）：下游累计实付 **`¥21,680,590.16`**（表内 `¥1,216,552.00` + 表外 `¥20,360,015.16` + 非合同 `¥104,023.00`）、表外结算 **`¥29,142,124.91`**，与预期方案 A 全周期口径分毫不差；
  - `JGXM-002` 经营驾驶舱 V2（`OperatingProjectionService.getProjectView`）：项目确认流入 `¥20,081,601.19`（不再包含 ¥85.15 万公司互转/借款虚增，三家参建公司互转净额 `-841,500 + 711,000 + 130,500 = 0`），`ProjectOperatingProjectionSnapshot` 已刷新为 `jg_proj_persisted_v2`。

## 5. Layer 5 自动对账 36→0 受控校准与系统健康全绿验收

- **上线首轮 `--dry-run` 实测进展**：项目级差异总量先由 `136` 处大幅下降至 `36` 处，5/5 全局资金红线全绿（`outbox_dead_letters` `2 → 0`）、经营事实 `397/397` 零缺失。
- **剩余 36 处历史记录逐条核查与所有者授权单事务受控校准（2026-12-31 02:05–02:07 CST）**：
  - **校准前备份**：执行官方 `run-production-db-backup.sh` 生成本机 + 成都 COS 加密全库备份 `/srv/jiangkong-backups/db/jiangkong-20261231-020523.dump`，并导出受控行前置快照 `/srv/jiangkong-backups/ops/20261231-36diffs-pre-calibration.json`（`0600 root:root`，`108K`）。
  - **单事务受控校准明细（全部精确行数断言 + `SET CONSTRAINTS ALL IMMEDIATE` + 触发器同事务恢复并校验 `disabled_triggers_total = 0`）**：
    1. **4 笔早于 PR `#962` 的业主向施工企业付款补齐 `receivable_decrease` 影响分录（4 处差异 → 消除 ¥1.054 亿应收虚高）**：为 `JGXM-001`（`45b76885...`，¥53,282,414.08）、`JGXM-002`（`4b6b2b1e...`，¥20,063,517.69）、`JGXM-003`（`c557ad00...`，¥31,453,260.97）、`JGXM-004`（`cc486b63...`，¥600,000.00）各补写 1 条标准 `receivable_decrease` 分录（`OperatingImpactEntry` `569 → 573`），业主对施工企业净应收即时恢复真实余额（`JGXM-001` `¥6,552,460.44`、`JGXM-002` `¥5,015,879.41`、`JGXM-003` `¥10,666,163.80`、`JGXM-004` `¥662,293.43`）；
    2. **3 笔 `JGXM-002` 12-28 报销/零星费用按所有者决定归正至出纳实际付款公司（9 处差异）**：`BX-20261228-001`（¥20,000.00）、`LXFY-20261228-001`（¥2,175.00）、`LXFY-20261228-002`（¥25,820.00）共计 ¥47,995.00 同步归正 `ExpenseClaim.costBearingCompanyEntityId`、对应 3 条审批 `OperatingFact`、3 条 `confirmed_cost` 影响分录与 3 条实付 `sourceSnapshot` 至 `云南雄程商贸有限公司`（`aab26492-7a54-47db-8498-b1a411632bea`）；
    3. **5 笔 12 月初早于债务主体改造冻结的历史报销补齐债务主体（23 处差异）**：`JGXM-003` `LXFY-20261207-001`、`JGXM-004` `BX-20261102-001` / `BX-20261208-001`、`JGXM-006` `BX-20261027-002` / `LXFY-20261105-001` 对应 5 条审批事实与 2 条实付事实补齐既有原公司 `debtorSubjectKind/debtorSubjectId/subjectSnapshot` 及 `companyEntityId`。
  - **水位缓存自动失效核验**：`JGXM-001/002/003/004/006` 的 `ProjectLedgerWatermark.version` 均已由数据库触发器自动递增并大于 `ProjectOperatingProjectionSnapshot.projectWatermarkVersion`，前端下次打开即自动重算最新投影。
- **正式执行 Layer 5 巡检全绿收口**：
  - 先经 `systemd-run`（`jiangkong-reconcile`）`--dry-run` 核验 **0 差异**，随后正式运行 `sudo systemctl start jiangkong-daily-reconciliation.service`（`mode: "execute"`，`2026-12-30T18:07:45.143Z`）原子刷新 `/var/lib/jiangkong/status/daily-reconciliation.json`（`0644 jiangkong-reconcile:jiangkong-reconcile`，`ubuntu` 可读）：
    - **`overallStatus: "healthy"`**，**`runtimeHealthStatus: "ok"`**，`jiangkong-api` 近 20 分钟 `0` 告警；
    - **7/7 启用经营账项目全部 `consistent`（`totalDifferenceCount: 0`，共核验 `397` 条经营事实、`573` 条影响分录）**；
    - **5/5 全局只读资金红线全绿（`criticalSqlViolations: 0`、`warningSqlViolations: 0`）**。
- **后续事项**：
  - 持续日常业务观察，并与业务所有者展开研讨「项目报销/零星费用承担公司去员工化（默认谁付款归谁承担、支付前由财务/综合部主管判断并可选指定其他公司承担）」业务优化方案；
  - 上份回执见 [2026-12-30-prod-9b6eeabd1-plan-b-three-chains-upload-notifications-release-receipt.md](docs/progress/2026-12-30-prod-9b6eeabd1-plan-b-three-chains-upload-notifications-release-receipt.md)。
