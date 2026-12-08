# Issue #595 T2 验证回执（第 9 批第 3a 步：拆分 `core-flow-read.api.ts` 纯类型与低耦合业务域模块）

- **关联单据**：#595（父单 #510，紧接 #593 B1 API 转发解析能力落地）
- **验证分档**：`T2`（前端 API 适配层模块化拆分与清单同步，不触碰数据库 Schema/迁移或后端核心业务实现）
- **体积对比**：`apps/web-admin/src/api/core-flow-read.api.ts` 从 **7,443 行降至 2,519 行（缩减 66.2%）**，通过 `export * from` 保持 100% 向后兼容，80+ 业务页面无需批量改写导入路径。

## 拆分模块清单

| 新文件 | 行数 | 覆盖范围 |
| --- | ---: | --- |
| `apps/web-admin/src/api/core-flow-read.types.ts` | 2,256 | 268 份纯 TypeScript 接口与读模型/载荷类型定义 |
| `apps/web-admin/src/api/project-expense.api.ts` | 1,391 | 项目费用报销申请、能力、审批/撤回预检、作废、付款/采购执行、财务登记、附件与 PDF 下载（41 个接口） |
| `apps/web-admin/src/api/project-operating.api.ts` | 923 | 项目立项/花名册/经营总览/预测导出、上游资金、业主结算、挂靠业务/挂靠合同、建企扣款与修正、项目财务余额（58 个接口） |
| `apps/web-admin/src/api/contract-takeover.api.ts` | 633 | 历史合同接管台账、导入批次、合同侧/财务侧双确认、补正、基准确认（37 个接口） |
| `apps/web-admin/src/api/workbench-audit.api.ts` | 146 | 工作台汇总、待办与通知游标分页、草稿保留预览、审计日志与档案列表（8 个接口） |
| `apps/web-admin/src/api/approval-delegation.api.ts` | 106 | 审批委托列表、职责/人员选项、创建/撤销委托、审批规则分配与能力（8 个接口） |
| `apps/web-admin/src/api/core-flow-http.helpers.ts` | 11 | 共享 `CoreFlowApiError` 错误类（各域 `.api.ts` 保留本地 `ensureOk` / `readJson` / `postJson` 确保全站传输静态分析 100% 透明） |

- **同步调整**：
  - 依据拆分后的规范定义文件同步更新 `docs/product/manifests/web-api-wrappers.json`、`docs/product/manifests/retired-web-api-wrappers.json`、`docs/product/manifests/web-page-actions.registry.json`、`docs/product/manifests/web-page-actions.json`。
  - 在 `scripts/inspect-contract-workbench-capabilities.mjs` 的 `API_FILES` 列表补入 5 个新拆分域模块，保持 `docs/product/contract-workbench-capability-matrix.md` **零漂移（完全一致）**。
  - 更新 4 份结构/回归单测的文件路径断言（`contract-takeover-capability-gates.structure.test.ts`、`project-stage-d-capability-gates.structure.test.ts`、`settlement-template.structure.test.ts`、`affiliate-company-contract.structure.test.ts` 及 `scripts/inspect-whole-site-page-action-manifest.test.mjs` 夹具切分标记）。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 全量前端单测 | `pnpm --filter @jiangkong/web-admin test` | **PASS**（**236/236 文件、1,942/1,942 用例全通过**） |
| 类型检查 | `pnpm --filter @jiangkong/web-admin typecheck` | **PASS**（`vue-tsc --noEmit` 0 errors） |
| 代码规范 | `pnpm --filter @jiangkong/web-admin lint` | **PASS**（0 errors） |
| UI 治理检查 | `pnpm --filter @jiangkong/web-admin check:ui` | **PASS** |
| 生产构建 | `pnpm --filter @jiangkong/web-admin build` | **PASS**（Vite 4,641 modules，16.34s） |
| 全站 10 项共享清单门禁 | `pnpm inspect:release-manifests --skip-build` | **PASS**（838 routes，736 wrappers / 820 bindings，424 actions，0 blockers，合同工作台矩阵 0 漂移） |
| CI 编排与门禁单测 | `pnpm test:ci-orchestration` | **PASS**（**266/266**） |
| 中文业务语言检查 | `pnpm check:business-language` | **PASS** |
| 变更分档检查 | `pnpm verify:verification-tier:local` | **PASS**（`T2`） |

## 未覆盖边界

- 涉及 4 处合同/签章/直接登记字面 AST 证明的核心合同、结算、付款与私密文件下载模块留待后续 B2 + 3b 收尾。
- 本次不修改后端接口、权限逻辑、数据库 Schema/迁移，未触碰生产服务器（`jgzg-prod`）、生产数据库及腾讯云 COS。
