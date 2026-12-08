# #599（第 9 批第 4a 步）审批详情页共用壳与共享布局样式收敛回执

- **日期**：2026-12-09
- **关联母单**：`#510`（四维只读体检整改总览，第 9 批第 4a 步）
- **关联子单**：`#599`
- **分支**：`refactor/599-approval-detail-shell-and-layout`
- **验证分档**：`T2`（前端页面壳与布局收敛，零业务规则/权限/接口逻辑改动，零数据库迁移）

## 1. 改动范围

1. **新增统一审批详情页共用壳组件**：
   - `apps/web-admin/src/components/JgApprovalDetailShell.vue`（53 行）：
     - 统一承载审批详情页根容器 `.jg-approval-detail-shell`、`#header` 页头插槽、标准化加载骨架（`detail-loading-skeleton`，含 `aria-label`、`aria-busy="true"`、可配置页签与卡片骨架数量）以及正文默认插槽；
     - 通过单根 `<section>` 透传各页面原有 `class` 与响应式类（如 `jg-responsive-detail` / `jg-responsive-flow` / `jg-responsive-review`），零额外包裹 DOM，100% 兼容各页面既有子选择器与结构守卫测试。
2. **新增共享审批详情布局样式表**：
   - `apps/web-admin/src/app/approval-detail-layout.css`（501 行），并在 `apps/web-admin/src/main.ts` 中于 `business-layout.css` 之后统一加载；
   - 使用 `:where(.jg-approval-detail-shell)` 隔离后代选择器（零额外优先级污染，保留页面 `<style scoped>` 覆盖权且绝不泄漏到其他页面），严格只使用既有 `--jg-*` Design Token；
   - 收敛 `detail-navigation`、`tab-content`、`content-panel`、`section-heading`、`meta-grid`、`flow-list`/`flow-row`/`flow-dot*`、`business-boundary`、`tone-*`、`action-grid`/`action-group`/`action-fields`/`action-field*`/`action-buttons*`/`chain-links`、`table-panel`、`detail-panel`/`detail-grid`/`edit-form`、`detail-loading-skeleton*`、焦点外框及 `@container jg-page` / 移动端响应式规则。
3. **7 大审批详情页全部接入共用壳并清理重复骨架与重复 CSS（7 页合计净删 1,083 行）**：
   - `apps/web-admin/src/pages/contracts/ContractDetailPage.vue`：`4,536 → 4,148`（净删 **388 行**）
   - `apps/web-admin/src/pages/settlements/SettlementDetailPage.vue`：`1,902 → 1,539`（净删 **363 行**）
   - `apps/web-admin/src/pages/payments/PaymentDetailPage.vue`：`3,173 → 2,906`（净删 **267 行**）
   - `apps/web-admin/src/pages/spot-procurement/SpotProcurementPaymentDetailPage.vue`：`2,954 → 2,922`（净删 **32 行**）
   - `apps/web-admin/src/pages/spot-procurement/SpotProcurementDetailPage.vue`：`2,547 → 2,518`（净删 **29 行**）
   - `apps/web-admin/src/pages/projects/ProjectExpenseApprovalDetailPage.vue`：`2,205 → 2,201`（净删 **4 行**）
   - `apps/web-admin/src/pages/expense-claims/ExpenseClaimDetailPage.vue`：接入共用壳并移除重复根布局样式
4. **同步前端清单元数据与新增壳组件测试**：
   - 新增 `apps/web-admin/src/components/jg-approval-detail-shell.test.ts`（92 行，3 条 SSR 渲染与全量 7 页接入守卫测试）；
   - 同步 `docs/product/manifests/web-api-wrappers.json`（模块计数 `402→403` / `397→398`）与 `docs/product/manifests/web-page-actions.json`（模块计数与动作行号同步，424 项业务动作与 0 阻塞全部保持不变）。

## 2. 本地验证证据

- `pnpm --filter @jiangkong/web-admin check:ui`：通过（UI 规则、Design Token、响应式与业务语言 0 违规）
- `pnpm --filter @jiangkong/web-admin typecheck`：通过（0 errors）
- `pnpm --filter @jiangkong/web-admin lint`：通过（0 errors；新增文件 0 warnings）
- `pnpm --filter @jiangkong/web-admin test`：通过（**237/237 文件，1,945/1,945 用例全绿**）
- `pnpm --filter @jiangkong/web-admin build`：通过（Vite 生产构建 12.33s）
- `pnpm check:business-language`：通过
- `pnpm inspect:release-manifests --skip-build`：通过（**10/10 清单 READY，0 blockers，0 drift**）
