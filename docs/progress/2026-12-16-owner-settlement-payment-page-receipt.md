# 2026-12-16 「业主结算与收款」一步登记与经营控制对照页（迁移 #404）T1 验证回执

- **日期**：2026-12-16
- **验证分档**：`T1`（自动触发：数据库迁移 `#404`、Prisma Schema、权限与结算/付款核心路径）
- **目标分支**：`feat/owner-settlement-payment-page`（基线 `origin/main` @ `5e1203d2f615853156a4fe8f0815da0f3f9501c5`）
- **整合来源提交**（均经 `verifier` 独立复核，31 个业务/测试文件零冲突）：
  - `owner-ledger-api`（`swarm-owner-ledger-api-cf6efbab` @ `92031c2d2` → 整合为 `ca2a03428`）
  - `owner-ledger-ui`（`swarm-owner-ledger-ui-6f8fe362` @ `9a0837fa8` → 整合为 `2d4c2fe13` + `d339fdf21`）
  - 集成阶段收口：补全 `OwnerSettlementPaymentPage.vue` 写操作实时服务端能力前置校验（`uploadOwnerSettlementFileWithCapability`、`recordOwnerSettlementWithCapability`、`uploadOwnerPaymentVoucherWithCapability`、`recordOwnerPaymentWithCapability`、`downloadOwnerVoucherWithCapability`），同步刷新全站发布清单与能力矩阵
- **数据库迁移基线**：`403` → **`404`**（新增 `20261216180000_owner_settlement_payment_1step_and_history`，SHA256 `14ca6c1736beeaff25417616b38d9ce76b9bab1b5a142e09af3a547128021b09`）

## 1. 改动范围摘要

1. **共享权限与导航准入（`packages/shared-domain`）**：
   - 新增 `OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES`（合同部/预算部/综合部/财务部共 9 个业务岗位，明确排除 `super_admin`），扩展 `project.owner_settlement.record` 与 `project.upstream_fund_fact.record` 权限集合。
   - 新增 `OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS`（15 个管理及业务阅读岗位，排除 `super_admin`）及导航准入项 `owner_settlement_payments`，完整保留 `historical_operating_takeover` 兼容入口。
2. **数据库不变式升级（迁移 `#404`）**：
   - `ProjectOwnerSettlementEntry` 新增可空列 `periodLabel`（期次/说明）与 `remark`（备注）；放开 `requireProjectOwnerSettlementSource()` 中仅针对早于 `operatingLedgerEffectiveDate` 的历史期次拦截，完整保留项目锁、经营账已启用校验、金额/主体/凭证 SHA-256 严格一致与累计非负冲减防线。
   - `ProjectUpstreamFundFact` 新增可空列 `periodLabel` 并纳入触发器不可变守卫，保留 `DELETE`/只追加保护；仅对书面已确认的 `owner_payment_to_affiliate` 放开手写签名快照可选，其他所有对上资金事实类型继续保持严格手写签名约束；相关数据库函数均固定 `SET search_path` 并执行 `REVOKE ALL ... FROM PUBLIC`。
3. **后端聚合读模型与一步登记入账接口（`services/api`）**：
   - `GET /projects/:projectId/owner-settlement-payments`：采用 4 位小数 BigInt 精确算术汇总 `OperatingFact` / `OperatingImpactEntry`（业主累计结算/付款/应收，以及表内+表外下游累计结算/实付、超结/超付差额与布尔预警），并返回期次明细与服务端动作能力（`canRecordSettlement`、`canRecordPayment`、`canReverseSettlement`）。
   - `POST /projects/:projectId/owner-settlements`：向后兼容 `ProjectOperatingOverviewPage.vue`，新增 `periodLabel`/`remark` 及可选 `confirmationPassword` 核验。
   - `POST /projects/:projectId/owner-payments` 与 `POST /projects/:projectId/owner-payments/file-uploads`：强制 9 岗位 RBAC、本人登录密码核验、上传人自持生效凭证校验、幂等键保护、一步确认并直接入账 `OperatingFact` 及 `AuditLog`；纳入 `PROJECT_FINANCE_WRITE_ACTIONS` 运营写冻结分类。
4. **前端「业主结算与收款」独立页面与导航切换（`apps/web-admin`）**：
   - 新增 `/业主结算与收款`（`OwnerSettlementPaymentPage.vue`），替换侧边栏与全局命令面板中的「历史经营接管」位置，原 `/历史经营接管` 继续作为非侧边栏兼容路由保留；`ProjectOperatingOverviewPage.vue` 增加「前往业主结算与收款」快捷入口。
   - 页面展示 3 张经营控制对照卡片（结算经营控制、付款经营控制含 `⚠️ 已超结` / `⚠️ 已超付` 预警、业主应收与 BigInt 回款率）、2 个 `<JgLedgerTable>` 期次台账（支持 `历史期次` / `冲减` 标签与受控私有凭证预览/下载），以及一步登记密码确认弹窗（内联 `<t-alert theme="error">`）。

## 2. 真实隔离 PostgreSQL 16 验证证据（`owner-ledger-api` 实跑 + `verifier` 复核）

- **环境**：本地一次性 `postgres:16` 容器（`--pull=never`，`127.0.0.1` 本机回环；验证完毕已彻底移除容器与匿名卷，`docker ps -a` 确认 0 残留）。
- **迁移与受限角色实测**：在数据库所有者与受限非超管角色 `jiangkong_runtime` 下完整按序应用全部 404 份迁移并通过以下断言：
  - 早于 `operatingLedgerEffectiveDate` 的历史期次业主结算入账成功（`isBeforeOperatingLedgerEffectiveDate: true`）；
  - `contract_staff` 负数冲减原结算成功，且超额冲减（导致累计为负）被数据库与事务防线拒绝；
  - `budget_staff` 无手写签名一步登记历史期次业主付款成功并立即计入经营账；
  - `OperatingSourceReplayService.compareProject` 全量对账重放返回 `consistent: true`、0 差异；
  - `getOwnerSettlementPaymentOverview` 汇总口径与重放结果完全一致；
  - `ProjectUpstreamFundFact_business_check` 继续拒绝无手写签名的 `affiliate_deduction`，`periodLabel` 触发器不可变守卫与 `ProjectOwnerSettlementEntry` 只追加防线均生效。

## 3. 整合分支全量合并验证结果

在整合分支 `feat/owner-settlement-payment-page` 上完成全站清单刷新与能力前置校验收口后实跑：

| 检查项 | 结果 | 详情 |
| --- | --- | --- |
| `shared-domain` 测试与类型检查 | PASS | `45 / 45` 测试文件、`370 / 370` 用例通过，`tsc --noEmit` 0 错误 |
| API 针对性 Jest 回归（8 套件） | PASS | `249 / 249` 用例通过（含 `owner-settlement-payment-migration-404`、`project-owner-settlement-payment`、`project.controller`、`project-operating-source.adapter`、`operational-write-freeze.classification`、`project-stage-d-capability.controller`、`project.service`、`project-upstream-fund-fact`） |
| API `typecheck` & `lint` & `build` | PASS | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck`、`lint`、`nest build` 0 错误 |
| Web Admin 针对性 Vitest 回归（9 文件） | PASS | `283 / 283` 用例通过（含 `owner-ledger.api`、`owner-settlement-payment-page`、`routes/index`、`jg-command-palette`、`navigation-work-item-badges`、`business-navigation`、`project-operating-overview.structure`、`project-operating-overview-tab-deeplink`、`core-flow-read.api`） |
| Web Admin `typecheck` / `lint` / `check:ui` | PASS | `vue-tsc --noEmit`、`eslint` 0 错误；全站 310 个样式/模板文件 0 零容忍违规、0 棘轮超限 |
| 数据库迁移基线校验 | PASS | `pnpm check:migration-baseline`：`expectedDirectoryCount: 404`，`drift: []` |
| 全站 10 份发布清单核验 | PASS | `pnpm inspect:release-manifests --skip-build`：983 路由、880 封装/965 绑定、556 页面动作、983 路由分类（0 未分类）、用户可填写入口清单（业务动作 540 / 技术动作 13 / 阻塞 0）、合同工作台矩阵 `matched`、POL-21 15/15 主线、POL-23、合同写权限清单、能力矩阵全部 `ready`，0 阻塞、0 差异 |
| CI 编排与架构边界门禁 | PASS | `pnpm test:ci-orchestration`：`293 / 293` 通过（含 `architecture-boundaries` 0 退化） |
| 变更分档校验 | PASS | `pnpm verify:verification-tier:local`：自动计算 `T1` |

## 4. 未覆盖边界与后续步骤

- 本回执覆盖合并前整合分支全量验证与本地真实 PG 16 验证；GitHub PR CI 门禁与合并后 `main` 全量 CI 将在 PR 阶段自动跑完。
- 生产环境尚未发布，待所有者明确确认合并 PR 及正式发布后再更新 `PROGRESS.md` 并补录生产实机上线回执。
