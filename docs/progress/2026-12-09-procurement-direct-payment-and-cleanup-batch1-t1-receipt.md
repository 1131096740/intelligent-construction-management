# 2026-12-09 T1 验证回执：第一批采购直连付款、移除批次/收货界面、工作台融合与权限/账务修复

- **候选分支与基线**：`feat/procurement-direct-payment-and-cleanup`（基于 `origin/main` `649c5c76b`，推进迁移基线 `376 -> 377`）
- **验证分档**：`T1`（涉及数据库迁移 `#377`、资金/付款/报销状态机、经营账确认成本来源、权限矩阵与审批单 PDF 访问控制）
- **变更范围**：
  1. **数据库迁移 `#377`**（`services/api/prisma/migrations/20261209190000_direct_procurement_payment_and_closure/migration.sql`，SHA-256 `18e0b7359946981de34fe61f650a02b1875fc45baca99b877b61309749e60104`）：
     - `SpotProcurementPayment.actualLines`（JSONB）记录 V2 零星采购直连付款明细；
     - `GeneralProcurement` 新增 `closedAt`、`closedByUserId` 与 `GeneralProcurement_closed_tuple_check` / `GeneralProcurement_request_protocol_check`（允许 V2 状态 `closed`）；
     - `ExpenseClaim` 新增 `spotProcurementId`（FK + 部分索引）、`ExpenseClaim_spot_procurement_guard` 触发器、扩展 `ExpenseClaim_incidental_expense_category_check` / `ExpenseClaim_general_procurement_identity_check` / `ExpenseClaim_cost_bearing_company_check` / `ExpenseClaim_fact_witness_tuple_check` 及 `guard_general_procurement_payment()`（支持 V2 项目/公司日常综合采购直连付款与员工垫付报销、支持 V2 零星采购员工垫付报销、保持 V1 历史综合采购限额兼容）；
     - 同步更新 `jg_validate_reimbursement_exact_cost_source()`（放行直连采购垫付报销精确经营成本核验）与 `SECURITY DEFINER` 触发器 `jg_lock_standalone_expense_assignment_v1()` / `jg_lock_spot_payment_assignment_v1()`（保障受限非超级用户运行角色可安全锁定 `Project.constructionEnterpriseLockedAt`）；
     - 同步更新 377 迁移基线清单（`database-dynamic-gate-manifest.json`、`dynamic-gate-353.cjs`、`local-staged-tail-qualification.cjs`、`run-database-dynamic-gate-local.cjs`、`pol21-cross-domain-acceptance.mjs`）。
  2. **零星材料采购与付款重构（后端 + 前端）**：
     - V2 已审批零星采购直接发起 1 笔或多笔付款审批（`POST /spot-procurements/:procurementId/payments`、`POST /spot-procurements/:procurementId/payment-file-uploads`），支持原采购发起人、物资部主管与同项目物资员发起；取消旧版 3,000 元硬拦截；新增手动办结（`POST /spot-procurements/:procurementId/close`，存在审批中付款或报销时拦截）；
     - 付款审批通过后通过 `SpotProcurementPaymentApprovalOperatingSourceAdapter` 自动计入项目经营账材料确认成本；
     - 新增独立付款维度的发票补传预检（`POST /spot-procurement-payments/:paymentId/invoice-file-uploads`），付款详情页提供简洁「发票资料」页签支持事后补传/下载/作废，不再依赖历史收货单；
     - 融合「零星材料付款工作台」进入「零星采购工作台」双页签（`采购申请` / `付款记录`），合并物资岗导航为单一「零星材料采购」入口，旧链接 `/零星材料付款工作台`、`/收货确认工作台`、`/零星采购收货/:procurementId` 自动重定向；
     - 修复 V2 `entrySnapshots` 空记录提示误导、全角色监管查看权限、全局财务出纳实付及公共现金/公司账户分流、删除草稿 404 跳转与待办预计金额展示。
  3. **综合采购与报销直连重构（后端 + 前端）**：
     - V2 已审批综合采购（含项目采购与公司日常 `projectId: null`）支持综合部主管/综合员/原发起人直接发起对公付款审批，并支持员工本人垫付报销直接关联已审批的综合采购单或零星采购单（`GET /expense-claims/selectable-procurements`）；
     - 综合采购直连付款与关联综合采购单的员工垫付报销均保留 `副总经理` 并联审批节点（项目 5 岗并联、公司日常 4 岗并联），并修复 `me.service.ts` 待办可见性与审批提醒；
     - 新增 V2 综合采购手动办结（`POST /general-procurements/:id/close`）、补齐财务岗对综合采购台账/详情及正式审批单 PDF 的只读权限与 V2 明细行渲染；
     - 移除综合采购与零星采购详情页的「实际采购批次」面板及综合采购归档下载冗余密码弹窗，修复综合采购导出兜底文件名字符串拼接缺陷。
- **本地单测、类型、UI 与清单核验**：
  - `packages/shared-domain` Vitest：**305/305 通过**；
  - `services/api` `typecheck`、`lint`、`build`：**全部通过**；
  - `services/api` 受影响领域 Jest 回归（`spot-procurement`、`general-procurement`、`expense-claim`、`operating-ledger`、`funds-workbench`、`file`、`approval`、`me`，含新增 `spot-procurement-direct-v2.service.spec.ts` 与 `general-procurement-direct-v2.service.spec.ts`）：**119/119 活跃套件通过（2,084/2,084 活跃用例通过，5 个 PG 专测套件按预期跳过）**；
  - `apps/web-admin` `vue-tsc --noEmit`、`eslint`、`check:ui`、`vite build`：**全部通过**；
  - `apps/web-admin` 全量 Vitest（含新增 `general-procurement-direct-v2.test.ts`）：**243/243 套件通过（1,965/1,965 用例通过）**；
  - `pnpm check:migration-baseline`、`pnpm check:business-language`、`pnpm test:ci-orchestration`（**266/266 通过**）、`pnpm inspect:release-manifests`（**869 routes / 767 wrappers / 437 actions / 0 blockers / POL-21 15/15 / POL-23 ready**）：**全部通过**。
- **真实隔离 PostgreSQL 16 验证**：
  - 环境：本机一次性 `postgres:16` 容器（`imageId: sha256:ce8115080264...`，仅监听 `127.0.0.1`，runId `bdc6647b-b0ae-4535-b154-35441f5c2624`），完整应用 `schema.prisma` + 上游约束/触发器 + 迁移 `#377` 全量 SQL，并以受限非超级用户角色 `jiangkong_runtime`（显式撤销 `Project.constructionEnterpriseLockedAt` 的 `UPDATE` 权限）执行全部真实事务；
  - 结果：**10/10 真实数据库断言通过**（耗时 `4,155 ms`）：
    1. 迁移 `#377` 全量无错应用；
    2. 受限角色 `jiangkong_runtime` 直接 `UPDATE Project.constructionEnterpriseLockedAt` 被拒绝（`permission denied`）；
    3. V2 零星采购直连付款 `¥15,000`（突破旧 3,000 元硬拦截）+ `actualLines` JSONB 落库 + 审批通过由 `SECURITY DEFINER` 触发器安全锁定项目施工企业 + 无收货单直接挂接发票；
    4. V2 公司日常综合采购（`projectId = NULL`）直连 `incidental_expense` 免见证人通过，无关联非项目零星支出仍被 `ExpenseClaim_fact_witness_tuple_check` 拦截，综合采购办结元组校验与办结后禁止新增请款生效；
    5. V2 项目综合采购员工垫付报销审批通过时由 `SECURITY DEFINER` 触发器锁定施工企业，且真实 `OperatingFact_reimbursement_exact_source` 与 `OperatingFact_reimbursement_exact_impacts` 触发器通过；
    6. V2 零星采购员工垫付报销（`spotProcurementId`）与综合采购互斥校验、办结后禁止新增报销生效；
    7. V1 历史综合采购归档请款与超额拦截兼容保持不变；
  - 资源清理：`docker rm --force --volumes` 已清除本次容器与匿名卷（`containerGone=true`, `volumeGone=true`），`docker ps -a` 无残留。
- **未覆盖边界**：
  - 第二批改造（费用与报销「方案 A」三类整合、取消独立「其他项目付款」菜单、全员发起无合同直接付款与手机端单屏重构）以及第三批体验增强（记住个人银行卡、再报一笔、待付款受控作废退回、彻底清理历史后端接口）不在本批范围，待第一批上线验证后再推进；
  - 本回执覆盖本地单测、清单门禁与隔离 PG16 受限角色真实事务验证；云端 GitHub CI 全量门禁与腾讯云生产 `jgzg-prod` 上线验证待所有者确认后执行。
