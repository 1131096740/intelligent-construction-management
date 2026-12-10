# 2026-12-11 T1 验证回执：一般/零星采购合并报销 + 费用报销同收款人合并实付（Epic #707）

- **关联需求与候选基线**：
  - GitHub Epic / Issues：`#707`（子项 `#708` 一阶段数据库与后端核心、`#709` 一阶段前端工作台、`#710` 二阶段合并实付数据库与后端闭环、`#711` 二阶段合并实付前端工作台）
  - 开发分支：`feat/707-merged-procurement-and-batch-payment`（基于最新 `origin/main` `8bea310e8` 变基，已包含 `#704` 迁移 `#387`）
  - 候选代码提交：`75911f86566fae0da4d1a2afef668c5e1c8a091f`
  - 变更分档：**T1（资金与不可逆）**（`验证分档: T1`，`node scripts/verify-verification-tier.mjs --declare T1` 自动计算 `T1 ✓`）
  - 新增数据库迁移：
    - `#388` `services/api/prisma/migrations/20261211120000_expense_claim_merged_procurement_links/migration.sql`（SHA-256：`a8e4766d0ad61975ba3143866eb241dfe14b8ea7d45f2d0faef00c667b06dde3`）
    - `#389` `services/api/prisma/migrations/20261211130000_expense_claim_payment_batches/migration.sql`（SHA-256：`ae3a6eb4fabc09daba2ea23e4cdd1739fdba27964e9b1ecd789a077da0280fa3`）
  - 治理基线同步：5 处动态迁移门禁文件已同步至 `389` 条迁移 / `47` 组 CI 可执行分组；`business-zeroing-policy.cjs`（`171 -> 173` 张受保护业务表）；`file-business-binding.ts`（`113 -> 114` 处非回单文件绑定）；`runtime-role-function-contract.cjs`（禁止运行时/备份角色访问 `public.jg_expense_public_cash_batch_witness`）。

- **核心交付摘要**：
  1. **一阶段（`#708` + `#709`）一般采购 / 零星采购合并报销闭环**：
     - 数据模型与迁移 `#388`：新增 `ExpenseClaimProcurementLink` 单一事实表及 `ExpenseClaim.linkedProcurementKind`，先行重装锁定触发器后回填历史关联并清理旧列，确保 `ExpenseClaim.generalProcurementId` 仅归属「零星费用」直付；对 `jiangkong_runtime` 仅授予 `SELECT, INSERT, UPDATE`（无 `DELETE`），对 `jiangkong_backup_reader` 仅授予 `SELECT`。
     - 业务规则与防错：强制同项目/同公司日常、同类型采购合并；双向直接付款互斥（覆盖一般采购及零星采购 V1/V2，保留 V1 历史占位豁免与 `updateRealFormDraft` 守卫）；完整维护占用与释放状态机（撤回/退回草稿保留占用，草稿移除软释放，未提交草稿删除/废弃/终审驳回/作废自动释放）；综合部代报仅限在职员工且综合部员工仅可只读查看零星采购；双命中自审校验生效；审批通过后自动闭环 4 类采购变体，一般采购 V1 同步递增 `revision + 1`，零星采购 V1 占位作废，项目经营账与导出严格防重记。
     - 前端工作台（`#709`）：补齐报销发起/编辑、代报人员选择、一般采购与零星采购只读关联标签及草稿关联调整交互。
  2. **二阶段（`#710` + `#711`）费用报销同收款人合并实付闭环（含 `#704` 期初余额核销对齐）**：
     - 数据模型与迁移 `#389`：新增只追加防篡改总单表 `ExpenseClaimPaymentBatch`（限制 2～50 笔、总金额 > 0、联合索引与只读触发器），扩展 `ExpenseClaimPaymentExecution.paymentBatchId` 并以 `CHECK (num_nonnulls("voucherFileId", "paymentBatchId") = 1)` 保证单笔与合并凭证互斥；完整实施全表双向独占文件防撞与公共现金见证表 `jg_expense_public_cash_batch_witness` + `SECURITY DEFINER` 受控写入过程 `jg_record_expense_public_cash_batch_voucher`。
     - 业务与资金不变式：严格同收款人规则（校验 `user:` / `custom:` / `external:` 手机号与银行卡冲突）及收款账号/户名不一致 400 硬阻断；角色分离（出纳负责公司户，综合部主管负责公共现金，财务主管禁止直接执行）；单事务原子链路分摊与顺序确认，完整支持 `#704` `openingTreatment`（`included_in_opening` 与 `not_included`）；保障项目经营账防重、归档包同凭证去重、下载严格鉴权隔离、异步终付汇总 PDF 生成及既有单笔退款通道完全兼容。
     - 前端工作台（`#711`）：在资金/付款工作台落地费用报销同收款人合并实付页面与分摊校验组件，统一复用 `#704` 期初核销表单。

- **Gate 1 & Gate 2 全量验证结果（候选提交 `75911f86566fae0da4d1a2afef668c5e1c8a091f`）**：
  - **门禁与静态检查**：
    - `pnpm check:migration-baseline`：**PASS**（`389` 条迁移、终态 `#389` 校验和一致、`drift: []`）；
    - `node services/api/scripts/business-zeroing-tool.test.cjs`：**74/74 PASS**（`2944.06ms`）；
    - `pnpm test:ci-orchestration`：**266/266 PASS**（`15214.84ms`）；
    - `pnpm --filter @jiangkong/shared-domain test`：**39 files / 308 tests PASS**（`543ms`）；
    - `pnpm --filter @jiangkong/api typecheck` / `lint` / `check-business-errors`（扫描 1160 个文件，精确允许 135 处内部哨兵）：**全部 PASS**；
    - `pnpm inspect:release-manifests`：**PASS**（`893 routes`、`805 wrappers`、`476 actions`、`0 blockers`、POL-21 `15/15`、POL-23 `ready`、`CONTRACT_MUTATION_AUTHORITY_MANIFEST_READY`）；
    - `node scripts/check-business-language.mjs`：**PASS**。
  - **后端 Jest 全量回归（`--maxWorkers=4`）**：
    - `NODE_OPTIONS="--max-old-space-size=6144" pnpm --filter @jiangkong/api test -- --maxWorkers=4`：**PASS**（`811/811` 启用测试套件通过、`128` 项 PG16/可选门禁套件跳过、`0` 失败；`10563/10563` 条测试用例通过、`693` 跳过、`302.272 s`），包含 `#388`/`#389` 迁移门禁、一阶段/二阶段服务单测及 `spot-procurement-read.service.spec.ts`。
  - **真实隔离 PostgreSQL 16（非超级用户 `jiangkong_runtime`，容器 `jiangkong-gate1-pg16`）全链路验收**：
    - 完整回放 `001..389` 全部迁移、`#388` 与 `#389` 双重幂等重放通过（`159ms`）、`jiangkong_runtime` 与 `jiangkong_backup_reader` 最小权限及 `jg_expense_public_cash_batch_witness` 禁止访问隔离核验通过（`ACL_AND_WITNESS_ISOLATION_OK`，`40ms`）；
    - `EPIC707_PHASE1_PG16_RUN=1`（`expense-claim-merged-procurement.http.pg.spec.ts`）：**PASS**（`1/1`，`5.978 s`）；
    - `EPIC707_PHASE2_PG16_RUN=1`（`expense-claim-payment-batch.http.pg.spec.ts`）：**PASS**（`1/1`，`8.054 s`）；
    - 一次性容器 `dbf85432ecc7...` 与匿名卷 `a669fcf10ac9...` 已 `docker rm --force --volumes` 彻底销毁并核验 0 残留（总耗时 `31.143 s`）。
  - **前端 Web Admin 定向与静态门禁**：
    - 定向 Vitest（`src/pages/expense-claims/`、`general-procurement/`、`spot-procurement/`、`funds/`、`src/routes/`、`src/components/`）：**88 files / 528 tests PASS**（`5.03s`）；
    - `pnpm --filter @jiangkong/web-admin typecheck` / `lint` / `run check:ui`：**全部 PASS**。
  - **Gate 2 独立代码审查与对抗性挑战结果**：
    - 3 组独立 Reviewer 分片 + 2 组独立 Challenger 分片均一致给出 **PASS**（已修复早期审查发现的一般采购 V1 同人合并状态边界及零星采购只读关联投影缺陷，最终在 `75911f86566fae0da4d1a2afef668c5e1c8a091f` 合入验证通过）。

- **未覆盖边界与待所有者确认事项**：
  1. 仅提交于本地功能分支 `feat/707-merged-procurement-and-batch-payment`（独立 worktree `.worktrees/epic-707`），尚未推送远端、未提 PR、未合入 `main`，也未触碰腾讯云生产服务器（`jgzg-prod`）、生产数据库或 COS；
  2. 浏览器全站 Playwright 矩阵留待 GitHub PR CI 执行；
  3. `apps/web-admin/src/pages/new-tab-navigation-scenarios.structure.test.ts`（7 tests）因主目录名含中文 `建工智管` 触发上游 `origin/main` 既有的 `new URL(".", import.meta.url).pathname` 百分号编码 `ENOENT` 问题（本次未改动该文件，在纯 ASCII 路径/CI Runner 下正常执行；同基线下其余 `295/295` 前端测试文件、`2223/2223` 测试已全部通过）。
