# Issue #618 T1 验证回执：清理历史合同接管与经营账界面中的 A/B/C 分级概念与残留交互

- **日期**：2026-12-09
- **关联 Issue**：`#618`
- **工作分支**：`refactor/618-remove-abc-levels`
- **代码基线（本地实现提交）**：`25f1e86c12b874a0acc1cbd9dd1122057e1ed8b5`（基于 `origin/main` `d882bb3a52d3b164917978f9cd9aae6a7c2191ab`）
- **验证分档**：`T1`（`pnpm verify:verification-tier:local` 因涉及 `services/api/src/necessary-expense-reserve/necessary-expense-reserve.domain.ts` 中的 `expense` 关键词自动计算为 T1）
- **变更性质**：无数据库 Schema 变更、无 Prisma 迁移；保留 `ContractTakeover.takeoverLevel` 与 `OperatingFact.evidenceLevel` 底层只读历史兼容，全面移除全站用户可见的 A/B/C 分级概念与手选交互。

## 核心改动摘要

1. **付款合同下拉提示**（`apps/web-admin/src/pages/contracts/contract-business-options.config.ts`）：去除 `${contract.takeoverLevel ?? "-"}级` 前缀，统一展示业务接管状态。
2. **历史合同接管遗留分级死代码**（`apps/web-admin/src/pages/contracts/contract-takeover.config.ts`）：清理 `takeoverLevelOptions`、`takeoverLevelLabel`、`takeoverSuggestedLevelLabel`、`suggestTakeoverLevel`、`takeoverLevelSelectionHint`、`takeoverLevelReviewText`、`takeoverLevelRiskText` 等分级辅助函数及对应单测。
3. **争议冻结资金 & 收尾与质保预留金**（`ProjectFundDisputeWorkbenchPage.vue`、`NecessaryExpenseReserveWorkbenchPage.vue` 及对应后端 `*.domain.ts`）：移除表单中的「证据等级」下拉框与手机详情里的「证据等级」展示，更新业务规则说明文案；后端 `evidenceLevel` 改为可选并默认填充 `"A"`（保持对显式传 `"A"`/`"B"` 的兼容，继续拒绝 `"C"`）。
4. **施工企业扣款对账（清分工作台）**（`clearing-entry-definitions.ts`、`ClearingWorkbenchPage.vue`、`clearing.api.ts`、`clearing.service.ts`）：移除普通清分事件表单中的「证据等级」选择项，更新「实名核验汇总依据」及权威来源提示文案；后端普通事件省略 `evidenceLevel` 时创建默认 `"A"`、修订保留原有 `"B"` 以防静默绕过独立实名核验，权威汇总来源（`ROLE_SUMMARY`）继续由服务端自动派生 `"B"` 并保留独立核验内控。
5. **老项目期初补录 & 项目经营总览**（`packages/shared-domain/src/operating-takeover.ts`、`operating-takeover.utils.ts`、`operating-takeover.service.ts`、`operating-takeover-excel.service.ts`、`ProjectOperatingTakeoverPage.vue`、`ProjectOperatingOverviewPage.vue`）：
   - 12 个补录场景定义与导出 Excel 模板移除「证据等级」字段与 `c_level_is_gap_only` 规则。
   - 后端补录预检/落库默认 `evidenceLevel = "A"`，对显式或旧模板传入的 `"C"` 拒绝并提示「老项目期初补录不再支持缺口暂存，请凑齐业务凭证后再正式录入」；已激活或历史落库 C 级行保持只读兼容。
   - 页面移除历史应付与资金资料里的「A 级 / B 级 / C 级缺口」列、行明细「证据」分级列与弹窗 A/B/C 文案，并将项目经营总览里的「A 级事实 / B 级事实 / C 级缺口」合并为无分级展示。
   - 同步更新 `docs/product/manifests/web-page-actions.json` 中 5 个改动页面的 `sourceLine` 行号。

## 本地验证命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 全站用户可见文案零残留扫描 | `rg -n 'A级\|B级\|C级\|A 级\|B 级\|C 级\|接管等级\|证据等级\|逐笔可靠事实\|受控汇总事实\|历史资料缺口' apps/web-admin/src packages/shared-domain/src/operating-takeover.ts --glob '!**/*.test.ts'` | **通过（0 命中）** |
| shared-domain 构建 + 测试 + 类型 + 规范 | `pnpm --filter @jiangkong/shared-domain build && test && typecheck && lint` | **通过（39/39 文件，305/305 用例）** |
| Web Admin 单元测试 + 类型 + 规范 + UI 治理 + 构建 | `pnpm --filter @jiangkong/web-admin test && typecheck && lint && check:ui && build` | **通过（249/249 文件，1984/1984 用例）** |
| Web Admin E2E 类型检查 | `pnpm --filter @jiangkong/web-admin exec tsc --project tsconfig.e2e.json --noEmit` | **通过** |
| API 关联领域单测（争议/预留/清分/接管/定义） | `pnpm --filter @jiangkong/api exec jest --config jest.runtime.config.cjs --runTestsByPath ...`（共 24 个 spec） | **通过（24/24 套件，229/229 用例）** |
| API 类型检查 + 规范检查 + 构建 | `NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter @jiangkong/api typecheck && lint && build` | **通过（0 error / 0 warning）** |
| 中文业务语言与英文错误守卫 | `node scripts/check-business-language.mjs && pnpm --filter @jiangkong/api check:business-errors` | **通过** |
| 业务归零安全守卫 | `env -u NODE_PATH node --test services/api/scripts/business-zeroing-tool.test.cjs` | **通过（74/74 用例）** |
| 隔离 PG16 合同接管核心门禁 | `node services/api/prisma/run-contract-simple-takeover-local.cjs`（候选 SHA `25f1e86c1`，`postgres:16`，355 表） | **通过（6/6 用例，16.9s，容器已自动清理）** |
| Playwright P0 浏览器冒烟 | `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | **通过（15/15 通过，2 跳过，0 失败，12.9s）** |
| 本分支受影响发布清单核验 | `inspect-whole-site-page-action-manifest --check`、`inspect-whole-site-route-usage-manifest --check`、`inspect-user-fill-entry-inventory --check --require-ready`、`inspect-contract-workbench-capabilities`、`inspect-whole-site-capabilities`、`inspect-pol21`、`inspect-pol23`、`inspect-contract-mutation-authority` | **全部通过（446 actions / 0 blockers，879 routes / 0 unclassified，437 业务动作 / 0 阻塞，POL-21 15/15，POL-23 ready）** |

## 未覆盖边界与上游基线提醒

1. **上游 `main` 基线已知阻塞（非 #618 引起）**：`origin/main` 最新提交 `d882bb3a5`（PR `#646`，`fix/external-contract-application-ui-dto`）修改了 `apps/web-admin/src/api/external-contract-application.api.ts`（+145 行），未同步更新 `docs/product/manifests/web-api-wrappers.json`，并使其 2 个只读包装的 `returnProvenance` 变为 `unverified`，已导致 `main` 分支 CI 运行 `#48314195440` 的 `Build and smoke gates` 与 `Release gates` 失败。本分支未修改该文件，待 `main` 修复 `#646` 清单漂移后，全站 `pnpm inspect:release-manifests --skip-build` 即可一并转绿。
2. **历史 POL-279 / POL-280 旧版分段迁移脚本**：`run-pol279-necessary-expense-reserve-local.cjs` 与 `run-pol280-project-fund-dispute-local.cjs` 仍引用旧版 `local-staged-ci-dynamic.cjs` 分段夹具，在第 221 号迁移（`20261110020000_contract_direct_archive_intent_source_v1`）处因上游历史夹具限制中止，不属于 #618 改动引入（#618 未修改任何迁移或数据库结构）。必要费用准备与争议资金的领域规则、权限与文件访问均已由 Jest 套件完整覆盖，隔离 PG16 全表结构与合同接管端到端已由 `run-contract-simple-takeover-local.cjs` 验证通过。
3. **本机未触碰生产**：本次仅在本地临时 worktree 分支完成实现、测试与提交，未推送远端、未合 PR，也未对 `jgzg-prod` 生产服务器、数据库或 COS 执行任何操作。
