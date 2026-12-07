# 2026-12-07 预发/生产升级核对清单（`5cb42196b` / 356 迁移 → `60c3cad7e` / 360 迁移）

> **说明**：本文档仅为预发演练与生产窗口的只读核对清单，**不构成生产部署或生产库写入授权**。正式生产执行须另行获得所有者明确批准。

## 1. 候选基线与纳入 PR 清单

- **当前线上基线**：`5cb42196bcad932888993471f2bf0ccef8fd9019`（`_prisma_migrations` = **356** 条）
- **目标候选基线**：`13039df14`（含 `#491` 360 迁移基线及并发前端 UI PR `#490`/`#492`，合入本清单 PR `#493` 后以最新 `main` 13/13 全绿 SHA 为最终上线候选）
- **托管 CI 证据**：
  - PR `#491`（含全部 360 条迁移）全量 CI Run `47752577008`：**13/13 全绿**（含 3 组 PostgreSQL 16 实库门禁、全量发布清单自检与 P0 浏览器冒烟）。
  - `main`（`60c3cad7e`）推送 CI Run `47754712867`（终态核验见 PR 说明与最新 `main` CI）。
- **核心增量 PR**：
  - `#463` / `#480`：`5cb42196b` 生产上线回执归档与发布清单同步。
  - `#462`：迁移 `#357`（`deputy_general_manager` 岗位 + `material_director` 更名「物资部主管」）与 `#358`（POL-4 未提交草稿受控删除 4 个 `SECURITY DEFINER` 函数 + 触发器放行开关）。
  - `#464`：`#457` 阶段 1 + `#459` 阶段 1（7 条全局发票写路由 + 3 条 V1 合同清单过渡写路由收口 `410 Gone`，全局发票页转只读，`change-eligibility` 恒返 `eligible: false`）。
  - `#465` / `#468` / `#467` / `#470`：`#459` 合同补充协议统一收敛 3 阶段全部交付并关闭（详情/台账/导出金额对齐、`/archives` 归档包补齐、`ContractSignedChangeOperatingSourceAdapter` 接入、Phase-3 在线 Word 增项/减项/不变与归档自动收敛）。
  - `#466`：审批留存单 PDF 在线预览（`GET /approval-forms/:businessType/:businessId/preview`）、带水印留存下载（`POST /approval-forms/:businessType/:businessId/retained-download`）与结构化审批摘要重构。
  - `#469`：迁移 `#359`（资金执行案件默认三方独立并签：`财务主管` + `副总经理` + `董事长/总经理` 或签，保留旧 2 节点串行历史实例）。
  - `#483` + `#489`：`#458` 阶段 1（1A + 1B，0 迁移）：简版新合同与历史接管全面停写占位 `PaymentTermsStage`；结算类合同无阶段时按 100% 兜底；通用直付合同统一收敛为 `other` 原生走 `text_agreement_v1`。
  - `#491`：`#458` 阶段 3 + 迁移 `#360`（新增可空列 `ContractVersion.paymentAgreementText`、触发器安全事务回填、全写入双写与读取优先新列，不触碰任何 PG 密码学闭环或外键）。
  - 前端 P0/体验修复并行合入：`#479`、`#481`、`#484`、`#485`、`#486`、`#488`（样式 token、金额/北京时间合规、壳层抽屉/断点、`/付款工作台/新建` 重定向、台账列宽与移动端溢出修复）。

## 2. 增量数据库迁移清单（356 → 360，共 4 条，全部向前兼容、无 DROP）

| 序号 | 迁移目录 | 核心变更 | 生产前置与权限注意点 |
| --- | --- | --- | --- |
| `#357` | `20261207000000_deputy_general_manager_position` | 幂等写入 `Position(key='deputy_general_manager', name='副总经理')`；将 `material_director` 名称对齐为「物资部主管」 | 幂等 `ON CONFLICT DO NOTHING`，无锁表风险 |
| `#358` | `20261207010000_pol_unsubmitted_draft_deletion` | 更新 8 个不可变触发器函数以仅在事务内 `app.jg_pristine_draft_delete='1'` 且未提交草稿时允许删除；新增 4 个 `SECURITY DEFINER` 受控删草稿函数并 `REVOKE ALL FROM PUBLIC` | **关键核验项**：若生产 API 使用独立非 owner 运行角色（由只读盘点脚本 `rollout358NeedsExecuteGrants` 字段直接给出），上线窗口须由 DB owner 对 4 个 `public.jg_delete_unsubmitted_*` 函数授予最小 `EXECUTE` 权限 |
| `#359` | `20261207100000_fund_execution_default_parallel` | 新增 `fund_execution_parallel_approval_valid` / `fund_execution_parallel_approval_transition_valid`，扩展 `guard_fund_execution_approval_instance_freeze_immutable()` 与 `assert_fund_execution_case_contract(text)` | 仅放行结构合法的新三方并签实例，不改写存量在途/已终态资金执行实例；已通过 CI 3 组 PG16 实库全量重放 |
| `#360` | `20261207120000_contract_version_payment_agreement_text` | 新增可空列 `"ContractVersion"."paymentAgreementText"`；单事务内快照并临时禁用 `ContractVersion` 非内部启用触发器、按最新生效版（或最高版本）`PaymentTermsVersion."originalText"` 幂等回填、再逐一恢复原 `tgenabled` 模式（`O`/`A`/`R`） | 迁移以 DB owner 身份执行；迁移后须复核 `ContractVersion` 0 个被禁用（`tgenabled='D'`）的非内部触发器且 0 条非空 `originalText` 未回填 |

## 3. 上线前只读前置核验（2026-12-07 13:39:05+08 已在 `jgzg-prod` 完成只读核验，零生产写入）

> **只读核验实测结果（`SET default_transaction_read_only = on; BEGIN TRANSACTION READ ONLY; ... ROLLBACK;`）**：
> - **服务健康**：`jgzg-prod`（`VM-0-6-ubuntu`）`jiangkong-api` / `nginx` / `postgresql` 均为 `active`，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`。
> - **迁移状态**：`appliedMigrations = 356`，`incompleteOrRolledBackMigrations = 0`。
> - **关键权限发现（`#358` 必做）**：生产 API 运行角色为 **`jiangkong_runtime`**（非 owner），数据库 owner 为 **`jiangkong`**（`publicSchemaOwner = pg_database_owner`）：
>   - `jiangkong_runtime` 对 `public."ContractVersion"` 持有**表级** `SELECT/INSERT/UPDATE/DELETE`，因此迁移 **`#360`** 新增 `"paymentAgreementText"` 列无需额外授权；
>   - 迁移 **`#358`** 新增的 4 个 `SECURITY DEFINER` 函数执行了 `REVOKE ALL FROM PUBLIC`，**上线窗口必须由 `jiangkong` 对 `jiangkong_runtime` 执行第 4 节第 3 步的最小 `GRANT EXECUTE`**，否则未提交草稿删除将报 `42501`。
> - **在途业务与数据量**：`inFlightFundExecutionCases = 0`（`#359`）、`inFlightV1ContractChangeDrafts = 0`（`#459`）、`contractVersionsWithNonBlankTermsText = 9`（`#360` 仅需回填 9 行）；Nginx 访问日志对 10 条已退场写路由命中数为 **`0`**。
> - **`#457` 阶段 2 实测判定**：`GLOBAL_INVOICE_UNUSED`（全局发票主表 0 行、5 张子表全部 0 行、7 类全局发票审计日志 0 行 → 满足方案 3A 永久只读封存收口条件）。
> - **`#458` 阶段 0 实测判定**：`PAYMENT_TERMS_STAGE_READY_FOR_STAGE2`（活跃非占位多阶段合同 0 条、近 90 天及在途旧阶段/预付/旧结算单全部 0 条、多 `PaymentTermsVersion` 冲突 0 条 → 满足阶段 2 旧阶段引擎瘦身前置条件）。

1. **备份与回滚基线**：
   - 执行全库备份（复用 `scripts/ops/run-production-db-backup.sh` / `/usr/local/bin/jiangkong-backup`）并核验 dump 校验和与异地上传状态。
   - 保留本轮回滚运行目录快照（`/srv/jiangkong/apps/.rollback-<日期>-pre-360/`）。
2. **一键只读盘点复用命令（供上线窗口前后复核）**：
   - 使用只读数据库连接运行：
     ```bash
     DATABASE_URL="<readonly-url>" node scripts/ops/check-retired-domain-usage.mjs --receipt /tmp/retired-domain-audit.json
     ```
   - 核验输出回执：
     - `rollout356To360Preflight.appliedMigrations === 356` 且 `incompleteOrRolledBackMigrations === 0`；
     - `verdicts.rollout358NeedsExecuteGrants`（判定是否需执行第 4 节第 3 步最小 `EXECUTE` 授权）；
     - `rollout356To360Preflight.inFlightFundExecutionCases`（`#359` 在途旧实例数）与 `inFlightV1ContractChangeDrafts`（`#459` 未生效 V1 变更草稿数）；
     - `verdicts.issue457Verdict`（`#457` 阶段 2 全局发票历史数据盘点，决定永久只读封存 3A 收口）；
     - `verdicts.issue458Stage2Verdict`（`#458` 阶段 0 盘点，决定后续是否进入 `#458` 阶段 2 旧阶段分支清理）。
   - 同步运行路由访问观测（`scripts/ops/inspect-production-route-hits.mjs`），确认已退场为 `410 Gone` 的 7 条全局发票写路由与 3 条 V1 合同清单过渡写路由无意外外部调用。
3. **预发 / 副本演练（推荐）**：
   - 在隔离副本库执行 `356 → 360` 向前迁移（复用 `scripts/ops/rehearse-release-database.sh` / `db-restore-drill.sh`），迁移后再次运行 `check-retired-domain-usage.mjs`，核验 `post360Verification.columnPresent === true`、`unbackfilledNonBlankCount === 0`、`disabledContractVersionTriggers === 0`。

## 4. 窗口执行顺序（获准后按序执行）

1. 冻结入口 / 创建本轮备份快照并保存回滚目录快照。
2. 部署前执行 `prisma migrate deploy`（应用 `#357`、`#358`、`#359`、`#360`），核验 `_prisma_migrations` 变为 **360** 条且 `finished_at IS NOT NULL AND rolled_back_at IS NULL`。
3. 如只读盘点 `rollout358NeedsExecuteGrants === true`，由 DB owner 对 API 运行角色执行最小 `GRANT EXECUTE`：
   - `public.jg_delete_unsubmitted_fund_execution_draft(TEXT, TEXT, INTEGER)`
   - `public.jg_delete_unsubmitted_clearing_event_draft(TEXT, TEXT, INTEGER)`
   - `public.jg_delete_unsubmitted_reserve_entry_draft(TEXT, TEXT, INTEGER)`
   - `public.jg_delete_unsubmitted_dispute_entry_draft(TEXT, TEXT, INTEGER)`
4. 运行只读脚本复核 `post360Verification`（`unbackfilledNonBlankCount === 0` 且 `disabledContractVersionTriggers === 0`）。
5. 切换 `api` 与 `web-admin` 运行目录至目标定稿 SHA 产物，重启 `jiangkong-api` 并重载 `nginx`。

## 5. 上线后冒烟与业务验收清单

- **基础健康**：
  - `jiangkong-api` / `nginx` / `postgresql` 均为 `active`。
  - `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`GET /health` 返回 `{"status":"ok","service":"jiangkong-api"}`。
- **新路由与退场路由边界**：
  - `GET /approval-forms/:businessType/:businessId/preview` 与 `POST /approval-forms/:businessType/:businessId/retained-download` 未鉴权返回 `401`，授权角色可正常在线预览 PDF 并生成水印留存下载与审计日志。
  - 已退场写路由（`InvoiceLedgerController` 7 条全局发票写路由、`ContractBillTransitionController` 3 条写路由）在鉴权后返回 `410 Gone`；`GET /contracts/:contractVersionId/change-eligibility` 恒返回 `eligible: false`。
- **核心业务回归（真实岗位抽检）**：
  1. **岗位配置（`#357`）**：组织岗位可见「副总经理（`deputy_general_manager`）」且「物资部主管」已更名。
  2. **未提交草稿受控删除（`#358`）**：新建并删除一条未提交草稿确认成功并写 `AuditLog`；已提交记录不可删除。
  3. **资金执行三方独立并签（`#359`）**：新建资金执行案件提交审批，核验「财务主管」「副总经理」「董事长/总经理」三方独立并签，历史 2 节点实例正常回看与处理。
  4. **合同补充协议收敛（`#459` 全 3 阶段）**：已复核 `ContractSignedChange` 在详情/台账/导出/归档中心/经营总账金额一致；在线 Word 补充协议归档确认后自动沉淀到原合同 `ContractSignedChange` 且不重复计入。
  5. **付款约定收敛（`#458` 阶段 1 + 3 / `#360`）**：新建材料/通用合同及历史接管确认 0 条占位 `PaymentTermsStage`、`ContractVersion.paymentAgreementText` 与付款约定展示一致，通用合同直接走 `text_agreement_v1` 付款。
- **回滚策略**：
  - 若应用层发现阻断问题且无新业务依赖 `#357-#360` 新写入：切回 `.rollback-<日期>-pre-60c3cad7e/` 代码并重启服务（`#357-#360` 均向前兼容旧运行代码）；如已产生新写入或需数据级回滚，必须停止写入口后用部署前快照整库恢复，严禁手工删迁移记录。

## 6. 2026-12-07 14:24 生产执行回执（已完成，实测全绿）

- **执行候选 SHA**：`c7d46fbc7c72c773794bb5b5b0d622beaf866c5d`（`main` 全量 CI Run `47759278930` **13/13 全绿**）。
- **上线前备份**：`sudo /usr/local/bin/jiangkong-backup` → `backup ok: 20261207-141047`（`/srv/backups/jiangkong/db-20261207-141047.sql.gz` + `files-20261207-141047.tar.gz`）。
- **隔离副本演练**：从 `db-20261207-141047.sql.gz` 恢复至临时库 `jiangkong_rehearsal_360`，`prisma migrate deploy`（`#357–#360`）+ 4 条 `GRANT EXECUTE TO jiangkong_runtime` + `check-retired-domain-usage.mjs` 全绿（`appliedMigrations = 360`、`unbackfilledNonBlankCount = 0`、`disabledContractVersionTriggers = 0`、`backfilled_contract_versions = 9`），演练完毕自动删除临时库。
- **生产切换窗口**：`14:24:46+08` 停 API → 应用 `#357–#360` → 授予 `jiangkong_runtime` 4 个 `#358` 函数最小 `EXECUTE` → 复核 `check-retired-domain-usage.mjs`（`appliedMigrations = 360`、`unbackfilledNonBlankCount = 0`、`disabledContractVersionTriggers = 0`、`backfilled_contract_versions = 9`、4/4 `has_function_privilege = true`、`deputy_general_manager = 副总经理`、`material_director = 物资部主管`）→ 原子切换至 `/srv/jiangkong/apps/{api,web-admin}`（旧目录保留在 `/srv/jiangkong/apps/.rollback-20261207-pre-c7d46fbc7/`）→ `14:24:48+08` 启动 API 并重载 Nginx。
- **线上健康与边界冒烟**：`jiangkong-api` / `nginx` / `postgresql` 均为 `active`，`Nest application successfully started` 零报错；`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`GET /health` 返回 `{"status":"ok","service":"jiangkong-api"}`；未鉴权路由 `GET /approval-forms/contract/smoke-id/preview`、`POST /approval-forms/contract/smoke-id/retained-download`、`GET /contract-takeovers/simple`、`POST /global-invoices` 均返回 `401`。
