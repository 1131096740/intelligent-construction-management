# 2026-12-18 《项目资金计划表》阶段 0 + 阶段 1（核心闭环 MVP）交付与 T1 验收回执

- **日期**：2026-12-18
- **分支与候选基线**：`feat/project-fund-plan`（基线 `origin/main` `16cf270a4`，集成合入提交 `2f69c1bf8`，附本回执提交）
- **验证分档**：`T1`（触及 Prisma Schema、数据库迁移 `#411/#412`、Task16/27 实付守卫函数升级、资金占额并发锁、权限边界、审批单 PDF 与审计留痕）
- **交付状态**：**本地全量与真实隔离 PostgreSQL 16 验收通过，准备推送建 PR 并按所有者确认合入 `main` 盯绿全量 CI**（当前未对生产服务器 `jgzg-prod`、生产数据库或腾讯云 COS 执行任何写入/发布操作，`PROGRESS.md` 生产基线保持不变）
- **数据库迁移基线**：`410` → **`412`**
  - `#411`：`20261218050000_allow_direct_and_affiliate_payment_remainder_withdrawal`（SHA256 `875da780b991c98c2c238c3a65e861ecf993b19c45eb4f8e052a47cb1cd6875e`）
  - `#412`：`20261218060000_project_fund_plan_core`（SHA256 `f76dad046113a1830d118f3e3182e49b87b39f49d69ec14b0eaa67ae3212b15a`）
- **正式规格与文档同步**：
  - 新增 [`docs/specs/2026-12-18-project-fund-plan.md`](../specs/2026-12-18-project-fund-plan.md)
  - 修订 [`docs/specs/approvals-and-notifications.md`](../specs/approvals-and-notifications.md)（补齐合同付款 6 岗含副总经理）

---

## 1. 交付范围摘要

1. **阶段 0（前置基础修复与规格定稿，迁移 `#411`）**
   - 修复 `affiliate-contract-payment-capacity.ts` 中 `orderConfirmedSignedSettlements` 降序数组误取 `.at(-1)`（最早一期）的历史缺陷，修正为 `[0]`（最新一期）并补回归单测。
   - 放开表内合同直付（`contract_due`）与全部表外（`affiliate`）付款的「一次性撤回未付余额」能力：扩展 `PaymentRequest_remaining_withdrawn_cents_check`，升级 `jg_guard_payment_remaining_withdrawal_v1()` 并新增 `ProjectAffiliatePaymentFact_withdrawn_remainder_guard`（表外存在 `pending_confirm` 实付事实时数据库层硬拦截），同步修复 `contract_due` 与表外占额释放/核销上限计算。
2. **阶段 1（《项目资金计划表》核心闭环 MVP，迁移 `#412`）**
   - **数据模型与数据库触发器**：新增 `PaymentPlan`、`PaymentPlanItem`（纳入业务归零 `protectedTables`），`PaymentRequest` 增加可空索引外键 `paymentPlanId`；数据库层硬禁表外 `contract_advance`、强制正数金额与删除守卫；采用 `pg_get_functiondef` + fail-closed 精确锚点替换原生升级 4 个实付/分摊数据库守卫函数（`jg_assert_registered_payment_write_authority`、`jg_registered_payment_source_matches`、`jg_guard_approved_request_payment_allocation_v1`、`jg_registered_payment_funding_insert`），回收 `PUBLIC` 执行权并授最小权限予 `jiangkong_runtime`。
   - **权限红线与脱敏口径**：建表/提交/撤回严格排除 `finance_staff`（出纳）与 `finance_accountant`（会计）；按角色实施 `full / affiliate_only / hidden` 三级余额脱敏（`hidden` 响应树零余额数值，`affiliate_only` 隐藏我方账户余额，`full` 提供双口径测算：仅扣本期剩余 & 扣全站同账户既有已批待付及其他在审计划后的综合净剩余；未知余额保持 `null` 展示「待登记」绝不当 `0`）；汇总留档 **A4 多页表格《项目资金计划审批单》PDF** 严格脱敏绝不打印公司银行或公共现金实时余额。
   - **并联审批、通知与工作台闭环**：按表内包含合同类型动态合并 5–7 个并联岗位（每人仅签 1 次），支持手写签名冻结、发起人密码自审、委托/转审、超时催办、复用 `"payment"` 域短信模板（零新增模板）、审批人离职与调岗影响校验；提交/终审按全局确定性升序锁序加锁防超付防死锁；审批通过后表内子单直通出纳/公共现金实付待办，表外子单分流至施工企业待登记实付清单；单笔子单查审批单透明穿透父计划 PDF，批量合并打印按父审批实例去重。
   - **前端桌面端与 375px 移动端**：新增 `PaymentPlanListPage`、`PaymentPlanFormPage`（选项目批量勾选合同、一键设拟出款账户、草稿箱、驳回态 4 态额度体检一键修复）、`PaymentPlanDetailPage`（375px 折叠余额总览卡 + 表内/表外分块 + 紧凑 3 层明细卡 + 吸底签批条）；出纳工作台与付款列表/详情补齐「来自资金计划」穿透标签与「原计划拟出款账户（参考）」提示；接入 `business-entry-definition` 双场景与全站 11 步发布清单。

---

## 2. 完整验证证据

| 检查项 | 候选 / 环境 | 结果 | 实测输出摘要 |
| --- | --- | --- | --- |
| `pnpm --filter @jiangkong/shared-domain test && typecheck && lint && build` | 本地 | PASS | 47/47 测试文件、385/385 用例通过，0 错误 |
| `pnpm --filter @jiangkong/api typecheck && lint && build` | 本地 | PASS | 0 错误 |
| `pnpm --filter @jiangkong/api` 相关回归 Jest（39 套件） | 本地 | PASS | 39/39 套件、574/574 用例通过（含 `payment-plan`、`payment-remainder-withdrawal-phase0`、`project-fund-plan-migration`、审批/PDF/待办/离职调岗回归） |
| `pnpm --filter @jiangkong/web-admin typecheck && lint && check:ui && build` | 本地 | PASS | `check:ui` 扫描 331 文件 0 违规，Vite 构建 0 错误 |
| `pnpm --filter @jiangkong/web-admin test` | 本地 | PASS | 全量 Vitest 420/420 文件、2869/2869 用例通过 |
| `node scripts/inspect-release-manifests.mjs --check` | 合入 `16cf270a4` 后 | PASS | 1038 路由、940 包装、592 页动作 0 blockers、0 unclassified、POL-21 15/15、POL-23 ready、能力矩阵 0 blockers |
| `pnpm check:migration-baseline` | 合入 `16cf270a4` 后 | PASS | `expectedDirectoryCount: 412`、`terminalMigration: 20261218060000_project_fund_plan_core`、`drift: []` |
| `pnpm test:ci-orchestration` + `business-zeroing-tool.test.cjs` | 本地 | PASS | CI 编排 293/293、业务归零保护 75/75 通过 |
| `pnpm check:business-language && pnpm check:architecture-boundaries` | 本地 | PASS | 1865 源码文件 0 新增违规 |
| `pnpm verify:verification-tier:local` | 合入 `16cf270a4` 后 | PASS | 自动计算 `T1` |
| **真实隔离 PostgreSQL 16 端到端闭环实测** | 一次性 `postgres:16` 容器 + 非超管 `jiangkong_runtime` | PASS | 全量应用 412 条迁移 + Task16/27；验证 4 函数升级与 `PUBLIC` 回收/`jiangkong_runtime` 授权、出纳建表 403、余额三级脱敏、并发双提防超付（1 胜 1 拦）、驳回释放 → 删行重提（`abandoned`）→ 密码自审 → 7 岗合并并联终审 → 3 笔表内实付穿透 4 DB 触发器入账 → 2 笔直付/表外一次性撤回未付余额 → 汇总 A4 PDF 归档（208,274 字节、HTML 零余额泄露、未签字董事长直接及子单穿透下载 200、无关员工 403）；容器与匿名卷 `cleanupVerified: true`，`docker ps -a --filter "name=jiangkong-"` 为空 |

---

## 3. 未覆盖边界与后续计划

- **生产发布未执行**：本回执仅覆盖代码开发、本地/真库验收与 PR 合入 `main`；待所有者明确确认生产发布窗口后，再执行生产备份、迁移 `#411/#412` 与脱机包发布并更新 `PROGRESS.md`。
- **阶段 2 体验增强（留作试跑 1–2 周后迭代）**：出纳工作台按资金计划批次分组汇总视图、合同详情页在途资金计划穿透卡片、批量合并打印跨单据可视化提示等。
