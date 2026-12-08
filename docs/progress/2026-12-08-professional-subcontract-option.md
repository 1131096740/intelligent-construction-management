# 2026-12-08 新签合同与历史合同接管补齐「专业分包合同」选项（T1 验证回执）

- **分支**：`feat/add-professional-subcontract-option`（工作树 `/Users/leoyang/Projects/建工智管-wt-professional-subcontract`）
- **基线**：`221580e6feceb74f42718bb8a0e7910a0552811e`（`origin/main`）
- **代码候选 SHA**：`075b755139ee4ad6b9a9cde3aa9b6030d8aa5445`
- **变更分档**：`T1`（由 `node scripts/verify-verification-tier.mjs --explain --declare T1` 自动计算并确认）
- **数据库迁移**：0 新增迁移（维持 365 条迁移基线）

## 改动摘要

1. **后端接口与合同正文模板**
   - `services/api/src/contract-html-document/contract-html-document.types.ts`：`CONTRACT_HTML_TEMPLATE_KEYS` 新增 `professional_subcontract`。
   - `services/api/src/contract-html-document/contract-html-template.renderer.ts`：新增内置「专业分包合同」条款模板，并在 `recommendedContractHtmlTemplate` 中识别 `professional_subcontract`。
   - `services/api/src/contract-html-document/contract-rich-template.service.ts`：新增专业分包合同样张清单与 9% 默认建筑税率预览配置（支持合同主管在模板工作室自定义、预览、发布与重置）。
   - `services/api/src/contract-takeover/contract-simple-takeover.service.ts`：移除 `professional_subcontract` 的临时类型强转兼容代码，由 `normalizeSimpleForm` 原生承接。
   - `services/api/src/contract-workbench/contract-numbering.service.ts`：`CONTRACT_TYPE_CODE_LABELS` 新增 `professional_subcontract: "专业分包"`。
2. **前端工作台与展示**
   - `apps/web-admin/src/api/contract-workbench.api.ts`：`ContractHtmlTemplateKey` 新增 `"professional_subcontract"`。
   - `apps/web-admin/src/pages/contracts/workbench/use-simple-contract-workbench.ts`：`contractTypeOptions` 新增 `{ label: "专业分包", value: "professional_subcontract" }`，同时服务新签合同工作台与历史合同接管第 1 步。
   - `apps/web-admin/src/pages/contracts/workbench/use-contract-word-editor.ts`：第 2 步正文编辑器模板列表新增「专业分包合同」。
   - `apps/web-admin/src/pages/contracts/contract-detail.config.ts`：`richContractTypeLabels` 新增 `professional_subcontract: "专业分包合同"`（同步生效于合同详情与合同模板工作室）。
   - `apps/web-admin/src/pages/contracts/ContractTakeoverPage.vue`：移除冗余的 `professional_subcontract` 特判分支。

## 验证命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | 通过（`T1 ✓`，19 个改动文件） |
| 真实隔离 PostgreSQL 16 E2E（干净 SHA `075b75513`） | `pnpm verify:contract-simple-takeover:local` | 通过（4/4，含新签专业分包草稿创建/正文生成/模板列表与历史专业分包接管录入/财务期初/主管归档/可发起结算；PostgreSQL `160016`，`publicTables: 343`，`worktreeClean: true`，耗时 `29.9s`，容器与匿名卷已自动清理） |
| API 定向单测回归 | `pnpm --filter @jiangkong/api exec jest --runInBand src/contract-html-document/ src/contract-takeover/contract-simple-takeover.service.spec.ts src/contract-workbench/contract-numbering.service.spec.ts src/contract/contract-approval-route.service.spec.ts` | 通过（9 套，98 通过，1 跳过；补修夹具类型后重跑 `contract-simple-workbench.service.spec.ts` 16/16 通过） |
| Web Admin 定向单测回归 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/contracts/ src/pages/contract-templates/` | 通过（32 套，273/273 通过） |
| API 类型检查与规范 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint` | 通过（0 错误） |
| Web Admin 类型/规范/UI 规则 | `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui` | 通过（0 错误，UI 和业务语言规则检查通过） |
| 业务语言检查 | `pnpm check:business-language` | 通过 |
| 前后端生产构建 | `pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/web-admin build` | 通过 |

## 未覆盖边界与说明

- 本轮尚未执行全站 Playwright 浏览器端到端回归与 GitHub CI 全量门禁；推送分支并提 PR 后将由 GitHub CI 自动覆盖全量门禁。
- 本轮未接触生产服务器（`jgzg-prod`）、生产数据库或腾讯云 COS；等待所有者确认后再推送、合入 `main` 及发布上线。
