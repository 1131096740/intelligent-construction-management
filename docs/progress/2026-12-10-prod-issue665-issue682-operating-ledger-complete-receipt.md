# 2026-12-10 生产上线与全量补账验收回执：`9609ee880`（`91f8a7512` + `cf80ad0ec`，零迁移基线 380 · Issue #665 / #666 / #667 / #668 / #669 / #682 + 出纳期初填报恢复）

- **上线与闭环时间**：2026-12-10 15:00 – 16:51 CST（每步生产写入、补账、合同纠偏与时区修复均先经业务所有者明确授权）
- **线上运行版本**：`9609ee8808ddeeaa1fad74c0cc97dd02c57c09da`（基于 `main` 已验证 `91f8a751296df0e87ab81985a6267985d1417865` 干净 cherry-pick `cf80ad0ec197d12f63398df08859ab0d262e5bb3`，零 Prisma Schema/迁移改动）
  - **主干合入链路**：PR `#683`（Closes `#666`/`#667`/`#668`）+ PR `#686`（清单行号同步，`main` CI Run `48490378849` **13/13 全绿**）+ PR `#695`（Closes `#682` + 恢复出纳 `finance_staff` 期初核对/待办/短信，PR CI Run `48502844628` **10/10 全绿**，合入 `main` `9fed1d35a`）
  - **数据库迁移基线**：保持 **`380 / 380 / 0`**（最新 `20261209230000_runtime_role_missing_function_and_archive_grants`），**零迁移发布**；主干后续含索引/迁移的 PR（如 `#684`/`#685` 等）按独立迁移发版窗口另行推进，不混入本次零迁移发布。
- **配套本地 T1 验收回执**：
  - [2026-12-10-issue665-historical-takeover-operating-ledger-t1-receipt.md](2026-12-10-issue665-historical-takeover-operating-ledger-t1-receipt.md)
  - [2026-12-10-issue682-simple-upward-and-cashier-opening-t1-receipt.md](2026-12-10-issue682-simple-upward-and-cashier-opening-t1-receipt.md)

## 1. 核心交付内容

1. **历史合同接管完整进入项目经营账与自动启账（`#665` / `#666` / `#667` / `#668` / `#669`）**：
   - 项目同时具备有效施工企业与覆盖至未来的连续参与公司区间时，自动写入最早合法 `operatingLedgerEffectiveDate`（严格遵守 `Project_reject_initial_operating_ledger` 与 `Project_activate_operating_ledger` 触发器）。
   - 历史合同接管复核归档即时进入项目经营账（合同承诺、期初结算、期初已付/预付余额）；接管前 `historicalPaid` 严格仅核销期初应付（`payable_decrease`），超付留存 `historical_advance` 不提前入成本，**绝不产生 `*_funds_decrease`、绝不扣减 `availableFunds`**。
   - 项目经营看板升级 V2 指标（有效下游合同额、对上合同额、无固定总价计数、已确认成本/应付/内部应收、全量在执行合同钻取含 0 结算/0 付款与 `isInternalUpward` 独立标签）。
   - 受控幂等补账脚本 `dist/scripts/backfill-historical-takeover-operating-ledger.js`（默认只读 `--dry-run`，显式 `--apply` 按项目原子事务执行 + `AuditLog` + `compareProject` 强制 0 差异断言）。
2. **修复 `#682`（方案 A：零迁移对上简易历史合同归档）与恢复出纳（`finance_staff`）历史合同期初填报**：
   - 对上简易历史合同归档落 `signingSubjectType='our_company'` + 4 项 `affiliate*=null` + `companyEntity*Snapshot` + `draftData.{historicalTakeover:true, relationship:'upward', historicalUpwardAuthority}`，完全不触碰线上加密封装的对上迁移闭合对象（`jg_require_contract_direct_upward_source_v2` 指纹 `3faea1289aa76b8b1ffae704ae895f9c8bf4ede2ffb2fd257f7927f9e649f4b6` 保持完整）；全链路适配器、总包敞口与 4 处对外付款提交入口同步完成对上隔离阻断。
   - 仅在 `packages/shared-domain/src/permissions.ts:221` 将 `contract.takeover.finance_facts.confirm` 扩展为 `["finance_staff", "finance_accountant", "finance_director"]`（保留 `finance_facts.edit` 仅限会计/财务主管，守住 `#617` 钱账边界），并同步恢复 `loadFinanceReviewers` 对会计与出纳的去重短信提醒；梁昆艳（`finance_staff`）无需修改生产账号即刻恢复 `/历史合同接管` 期初填报、首页待办与短信提醒。

## 2. 备份、回滚点、发版切流与生产运维修复

| 节点 | 时间（CST） | 核验记录 |
| --- | --- | --- |
| 发版前全量备份（`91f8a7512`） | 14:58 | `backup ok: 20261210-145810`（`db` 1015K + `files` 78K，03:00 成都 COS 异机库备 `jiangkong-20261210-030001.dump` 有效） |
| 第一次切流（`91f8a7512`） | 15:00:45 – 15:00:49 | 停机 **4 秒**，回滚快照 `/srv/jiangkong/apps/.rollback-20261210-pre-91f8a7512/{api,web-admin}` |
| 补账前全量备份 | 15:10 | `backup ok: 20261210-151027`（`db` 1015K + `files` 78K） |
| 补齐工作完成履约 witness 绑定（方案 A） | 15:16 | 备份 `/etc/jiangkong/api.env.bak-20261210-pre-witness`；生成 32 字节随机 `CONTRACT_WORK_COMPLETION_WITNESS_KEY`（未打印/落日志）并写入 `public.jg_contract_work_completion_witness` 单例（`row_count=1, key_bytes=32, db_match=t, role_match=t, runtime_select=f`），解除 `OperatingSourceReplayService.compareProject/replayProject` 的 `PG 42501` 阻塞 |
| 二次发版前备份（`9609ee880`） | 16:29 | `backup ok: 20261210-162947`（`db` 1.1M + `files` 78K） |
| 二次切流（`9609ee880` = `91f8a7512` + `cf80ad0ec`） | 16:34:35 – 16:34:39 | 停机 **4 秒**，SHA-256 校验一致，回滚快照 `/srv/jiangkong/apps/.rollback-20261210-pre-issue682/{api,web-admin}`，新前端入口 `assets/index-toQpPitq.js` + `assets/ProjectOperatingOverviewPage-Djj1xDIy.js` + `assets/ContractTakeoverPage-CUnRcMHW.js` 均返回 `200` |
| `JGXM-004` 1 笔误录合同原样纠偏 | 16:35 | 补账 Q6 红线拦截 `YNHF(海口产业园)[雄程】-材-2026-003`（¥29,150，甲方 `云南惠丰工程建设有限公司` → 乙方我方参与公司 `云南雄程商贸有限公司`）；获所有者方案 1 授权后，单事务原样转为 `#682` 方案 A 规范对上合同并记录审计 `contract_takeover.reclassify_to_upward`（同时提前向业务方预警 `JGXM-001` 2 笔 `pending_finance` 同类待审合同合计 ¥1,301.19 万） |
| 时区修复前全量备份与方案 T1 | 16:50 – 16:51 | `backup ok: 20261210-165053`（`db` 1.1M + `files` 78K）；线上实查发现 `/etc/postgresql/16/main/postgresql.conf` 原 `timezone='Asia/Shanghai'` 导致 PL/pgSQL `DEFAULT CURRENT_TIMESTAMP` 写入 `OperatingFact.createdAt` 比 Prisma UTC 晚 8 小时；新增 `/etc/postgresql/16/main/conf.d/99-jiangkong-timezone.conf`（`timezone='UTC'`，保留 `log_timezone='Asia/Shanghai'`）并重载 PostgreSQL + 重启 `jiangkong-api`；获所有者方案 T1 授权，单事务将当日 29 条 `OperatingFact` 与 54 条 `OperatingImpactEntry` 的 `createdAt` 校正 `-8 hours`（CST→UTC，零业务金额/日期改动），事务内立即恢复 `OperatingFact_append_only` 与 `OperatingImpactEntry_append_only`（核验 `tgenabled='O'`）并记录审计 `operating_ledger.timezone_created_at_correction` |

## 3. 线上 6/6 项目实时大屏与 `compareProject` 核验结果（全部 0 差异）

实测调用线上 `ProjectService.getOperatingFundsOverview` 与 `OperatingSourceReplayService.compareProject`（2026-12-10 16:51 CST，零延迟即时可见）：

| 项目编号 | 启用日 | `compareProject` | 经营事实 | 下游有效合同额 | 对上合同额 | 下游累计结算 | 已确认项目成本 | 待付应付 | 可用资金 | 说明 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `JGXM-001` | `2026-10-16` | `6/6`（**0 diffs**） | `6` | `¥2,888,950.29` | `¥0.00` | `¥2,731,452.08` | `¥2,731,452.08` | `¥374,597.08` | `¥0.00` | 2 份表外分包（`2025(分)-001` 未付 ¥230,175.88，`2025(分)-002` 未付 ¥144,421.20），0 现金扣减 |
| `JGXM-002` | `2026-10-16` | `8/8`（**0 diffs**） | `8` | `¥0.00` | `¥0.00` | — | `¥14,921.70` | `¥4,384.00` | `¥0.00` | 5 笔已审报销（含 3 笔公共现金实付 ¥10,537.70 + 2 笔待付 ¥4,384.00） |
| `JGXM-003` | `2026-10-16` | `1/1`（**0 diffs**） | `1` | `¥0.00` | `¥0.00` | — | `¥2,000.00` | `¥2,000.00` | `¥0.00` | 1 笔待付报销 ¥2,000.00 |
| `JGXM-004` | `2026-10-16` | `12/12`（**0 diffs**） | `12` | `¥46,060.00` | `¥29,150.00` | `¥46,060.00` | `¥48,458.00` | `¥2,398.00` | `¥0.00` | 2 份表外下游（瑞祥建材 ¥31,060 + 梓檀琳 ¥15,000，已结清未付 ¥0）+ 1 份对上内部往来（`[雄程]-材-2026-003` ¥29,150 结清且排除下游成本）+ 3 笔待付报销 ¥2,398.00 |
| `JGXM-005` | `2026-10-16` | `0/0`（**0 diffs**） | `0` | `¥0.00` | `¥0.00` | — | `¥0.00` | `¥0.00` | `¥0.00` | 经营账自动启用就绪 |
| `JGXM-006` | `2026-10-16` | `2/2`（**0 diffs**） | `2` | `¥0.00` | `¥0.00` | — | `¥430.19` | `¥430.19` | `¥0.00` | 2 笔待付报销 ¥430.19 |

- **红线核验**：全库 `Unbound_downstream_takeover_party_b = 0`、`OwnCompany_as_BusinessParty = 0`、`future_facts = 0`、`visible_facts = 29`、`visible_impacts = 54`、`OperatingFact_append_only = O`、`OperatingImpactEntry_append_only = O`、二次 `--dry-run` 全量 6/6 幂等无残余项。

## 4. 最终健康体检

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **探针与日志**：`/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；`GET http://127.0.0.1:3000/health` -> `200`；`https://jgzg.site/` -> `200`；受控 API 未鉴权均返回 `401`；`journalctl -u jiangkong-api --since "2026-12-10 16:50:54" -p warning` -> `-- No entries --`（0 警告/0 错误）。
- **主机与数据库水位**：可用内存 `2.5Gi`（已用 `1.1Gi / 3.6Gi`）、根分区占用 `34%`（剩余 `38G / 59G`）；PostgreSQL `timezone = UTC`、`log_timezone = Asia/Shanghai`；迁移基线 `380 / 380 / 0`。
