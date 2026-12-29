# 全站单据级深链闭环 PR 2（T1 主回执）

- **日期**：2026-12-29
- **分支**：`feat/pr2-deep-links`（基于 `main` `ffd7946de6fc3f68b3183ab0418b1071ab024d93`，已含 PR `#1007` 与 `#1013`；工作区改动待按 2 笔小步提交收口，本回执编写时未执行 `git commit` / `git push`）
- **自动计算分档**：`T1`（受影响后端路径 `services/api/src/{company-transfer,contract-ledger,fund-account,me}/*` 中 9 个文件命中 `transfer`/`contract`/`approval` 关键词，PR 正文须声明 `验证分档: T1`，不可降档）
- **实际改动性质与数据库迁移**：后端本次为**纯只读 `targetPath` 投影补全与规避 `temporaryCode` 404 修复**（以及配套 Jest 单测），**零写事务改动、零权限边界放宽、零 Prisma Schema/数据库迁移**（0 新增迁移）
- **生产触碰**：**0 次**（未触碰 `jgzg-prod`、生产数据库或腾讯云 COS）

## 一、变更范围汇总

### 1. 后端深链 `targetPath` 投影与防 `temporaryCode` 404（13 个文件：7 生产文件 + 6 单测文件）
- **资金账户与余额复核**（`services/api/src/fund-account/fund-account-transfer-duty.ts`、`fund-account-work-items.ts`、`fund-account-transfer-notification.service.ts`）：新增 `fundTransferTargetPath(transferId)` 将 `registered_fund_transfer` 统一指向 `/资金账户?tab=transfers&transferId=<id>`；`fundReviewWorkItems(mode="started")` 统一指向 `/资金余额复核/<id>`。
- **驳回重提与独立待办深链**（`services/api/src/me/rejected-approval-work-items.ts`、`services/api/src/me/independent-pending-work-items.ts`）：`contract_work_completion`、`contract_version`、`contract_signed_change`、`contract_tax_fact_revision` 路由参数统一优先取 `contract.code ?? contract.id`，彻底规避 `temporaryCode` 触发详情页 404（展示用 `businessCode` 不变）；补齐 17 类独立待办单据级深链 query。
- **公司互转与合同经济复核**（`services/api/src/company-transfer/company-transfer-workitems.ts`、`services/api/src/contract-ledger/contract-handling-workitems.ts`）：V1 非并联 `company_transfer` 终审与实付补齐 `base.targetPath = /公司互转台账?transferId=<id>`；`contract_economic_review` 补齐 `&reviewId=<id>`。
- **配套单测**（6 份）：`fund-account-transfer-notification.service.spec.ts`、`fund-account-work-items.spec.ts`、`rejected-approval-work-items.spec.ts`、`independent-pending-work-items.spec.ts`、`company-transfer-workitems.spec.ts`、`contract-handling-workitems.spec.ts`。

### 2. 前端深链承接与统一聚焦工具（22 个文件 + 2 份清单刷新）
- 新增统一深链高亮/滚动工具 `apps/web-admin/src/lib/deep-link-focus.ts`（含 `deep-link-focus.test.ts` 与跨页回归 `apps/web-admin/src/pages/pr2-deep-link-anchoring.test.ts`）。
- 补齐 7 大业务域单据级定位承接并保持无 router 单测零破坏：`FundAccountTransfers.vue`、`ContractRelationshipLedger.vue` + `ContractEconomicReviewPanel.vue`、`EmployeeApplicationsCard.vue`、`PublicCashHandoverPanel.vue`、`ContractTakeoverPage.vue`、`ProjectOperatingOverviewPage.vue` + `ProjectPublicCashCostAttributionPanel.vue` + `ProjectUpstreamAndExpenseTab.vue`、`AffiliateBusinessLedgerPanel.vue` + `AffiliateCompanyContractPanel.vue`、`OwnerContractPanel.vue` + `ProjectContractsTabPanel.vue`、`OwnerSettlementPaymentPage.vue`，以及 `FundsWorkbenchPage.vue` 双向兼容 `?projectId=` 与旧 `?project=`。
- 同步刷新 2 份全站发布清单：`docs/product/manifests/web-api-wrappers.json`、`docs/product/manifests/web-page-actions.json`。

## 二、验证命令与实测结果

| 门禁类别 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 真实隔离 PG16 #1（审批中心与当前轮 PDF HTTP） | `NODE_OPTIONS="--max-old-space-size=8192" pnpm verify:issue420-approval-center:local` | **PASSED**（`1/1` 套件、`3/3` 用例全过，`publicTables: 387`，耗时 `10.82s`；一次性 127.0.0.1 `postgres:16` 容器 `sha256:ce8115080264...`，Schema 由 `prisma db push` 建立，短信关闭） |
| 真实隔离 PG16 #2（非超管最小权限角色 `jiangkong_runtime` 与 SQL 契约） | `node services/api/prisma/run-runtime-role-grants-local.cjs` | **PASSED**（耗时 `7.12s`，`runtimeRole: jiangkong_runtime`，`runtimeSuperuser: false`；静态扫描 `89` 个 SQL 函数 `0` 漏授，`32` 业务函数 ACL + `8` 红线函数/`9` 红线表拒绝 + `34` 项活调全过，`cleanupVerified: true`） |
| Docker 零残留清理核验 | 执行前后对比 `docker ps -a` 与 `docker volume ls -q \| wc -l`（遵循 `docs/runbooks/local-development-docker-cleanup.md`） | **0 残留**（执行前后均为同 2 个既有无关容器 `76089bae783d` / `7081dc82fff8` 与 `12` 个卷，本轮新建一次性容器与匿名卷均通过 `docker rm --force --volumes` 精确清除） |
| 后端受影响域全量 Jest | `fund-account` / `me` / `company-transfer` / `contract-ledger` / `returned-abandonment` / `draft-visibility-regression` | **PASS** — `97 passed (1 skipped) / 98 suites`，`761 passed (1 skipped) / 762 tests`（`10.62s`） |
| 后端静态检查 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint` | **PASS** — `tsc --noEmit` 0 error，`eslint src --ext .ts` 0 error |
| 前端全量 Vitest | `pnpm --filter @jiangkong/web-admin test` | **PASS** — **500/500 文件、3,378/3,378 用例全部通过**（含 `check-ui-rules.test.ts` 4/4，`26.41s`） |
| 前端类型、Lint、UI 严门禁与生产构建 | `typecheck` + `typecheck:e2e` + `lint` + `check:ui` + `--strict-baseline` + `pnpm --filter @jiangkong/web-admin build` | **PASS** — 0 error / 0 warning；317 文件 UI 治理 0 违规、0 棘轮超限、0 待收紧项（私有 CSS = 10,655 行 / 裸 `t-tag` = 289 零增长）；`vite build` `12.45s` 0 报错 |
| 全站发布清单 | `pnpm inspect:release-manifests` | **PASS（10/10 全绿，exit 0）** — `889 routes`（`0 unclassified`）、`771 wrappers / 834 bindings`、`597 actions / 0 blockers`、用户可填写入口清单 `ready`（582 业务 / 12 技术 / 0 阻塞）、`contract-workbench-capability-matrix` `matched`（889 routes / 0 missing）、`POL-21` `15/15`、`POL-23 ready`、`CONTRACT_MUTATION_AUTHORITY` `34 routes / 19 actions`、全站能力矩阵 `889 routes / 0 blockers` |

> 说明：另曾试跑历史脚本 `pnpm verify:issue423-navigation:local`，其中 `/me/work-items` 分组计数用例 `work item action groups count real pending items` 实测通过（`97.80ms`）；该脚本另 2 项旧权限矩阵基线断言（`employee missing contract_workbench`、`/archives must deny comprehensive`）属更早权限演进导致的脚本基线漂移，与本 PR 无关，且一次性容器已自动清理无残留。

## 三、未覆盖边界与后续事项

1. **`contract_takeover_correction` 的 `correctionId` 精细定位**：后端 `services/api/src/me/independent-pending-work-items.ts` 已附带 `?takeoverId=<tid>&correctionId=<id>`；前端 `ContractTakeoverPage.vue` 可按 `takeoverId` 自动打开对应历史合同接管单，但 `ContractTakeoverPage.vue` 与 `SimpleTakeoverOpeningPaidCorrectionPanel.vue` 暂未消费 `correctionId` 高亮/滚动到具体某条期初已付更正记录。
2. **`contract_layout_template` 旧版式审核**：后端 `independent-pending-work-items.ts` 指向 `/合同模板库?templateId=<tpl>&versionId=<id>`；因旧版式审核 UI 已下线，`ContractTemplateReadonlyListPage.vue` 与 `ContractRichTemplateStudioPanel.vue` 仅落至模板库页面，不自动展开/高亮旧版式版本。
3. **已退役 `project_upstream_settlement` 历史残留未确认行**：`OwnerSettlementPaymentPage.vue` 已原生承接 `?projectId=<p>&recordId=<id>` 高亮（现役业主结算与收款完全生效）；但后端 `services/api/src/project/project-owner-settlement-payment.ts` 查询旧表 `projectUpstreamSettlement` 时写死 `status: "confirmed"`（旧 `confirmUpstreamSettlement` 端点已退役），故历史残留的 `pending_confirm` 记录在该页不展示（不报 403/报错，仅无法高亮）。
4. **轻度前端联动边界**：`ContractListPage.vue` 当前按 `route.query.ledgerSection || route.query.contractHandling` 触发合同关系台账即刻挂载（不含单独 `reviewId`），且 `ContractRelationshipLedger.vue` 不 watch `route.query.projectId`；因后端 `contract_economic_review` 深链均固定携带 `ledgerSection=contracts` 且由新标签页打开，无即期影响。
5. **提交、PR CI 与合并后盯绿**：本地按 2 笔小步提交收口后，需在获业务所有者确认的前提下推送分支并创建 PR（正文显式填写 `验证分档: T1`），完整通过远端 PR CI；合入 `main` 后须继续盯绿 `main` 全量 CI（含远端 PG16 门禁与全量分片单测）。
