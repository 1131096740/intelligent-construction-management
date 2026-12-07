# 2026-12-07 预发/生产升级核对清单（`5cb42196b` / 356 迁移 → `7d55ab53f` / 359 迁移）

> **说明**：本文档仅为预发演练与生产窗口的只读核对清单，**不构成生产部署或生产库写入授权**。正式生产执行须另行获得所有者明确批准。

## 1. 候选基线与纳入 PR 清单

- **当前线上基线**：`5cb42196bcad932888993471f2bf0ccef8fd9019`（`_prisma_migrations` = **356** 条）
- **目标候选基线**：`7d55ab53f365930dd424746bbeba282138bfa404`（`_prisma_migrations` = **359** 条）
- **托管 CI 证据**：`main`（`7d55ab53f`）CI Run `47740409574` 中全部 3 组 PostgreSQL 16 实库门禁（重放 359 条迁移）、质量门禁与 6 组单元分片全部通过；`Build and smoke` 中因 `#470` 引入的 4 个清单行号偏移已随本清单 PR 同步修正（合入 `main` 后以新一轮 `main` 全量 13/13 全绿 SHA 作为最终发布候选）。
- **增量 PR（共 8 个代码 PR + 1 个进度文档 PR）**：
  - `#463`：记录 `5cb42196b`（356 迁移）生产上线回执并归档历史进度。
  - `#462`：迁移 `#357`（`deputy_general_manager` 岗位 + `material_director` 更名「物资部主管」）与 `#358`（POL-4 未提交草稿受控删除 4 个 `SECURITY DEFINER` 函数 + 触发器放行开关）。
  - `#464`：`#457` 阶段 1 + `#459` 阶段 1（7 条全局发票写路由 + 3 条 V1 合同清单过渡写路由收口 `410 Gone`，全局发票页转只读，`change-eligibility` 恒返 `eligible: false`）。
  - `#465` + `#468`：`#459` 阶段 2A（`ContractSignedChange` 有效金额对齐 `contract-read` 台账/导出；`/archives` 与归档包纳入已复核 `signed_change_appendix`；仅在 PG `42883` 时兼容 `db push` 夹具、对 `42501` 继续 fail-closed）。
  - `#466`：审批留存单 PDF 在线预览（`GET /approval-forms/:businessType/:businessId/preview`）、带水印留存下载（`POST /approval-forms/:businessType/:businessId/retained-download`）与结构化审批摘要重构。
  - `#467`：`#459` 阶段 2B（直付合同上限全覆盖已复核增减额；新增 `ContractSignedChangeOperatingSourceAdapter` 接入经营总账与合同关系台账按 cutoff 汇总）。
  - `#469`：迁移 `#359`（资金执行案件默认三方独立并签：`财务主管` + `副总经理` + `董事长/总经理` 或签，保留旧 2 节点串行历史实例）。
  - `#470`：`#459` 阶段 3（Phase-3 在线 Word 补充协议支持增项/减项/金额不变，双方盖章归档确认后事务内自动收敛到原合同 `ContractSignedChange`，防止跨台账重复计入）。

## 2. 增量数据库迁移清单（356 → 359，共 3 条，全部向前兼容、无 DROP）

| 序号 | 迁移目录 | 核心变更 | 生产前置与权限注意点 |
| --- | --- | --- | --- |
| `#357` | `20261207000000_deputy_general_manager_position` | 幂等写入 `Position(key='deputy_general_manager', name='副总经理')`；将 `material_director` 名称对齐为「物资部主管」 | 幂等 `ON CONFLICT DO NOTHING`，无锁表风险 |
| `#358` | `20261207010000_pol_unsubmitted_draft_deletion` | 更新 8 个不可变触发器函数以仅在事务内 `app.jg_pristine_draft_delete='1'` 且未提交草稿时允许删除；新增 4 个 `SECURITY DEFINER` 受控删草稿函数并 `REVOKE ALL FROM PUBLIC` | **关键核验项**：若生产 API 连接使用独立非 owner 运行角色（如 `jiangkong_app`），上线窗口须由 DB owner 核查并按需对 4 个 `public.jg_delete_unsubmitted_*` 函数授予最小 `EXECUTE` 权限；若 API 直接以 owner 运行则天然可执行 |
| `#359` | `20261207100000_fund_execution_default_parallel` | 新增 `fund_execution_parallel_approval_valid` / `fund_execution_parallel_approval_transition_valid`，扩展 `guard_fund_execution_approval_instance_freeze_immutable()` 与 `assert_fund_execution_case_contract(text)` 以兼容三方独立并签与旧 2 节点串行 | 仅放行结构合法的新三方并签实例，不改写存量在途/已终态资金执行实例；已通过 CI 3 组 PG16 实库全量重放 |

## 3. 上线前只读前置核验（不改生产）

1. **备份与回滚基线**：
   - 执行全库备份（复用 `scripts/ops/run-production-db-backup.sh` / `/usr/local/bin/jiangkong-backup`）并核验 dump 校验和与异地上传状态。
   - 记录当前运行目录与旧回滚目录（参考 `5cb42196b` 窗口做法，保留 `/srv/jiangkong/apps/.rollback-<日期>-pre-7d55ab53f/`）。
2. **只读核查数据库现状**：
   - 核验 `_prisma_migrations` 当前恰好为 `356` 条、0 条 failed/rolled_back。
   - 核验生产 API 数据库连接角色（`SELECT current_user, usesuper FROM pg_user WHERE usename = current_user;`）与 `public` schema owner 是否一致，决定 `#358` 四个受控删草稿函数是否需要额外 `GRANT EXECUTE`。
   - 核查在途 `FundExecutionCase` 审批实例数量（确认旧 2 节点实例在 `#359` 应用后仍可正常审批/退回）以及历史 `ContractVersion(versionNo >= 2)` 未生效草稿是否为 0（确保 `#464` 下线 V1 清单过渡写路由无在途中断）。
   - 核查近期线上路由访问日志（`scripts/ops/inspect-production-route-hits.mjs`），确认已退场为 `410 Gone` 的 7 条全局发票写路由与 3 条 V1 合同清单过渡写路由无意外外部调用。
3. **预发 / 副本演练（推荐）**：
   - 在隔离副本库执行 `356 → 359` 向前迁移（复用 `scripts/ops/rehearse-release-database.sh` / `db-restore-drill.sh`），核验 3 条迁移一次通过、无 trigger/ACL 报错。

## 4. 窗口执行顺序（获准后按序执行）

1. 冻结入口 / 创建本轮备份快照并保存回滚目录快照。
2. 部署前执行 `prisma migrate deploy`（应用 `#357`、`#358`、`#359`），核验 `_prisma_migrations` 变为 **359** 条且 `finished_at IS NOT NULL AND rolled_back_at IS NULL`。
3. 如第 3 节确认生产 API 使用独立非 owner 运行角色，由 DB owner 执行最小 `GRANT EXECUTE`：
   - `public.jg_delete_unsubmitted_fund_execution_draft(TEXT, TEXT, INTEGER)`
   - `public.jg_delete_unsubmitted_clearing_event_draft(TEXT, TEXT, INTEGER)`
   - `public.jg_delete_unsubmitted_reserve_entry_draft(TEXT, TEXT, INTEGER)`
   - `public.jg_delete_unsubmitted_dispute_entry_draft(TEXT, TEXT, INTEGER)`
4. 切换 `api` 与 `web-admin` 运行目录至 `7d55ab53f` 产物，重启 `jiangkong-api` 并重载 `nginx`。

## 5. 上线后冒烟与业务验收清单

- **基础健康**：
  - `jiangkong-api` / `nginx` / `postgresql` 均为 `active`。
  - `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`GET /health` 返回 `{"status":"ok","service":"jiangkong-api"}`。
- **新路由与退场路由边界（未鉴权/鉴权）**：
  - `GET /approval-forms/:businessType/:businessId/preview` 与 `POST /approval-forms/:businessType/:businessId/retained-download` 未鉴权返回 `401`，授权角色可正常在线预览 PDF 并生成水印留存下载与审计日志。
  - 已退场写路由（`InvoiceLedgerController` 7 条全局发票写路由、`ContractBillTransitionController` 3 条写路由）在鉴权后返回 `410 Gone`；`GET /contracts/:contractVersionId/change-eligibility` 恒返回 `eligible: false`。
- **核心业务回归（真实岗位抽检）**：
  1. **岗位配置（`#357`）**：组织岗位中可见「副总经理（`deputy_general_manager`）」，且「物资部主管」名称已同步；按业务需要配置副总经理对应人员。
  2. **未提交草稿受控删除（`#358`）**：新建一条未提交资金执行/清算/必要支出/争议草稿并删除，确认删除成功且写入 `AuditLog`；已提交记录不可删除。
  3. **资金执行三方独立并签（`#359`）**：新建资金执行案件提交审批，核验审批单同时出现「财务主管」「副总经理」「董事长/总经理」三个独立并签任务，三方全部通过后才流转完成；任一历史 2 节点实例仍可正常展示与处理。
  4. **合同补充协议统一收敛（`#459` 全 3 阶段）**：
     - 既有已复核 `ContractSignedChange` 在合同详情、台账列表、导出、归档中心 `/archives`、经营总账与合同关系台账金额一致。
     - 发起一份在线 Word 补充协议（增项/减项/金额不变），确认审批→用印→双方盖章归档确认后自动沉淀到原合同 `ContractSignedChange` 且跨台账无重复计入。
- **回滚策略**：
  - 若应用层发现阻断问题且无新业务依赖 `#357-#359` 新写入：切回 `.rollback-<日期>-pre-7d55ab53f/` 代码并重启服务（`#357-#359` 均向前兼容旧运行代码）；如已产生新写入或需数据级回滚，必须停止写入口后用部署前快照整库恢复，严禁手工删迁移记录。
