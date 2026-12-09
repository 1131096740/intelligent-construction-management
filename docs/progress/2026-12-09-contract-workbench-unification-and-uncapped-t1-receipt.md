# 合同工作台统一改造、对上历史接管、全入口无固定总价与全口径合同总台账（#626–#629 T1 验收回执）

- **日期**：2026-12-09
- **关联工单**：`#625`（总单）→ `#626`、`#627`、`#628`、`#629`
- **变更分档**：`T1`（触碰 `contract-takeover`、`contract`、`payment`、`contract-ledger`、`approval` 资金/权限/状态机与核心台账路径）
- **分支 / 代码候选 SHA**：`feat/626-upward-simple-takeover`（基于 `origin/main` `820e142ed`；四笔小步提交 `028699ced` → `6fd8d91a8` → `90a4c3236` → `435f19033`，**零数据库迁移**）

## 1. 本阶段四项改造摘要

1. **#626 对上历史合同接管（`028699ced`）**
   - 放开极简历史合同接管支持 `upward`（施工企业 ↔ 我方参与公司）；新增 `GET /contract-takeovers/simple/project-parties` 供合同专员安全读取项目施工企业与我方参与公司，不暴露项目经营总览。
   - 自动分配 `DS-YYYY-NNN` 编号，冻结 `historicalUpwardAuthority`，历史期初按「历史已结 / 历史已收（施工企业已付我方）」入账。
   - 严守隔离红线：对上合同不入下游合作单位档案 `BusinessParty`、经营投影仅记 `receivable_increase`（`projectConsolidation: "exclude_internal"`，不记 `confirmed_cost` / `payable_increase`）、付款申请交易层硬拦截对外付款。
2. **#627 全合同入口支持「无固定总价」与全站文案收口（`6fd8d91a8`）**
   - 表内新签与历史合同接管新增 `固定总价 / 无固定总价` 切换；选「无固定总价」落库 `amountLimitType = "unlimited"`、`amountYuan = null`（绝不写 `¥0.00`），允许仅填单价或留空清单。
   - 预付款红线：无固定总价合同默认禁止发起合同预付款；若合同明确填写 `advanceLimitYuan` 固定上限，则允许在上限内申请并由后端事务在提交、审批、执行三处硬控额。
   - 审批风控：`calculateContractOwnerRisk` 独立统计 `uncappedDownstreamContractCount` 且不计入固定下游总额，在送审与审批页显著提示敞口风险。
   - 全站合同表单、详情、HTML/PDF 模板、审批单 PDF、短信提醒与 Excel 导出统一收口为「无固定总价」。
3. **#628 三入口并列统一、新增独立已签补录专页与菜单收口（`90a4c3236`）**
   - 新增独立全页 `/合同工作台/已签补录`（[SignedContractRecordPage.vue](../../apps/web-admin/src/pages/contracts/SignedContractRecordPage.vue)），内设 3 个平级独立页签（表外合同补录 / 对上合同补录 / 业主主合同登记与补充协议），完全独立于 `/项目经营`。
   - 权限修复与隔离：`shared-domain` 新增 `signed_contract_record`（严格派生自后端动作表，不写死角色），放行 `GET /projects/:projectId/affiliate-business-facts` 给 `contract_staff`，同时 `GET /projects/:projectId/operating-funds-overview` 与 `/项目经营` 仍对 `contract_staff` 返回 403 严格拦截。
   - 合同工作台顶部升级为 3 个对称下拉入口（新建合同（送审） / 已签合同补录 / 历史合同接管），补录下拉用分隔线区隔「业主总包主合同（不属对上合同）」；四处页壳、看板按钮与来源徽标（`新签送审` / `已签补录` / `历史接管`）完全同源统一；左侧「合同岗」菜单收口为精确 5 项。
4. **#629 升级 `/合同台账` 为全口径已入账合同总台账（`435f19033`）**
   - 扩展 `ContractRelationshipLedgerService` 支持 `sourceMode`、`keyword`、`dateFrom`/`dateTo`、`sort` 筛选，并为 4 类已入账合同统一输出确定性 `sourceMode`。
   - 升级 `GET /contract-relationship-ledger/export`：导出全口径筛选结果（含 `合同分类`、`入账来源`、`合同/业务名称`、`无固定总价` 文案与完整审计日志）。
   - `/合同台账` 对全部合同全貌岗位挂载 [FullContractLedgerPanel.vue](../../apps/web-admin/src/pages/contracts/components/FullContractLedgerPanel.vue)（4 张独立分口径小计卡 + 分类/来源/项目/关键词/日期/排序筛选 + 导出），纯 `employee` 摘要岗保留原有脱敏摘要回退。

## 2. 本地验证结果（绑定干净代码候选 SHA `435f19033fda592b729d2efe2a8ec56651f0b0d8`）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享领域构建与全量单测 | `pnpm --filter @jiangkong/shared-domain build && pnpm --filter @jiangkong/shared-domain test` | **39/39 文件，305/305 用例通过** |
| 后端类型、代码规范、错误规范与生产编译 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api check:business-errors && pnpm --filter @jiangkong/api build` | **0 错误通过（扫描 1114 个生产文件）** |
| 后端受影响模块 Jest 单测 | 覆盖 `contract-html-document/`、`contract-takeover/`、`payment/contract-advance-capacity.spec.ts`、`payment/payment-request.service.spec.ts`、`payment/payment-read.service.spec.ts`、`contract/contract-owner-risk*.spec.ts`、`contract/contract-read.service.spec.ts`、`contract/contract-ledger-export.spec.ts`、`contract/contract-supplement-convergence.spec.ts`、`contract-ledger/contract-relationship-ledger.*.spec.ts`、`contract-ledger/upward-amount-notification.service.spec.ts`、`external-contract-application/`、`project/project.controller.spec.ts`、`project/project-affiliate-business.service.spec.ts` | **全部通过（0 失败）** |
| 隔离 PostgreSQL 16 真库端到端验证 | `node services/api/prisma/run-contract-simple-takeover-local.cjs`（绑定干净提交 `435f19033fda592b729d2efe2a8ec56651f0b0d8`） | **PASSED（6/6 用例，10.0s，`worktreeClean: true`，`serverVersionNum: 160016`，`publicTables: 353`，一次性容器 0 残留）** |
| 前端类型、规范、UI 门禁、Vitest 与 Vite 生产构建 | `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui && pnpm --filter @jiangkong/web-admin exec vitest run src/routes/ src/pages/contracts/ src/pages/projects/components/ src/components/UpwardContractAmountPanel src/pages/payments/payment-list.config.test.ts && pnpm --filter @jiangkong/web-admin build` | **全部通过，Vite 生产构建成功** |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | **自动分档 T1，声明校验通过 ✓** |

## 3. 风险、回滚点与未覆盖边界

- **零数据库迁移**：本次全部改造复用既有数据库结构（`ContractVersion.amountLimitType`、`draftData`、`ContractTakeover`、`ProjectAffiliateContractFact`、`ProjectAffiliateCompanyContract`、`ProjectOwnerContract`），不涉及任何 Prisma 迁移或生产表结构变更。
- **回滚方式**：如上线后需回滚，可直接按单人运维手册回退 `jgzg-prod` 至上线前记录的稳定 SHA，无需数据库回滚脚本。
- **未覆盖边界**：真实浏览器的完整 Playwright 全流程回归及全仓 CI 矩阵将在所有者确认推送分支、开启 PR 后由 GitHub Actions 统一跑通；本次尚未推送远端、未提 PR、未触碰生产服务器 `jgzg-prod`。
