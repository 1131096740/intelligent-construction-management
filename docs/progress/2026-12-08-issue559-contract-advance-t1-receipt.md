# 2026-12-08 轻量「已签合同预付款」与 30% 红色预警（#559）T1 验证回执

- 日期：2026-12-08
- 关联 Issue：`#559`（阶段一，已签合同「先款后货」预付款）
- 分支：`feat/559-contract-advance-payment`（已合并最新 `origin/main` `3699f075d`）
- 代码候选 SHA：基于 `527870eb0` 与 `origin/main` `3699f075d` 合并后的最新提交（零新增数据库迁移，维持 365 基线）
- 验证分档：`验证分档: T1`（由 `pnpm run verify:verification-tier:local` 自动计算，触发关键词 `payment` / `approval` / `contract`）
- 外部影响：零生产操作、零新增数据库迁移（维持 365 个迁移基线）、不新增后端路由（维持 808 路由）。

## 1. 变更范围摘要

- **后端轻量预付款与容量防线**（`packages/shared-domain/src/core-flow-read-model.ts`、`services/api/src/payment/contract-advance-capacity.ts`、`payment-request-submission.ts`、`payment-request-approval.ts`、`payment-request-execution.ts`、`payment-correction.service.ts`、`payment-read.service.ts`、`payment.controller.ts`、`contract-read.service.ts`）：
  - 为我方签约且生效的「需先结算」下游合同（材料采购、设备租赁、劳务分包、专业分包等）开放轻量 `contract_advance` 申请，无需历史预付款阶段行，同时保留旧合同含 `PaymentTermsStage(stageType='advance')` 的向后兼容路径。
  - 提交、终批、实付及向上财务更正四道防线均复核有效合同总额上限（收敛最新已批 `ContractSignedChange.effectiveAmountYuan`）；敞口/无上限合同不设硬总额封顶。
  - 固定总价合同单笔或累计预付严格超过有效合同总额 **30%（3000 bps）** 时输出红色预警（不硬拦），并记入审计元数据；敞口合同输出信息提示。
  - 财务口径：预付款实付仅扣减项目资金，**不确认项目成本（`confirmed_cost = 0`）**；后续已签结算确认后自动先扣预付款（超结算部分归入「尚未结算预付款」而非异常超付）；支持正常退款降低净已付（保持原库 `PaymentRequest_remaining_withdrawn_cents_check` 约束零迁移不变，预付款余款撤回扩展留至二期迁移）。
- **审批单、审批中心与 PDF 贯穿**（`approval-form.service.ts`、`approval-pdf-v3-mapper.ts`、`retained-approval-summary.ts`）：
  - 审批表单、PDF 文书及审批中心汇总行透出付款事项、有效合同额、付款约定及超 30%「预付款预警 / 预付预警」红色提示。
- **前端工作台、详情与审批中心**（`PaymentWorkbenchPage.vue`、`PaymentDetailPage.vue`、`ApprovalDocumentsPage.vue`、`payment-list.config.ts`、`contract-business-options.config.ts`、`core-flow-read.api.ts` 及 5 份全站能力清单）：
  - 付款工作台开放「合同预付款（先款后货）」、实时展示合同付款约定/余额与 30% 红色预警条、超 30% 提交前弹窗二次确认、付款详情（含审批核对模式）与审批中心列表均醒目标注红色预警。

## 2. 验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享领域测试、规范与构建 | `pnpm --filter @jiangkong/shared-domain test && lint && build` | 38 文件 / 301 用例通过，0 错误 |
| 后端类型检查与代码规范 | `pnpm --filter @jiangkong/api typecheck && lint` | 0 错误、0 警告 |
| 后端核心回归（含预付款容量、提交/审批/执行/退回重提/余款撤回、更正、合同读模型、审批单与 PDF 渲染） | `pnpm --filter @jiangkong/api exec jest --runInBand --runTestsByPath src/payment/contract-advance-capacity.spec.ts src/payment/payment-request.service.spec.ts src/payment/payment-read.service.spec.ts src/payment/payment-correction.service.spec.ts src/contract/contract-read.service.spec.ts src/approval/approval-form.service.spec.ts` | 6/6 套件、529 通过、0 失败（9 项需真库环境跳过） |
| 真实隔离 PostgreSQL 16 全链路验收（受限非超管角色 `jg_559_runtime` + 生产 SQL 守卫触发器含 `20261129000000` 余款撤回约束 + 一次性容器销毁核验） | `node .../scratch/run-issue559-pg16-verify.cjs` 运行 `services/api/src/payment/contract-advance-559.http.pg.spec.ts` | PASSED（覆盖预览、缺说明/超总额拦截、20% 无预警、35% 红色预警+审批中心摘要、实付零成本、两期已签结算自动抵扣、部分退款、敞口合同放行、退回修订重提、负向补充协议缩额拦截终批；一次性容器与匿名卷清理已回执核验） |
| 前端单测、类型检查、规范、UI 治理与构建 | `pnpm --filter @jiangkong/web-admin`（Vitest 目标 4 套件、`vue-tsc --noEmit`、`eslint`、`check:ui`、`build`） | 195/195 通过，0 错误，构建成功 |
| 英文错误、中文业务文案、迁移基线与全站能力矩阵 | `check:business-errors`、`check:business-language`、`check:migration-baseline`、`inspect:whole-site-capability-matrix:ready` | 1123 文件通过；365 迁移零漂移；808 路由 / 705 封装 / 394 页面动作 / 0 阻断 |

## 3. 未覆盖边界

- 本次真库验收通过 `prisma db push` + 装载生产运行守卫/触发器在受限角色下完成业务事务与约束证明，未重放完整 365 条历史迁移链（因未新增迁移，基线已验证零漂移）；合并 `main` 前由 GitHub CI 复验完整门禁（含 3 组真实 PostgreSQL 16 核心门禁与 P0 浏览器冒烟）。
- 既有仓库文件 `payment-draft-revision.http.pg.spec.ts` 存在与本次无关的既有变量遮蔽（第 269 行 `coordinates`），本次未改动该文件，但在新增的 `contract-advance-559.http.pg.spec.ts` 中独立实测覆盖了轻量 `contract_advance` 的退回修订重提全链路。
- 阶段二「未签合同急付 / 待补合同暂付款」归属独立 Issue `#560`，不在本次提交范围内。
