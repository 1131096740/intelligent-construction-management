# Issue #576 T1 验证回执（第 7 批：结算与合同家族已退役路由死代码清理）

- **关联单据**：#576（父单 #510）
- **候选提交**：`848d959b3fc47d8e614863a35066a2e5064326d9`（本回执随其后提交）
- **验证分档**：`T1`（由 `pnpm verify:verification-tier:local` 自动计算，因涉及 `settlement` / `contract` / `approval` 路径）
- **改动规模**：44 files changed, `+134 / -13,963`（净删 **13,829 行**），永久删除 11 个孤立死文件（8 个 `settlement/dto/`、1 个 `contract-template/dto/`、2 个 `contract-document-ledger-candidate` 文件）。

## 清理清单与保留边界

1. **`settlement/`**：
   - 清理 8 个孤立 DTO：`assign-settlement-approval.dto.ts`、`copy-settlement-draft.dto.ts`、`preview-settlement-import.dto.ts`、`review-settlement-approval.dto.ts`、`settlement-draft.dto.ts`、`settlement-line-attachment.dto.ts`、`settlement-signed-document.dto.ts`、`withdraw-settlement-approval.dto.ts`。
   - 精简 5 个 Service 已退役写方法及对应死测试：`settlement-import.service.ts`、`settlement-line-attachment.service.ts`、`settlement-counterparty-document.service.ts`、`settlement-draft.service.ts`、`settlement.service.ts`（同时移除了 `SettlementService` 上两个未使用的可选依赖 `delegations` / `rejectionNotifications` 与死私有方法）。
2. **`contract-bill/`**：
   - 精简 `contract-bill-excel.service.ts`（`previewImport`/`applyImport`）、`contract-bill.service.ts`（单行增删改排序）、`contract-bill-transition.service.ts`（`saveDraftMappings`/`discardDraftMappings`）及对应死测试；保留现役批量替换 `replaceRows`/`replaceRowsInTransaction`、`cancelRemainder`、`confirmDraftMappings`、`listMappings`、`listOptions`。
3. **`contract-document/` & `business-party/`**：
   - 精简 `contract-negotiation.service.ts` 为只读方法并简化构造器为 `(prisma)`；删除孤立 `contract-document-ledger-candidate.ts` 及 `.spec.ts`；精简 `contract-document.service.ts` 已退役离线修订写入口与 `business-party.service.ts` 已退役合同参与方写入口。
4. **`contract-template/`（受 PG16 动态门禁约束的保留边界）**：
   - 删除孤立 `dto/discard-template-version.dto.ts`，精简 `contract-scenario.service.ts`、`contract-template.service.ts`、`layout-template.service.ts` 的已退役写方法。
   - **刻意保留**：`ContractScenarioService.createMapping/updateMapping` 与 `ContractTemplateService.stopVersion`，因为 `database-dynamic-gate-manifest.json` 登记的真实 PostgreSQL 并发锁门禁 `src/database/contract-template-scenario-concurrency.spec.ts` 直接调用上述方法；本次不改动动态门禁清单。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `pnpm --filter @jiangkong/api typecheck` | PASS（0 errors） |
| 代码规范 | `pnpm --filter @jiangkong/api lint` | PASS（0 errors, 0 warnings） |
| 生产构建 | `pnpm --filter @jiangkong/api build` | PASS |
| 目标后端回归（含金额/权限/构建纯度） | `pnpm --filter @jiangkong/api exec jest --runInBand src/settlement src/contract-bill src/contract-document src/contract-template src/business-party src/approval/approval-hardening-513.spec.ts src/database/dist-build-purity.spec.ts` | PASS（141/141 passed suites，1,564 passed tests，2 PG-only skipped） |
| 全站 8 项发布清单核验 | `pnpm inspect:release-manifests --skip-build` | PASS（8/8 READY，808 routes，0 blockers，0 manifest diffs） |
| 变更分档检查 | `pnpm verify:verification-tier:local` | T1（与 PR 声明一致） |
| 一次性 PG16 F11 随机资金状态机 | `pnpm verify:f11-state-machine:local` | PASS（`runId=23076f08-2679-4aa5-a29f-16b8ed884d64`，40 runs，374 invariantChecks，0-cent drift，`cleanupOutcome=removed_verified`） |

## 未覆盖边界

- 本批次为纯死代码删除与单测精简，不修改任何数据库表结构、Prisma 迁移、现役 HTTP 路由、前端页面或全站清单，且**未触碰生产环境（`jgzg-prod`）**。
- 全量 API/Web 回归与质量门禁由 GitHub PR CI 兜底验证全绿后合入 `main`。

## 合并后主干单测补齐回执（`approval-review-concurrency.spec.ts`）

- **补充候选提交**：`4b7bc31dad8cc2619e3b7f196c6c11d2e5965a33`
- **原因**：`services/api/src/database/approval-review-concurrency.spec.ts` 通过 `fs.readFileSync` 静态检索 `settlement.service.ts` 内的 `async reviewApproval(`，因不经过 `import` 依赖图，PR 增量测试未命中，合入 `main` 后在全量 `api-3` 分片暴露。
- **修复**：保留 `contract/contract.service.ts` 与 `payment/payment-request-approval.ts` 现役并发锁序断言，并将原结算条目改为显式回归断言（验证已退役的 `async reviewApproval(` 永久不存在且 `Settlement` `FOR UPDATE` 行锁仍在），保持用例总数 5 条不变（与动态门禁基线一致，0 清单改动）。
- **验证**：`jest src/database/approval-review-concurrency.spec.ts`（4 passed / 1 skipped / 5 total）、`typecheck`、`lint`、`verify:f11-state-machine:local`（`runId=c7acce02-7043-4f86-ac31-2db381f97bba`，40 runs / 374 invariantChecks / `removed_verified`）全部通过。
