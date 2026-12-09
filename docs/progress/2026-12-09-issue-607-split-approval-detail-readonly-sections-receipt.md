# Issue #607 验收回执：三大超长审批详情页只读区块抽离（第 9 批第 4b 步）

- **日期**：2026-12-09
- **关联单号**：`#607`（母单 `#510` 四维体检整改 · 第 9 批收官）
- **分支**：`refactor/607-split-approval-detail-readonly-sections`
- **变更分档**：`T2`（仅前端详情页只读展示层组件抽离与派生清单行号刷新，0 数据库迁移，0 后端改动，0 写操作/权限逻辑变化）

## 一、抽离范围与减重结果

在 4a（PR `#600` 统一 7 个详情页外壳 `JgApprovalDetailShell.vue`、减重 1,083 行）的基础上，本次继续对排名前三的超长审批详情页抽离 **7 个纯只读展示子组件**（零 API 调用、零写操作注册、全部通过 props/emit 与父页解耦）：

| 详情页 | 原行数 | 抽离后行数 | 页面净减 | 抽离出的只读子组件 |
| --- | ---: | ---: | ---: | --- |
| `ContractDetailPage.vue` | 4,148 | 3,586 | **-562** | `ContractDetailOverviewSection.vue`（350L）、`ContractDetailVersionsTab.vue`（145L）、`ContractDetailFundsTab.vue`（243L） |
| `PaymentDetailPage.vue` | 2,906 | 2,657 | **-249** | `PaymentDetailOverviewTab.vue`（225L）、`PaymentDetailRelatedAuditSection.vue`（75L） |
| `ExpenseClaimDetailPage.vue` | 3,131 | 2,941 | **-190** | `ExpenseClaimLinesCards.vue`（156L，消除 3 处重复桌面表格+移动卡片）、`ExpenseClaimNonLoanFundsCard.vue`（77L） |
| **三大详情页合计** | **10,185** | **9,184** | **-1,001** | **7 个纯只读展示子组件** |

同步收口细节：
- `ContractDetailFundsTab.vue` 将原页面一处遗留文案「使用后端事实值」替换为业务语言「均以系统核定事实为准」；
- `PaymentDetailOverviewTab.vue` 将 `.execution-boundary` 遗留硬编码 `font-size: 13px` 替换为设计令牌 `var(--jg-font-size-meta)`；
- 所有敏感动作弹窗、权限实时复检、文件归档/签章/提交/撤回/实付写动作与 `web-page-actions.registry.json` 保持 100% 不动。

## 二、新增测试与清单同步

- 新增 3 组 SSR 组件单测：
  - `apps/web-admin/src/pages/contracts/components/contract-detail-readonly-tabs.test.ts`
  - `apps/web-admin/src/pages/payments/components/payment-detail-readonly-tabs.test.ts`
  - `apps/web-admin/src/pages/expense-claims/components/expense-claim-readonly-cards.test.ts`
- 更新 `apps/web-admin/src/pages/contracts/contract-detail.config.test.ts` 同步校验 `ContractDetailOverviewSection.vue` 内的预览区无障碍属性与无原生 `<input>` 守卫；
- 刷新派生清单 `docs/product/manifests/web-api-wrappers.json`（模块计数）与 `docs/product/manifests/web-page-actions.json`（行号偏移）。

## 三、本地验证结果

| 检查项 | 结果 |
| --- | --- |
| `pnpm --filter @jiangkong/web-admin check:ui` | 通过（UI 与业务语言规则 0 违规） |
| `pnpm --filter @jiangkong/web-admin typecheck` | 通过（0 错误） |
| `pnpm --filter @jiangkong/web-admin lint` | 通过（0 错误 0 警告） |
| `pnpm --filter @jiangkong/web-admin test` | **240/240 文件、1,951/1,951 用例全绿** |
| `pnpm --filter @jiangkong/web-admin build` | 生产构建通过 |
| `pnpm check:business-language` | 通过 |
| `pnpm test:ci-orchestration` | **266/266 通过** |
| `pnpm inspect:release-manifests --skip-build` | **10/10 全站清单 READY（0 阻塞、0 漂移）** |
