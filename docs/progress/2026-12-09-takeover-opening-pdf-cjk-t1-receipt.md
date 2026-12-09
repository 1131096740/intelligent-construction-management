# 历史合同接管中文 PDF 与报销单作废约束双项热修（T1 验收回执）

- **日期**：2026-12-09
- **变更分档**：`T1`（触碰 `services/api/src/contract-takeover/` 合同归档与 `services/api/src/expense-claim/` 报销单作废终态）
- **分支 / 候选 SHA**：`fix/takeover-opening-evidence-pdf-cjk`（基于 `origin/main` `a6456d3d6`；代码提交 `a5525559e` + `aea7207e5`，**零数据库迁移、零前端改动**）

## 1. 生产只读日志确认与双项根因

1. **历史合同接管主管复核 500 报错（`10:15:07`、`10:16:39`）**：
   - `jgzg-prod` 日志：`Error: WinAnsi cannot encode "新" (0x65b0)`，指向 `buildOpeningSettlementEvidencePdf` → `ContractSimpleTakeoverService.approveReview`。
   - **根因**：结算型历史合同在历史已结金额 `> 0` 且合同编号含中文或中文标点（如 `YNTT1（新运粮河分洪）-2025(分)-001`）时，自动生成《历史期初结算确认依据》PDF 使用了 `pdf-lib` 默认 WinAnsi 字体（Helvetica），遇到中文字符直接抛出未捕获异常。
2. **退回/驳回报销单点击「放弃申请」500 报错（`09:32:36`、`09:42:49`、`09:55:54`，`BX-20261208-002` 与 `BX-20261208-003`）**：
   - `jgzg-prod` 日志：PostgreSQL `23514` 违反检查约束 `ExpenseClaim_void_tuple_check`。
   - **根因**：`ExpenseClaimService.abandonReturnedClaim` 将单据更新为 `status: "voided"` 与 `voidedAt: now` 时，漏写了 `voidedByUserId: actorUserId` 和 `voidReason: reason`，触发数据库表级约束（要求 `voidedAt`、`voidedByUserId`、`voidReason` 必须同时为空或同时非空）。同时复查了零星采购、项目费用、结算与历史合同接管的全部放弃/作废写路径，其余模块均已写齐对应三元组。

## 2. 修复范围

1. [contract-simple-takeover.service.ts](../../services/api/src/contract-takeover/contract-simple-takeover.service.ts)：
   - 将 `buildOpeningSettlementEvidencePdf` 改为 `pdfkit` + 仓库内置思源黑体（`services/api/assets/fonts/NotoSansSC-Regular.otf`，内存缓存 Buffer），支持中文、全角/半角标点与自动换行；
   - `approveReview` 读取期初已付金额时同步计入 `historicalAdvancePaidCents`。
2. [expense-claim.service.ts](../../services/api/src/expense-claim/expense-claim.service.ts)：
   - `abandonReturnedClaim` 更新 `ExpenseClaim` 时补齐 `voidedByUserId: actorUserId` 与 `voidReason: reason`。
3. 回归测试：
   - [contract-simple-takeover.service.spec.ts](../../services/api/src/contract-takeover/contract-simple-takeover.service.spec.ts)：新增中文与全角括号编号复核回归用例（修复前红灯复现 `WinAnsi cannot encode`，修复后绿灯并通过 `pdf-lib` 解析校验）；
   - [contract-simple-takeover.e2e.pg.spec.ts](../../services/api/src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts)：专业分包历史合同接管 PG16 端到端用例覆盖中文与全角括号编号，断言合同编号与 `ContractTakeoverSettlementEvidence` 落库；
   - [returned-abandonment.spec.ts](../../services/api/src/returned-abandonment.spec.ts)：收紧报销单放弃单测断言，强制核验 `voidedAt`、`voidedByUserId`、`voidReason` 完整写入（修复前红灯复现，修复后绿灯）。

## 3. 本地验证结果（绑定代码候选 SHA `aea7207e5556895638cd188dc9dea26d0575917e`）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 合同接管、费用报销与放弃回归单测 | `pnpm --filter @jiangkong/api exec jest src/returned-abandonment.spec.ts src/expense-claim/ src/contract-takeover/ --testPathIgnorePatterns='\.pg\.spec\.ts$'` | **36/36 活动套件，623/623 活动用例通过（4.5s）** |
| 后端类型、代码规范与编译构建 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api build` | **0 错误通过** |
| 隔离 PostgreSQL 16 历史接管 E2E | `node services/api/prisma/run-contract-simple-takeover-local.cjs` | **PASSED（4/4 用例，10.3s，`worktreeClean: true`，一次性容器自动清理）** |
| 隔离 PostgreSQL 16 报销单 `ExpenseClaim_void_tuple_check` 真库校验 | 在一次性 `postgres:16` 容器安装原始 `ExpenseClaim_void_tuple_check` / `proxy_tuple_check` / 外键约束，对编译后 `dist/expense-claim/expense-claim.service.js` 验证缺字段触发 `23514`、修复后项目报销（`BX-20261208-002` 同形）与非项目代办报销（`BX-20261208-003` 同形）均成功作废并写齐三元组与审计日志 | **PASSED（`constraintVerified: true`，`leakedVolumes: 0`）** |
| CI 编排与门禁清单守卫 | `pnpm test:ci-orchestration` | **266/266 通过** |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | **自动分档 T1 ✓** |

## 4. 未覆盖边界与上线提示

- 当前线上 `jgzg-prod` 已上线 `5f42765e1`（371 迁移基线），本分支基于最新 `origin/main`（`a6456d3d6`），**零数据库迁移、零前端改动**；待所有者确认推送并提 PR 跑通 GitHub Actions 全量 CI 后，可按标准流程仅更新后端并保留完整回滚点。
- 本次尚未推送远端、未建 PR，也未对生产服务器 `jgzg-prod` 执行任何写入或重启操作。
