# Issue #575（二期第 6 批）已退役写入口后端深度清理验收回执（2026-12-08）

- **子单 / 母单**：`#575`（`Part of #510`）
- **验证分档**：`T1`（改动触及 `invoice-ledger` 与 `spot-procurement` 资金/结算/票据目录；纯删退役 410 路由背后零调用写方法、孤立 DTO 与死测试，0 现役路由变更，0 清单变更，0 生产触碰）
- **候选基线提交**：`8af3f3032`（基于 `origin/main` `46759419e`）

## 清理范围与净瘦身
- **总变更**：44 个文件，**净删 16,047 行**（`+660 / -16,707`），永久删除 **29 个死文件**（22 个孤立 DTO + 5 个死票据写助手 + `receipt-watermark.service.ts` 及其 `.spec.ts`）。
- **`services/api/src/invoice-ledger/`**：
  - 保留全部 7 个现役只读方法（`globalInvoiceCapabilities`、`listGlobalInvoices`、`listGlobalInvoiceEvidenceRepairImpacts`、`coverageForProcurementIds`、`coverageForPaymentIds`、`detailForProcurement`、`detailForPayment`）与 `VatRateOptionService.listEnabled()`；
  - 删除 15 个孤立 DTO、5 个死写助手、`InvoiceLedgerService` 13 个死写方法（1,274L → 61L）、`VatRateOptionService` 死写方法（231L → 36L），并保留全部读模型单测及 `database-dynamic-gate-manifest.json` 纳管的 `invoice-ledger.postgres.spec.ts`。
- **`services/api/src/spot-procurement/`**：
  - 保留收货只读/动作校验/PDF 重试（`getReceipt`、`assertActionAvailable`、`retryFormalPdf`）与现役差异/退款写路径（`createOrConfirmDiscrepancy`、`recordRefund`）；
  - 删除 7 个孤立 DTO、`receipt-watermark.service.ts/.spec.ts`、`SpotProcurementReceiptService` 8 个死写方法（4,021L → 1,227L）、`SpotProcurementSettlementService` 2 个退役供应商余额写方法（2,875L → 2,300L），同步清理 `verify-spot-procurement-concurrency.cjs` 退役写段落并将 `spot-procurement-entry.http.pg.spec.ts` 历史收货夹具改为直写测试库行（不改动动态门禁清单）。
- **边界说明**：`services/api/src/wage-statement/` 的写方法仍被 `database-dynamic-gate-manifest.json` 纳管的 24 条 `wage-statement-constraints.spec.ts` PG16 门禁直接调用，本批有意完整保留以保证动态门禁零回归与零清单冲突。

## 本地验证结果
1. `pnpm --filter @jiangkong/api typecheck`：通过（0 错误）
2. `pnpm --filter @jiangkong/api lint`：通过（0 错误）
3. `pnpm --filter @jiangkong/api build`：通过
4. 后端受影响模块 Jest（`src/invoice-ledger`、`src/spot-procurement`、`spot-procurement-concurrency-runner.spec.ts`、`business-date-cash.http.spec.ts`、`dist-build-purity.spec.ts`）：**38 passed / 38 runnable suites（685 tests passed, 0 failed）**
5. `pnpm inspect:release-manifests --skip-build`：**8/8 全部 READY**（`808 routes, 0 blockers`，0 清单文件改动）
6. 一次性真实 PostgreSQL 16.16 财务状态机门禁 `pnpm verify:f11-state-machine:local`：**PASSED**（`runId: 0383e566-c292-4855-96a9-0f8933463383`，40 轮 / 374 次不变量校验 / 0 分漂移，`cleanupOutcome: removed_verified`）
