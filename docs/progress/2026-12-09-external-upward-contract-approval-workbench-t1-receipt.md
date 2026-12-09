# 表外/对上新签用印前审批、业主主合同、付款工作台与合同入口改造（T1 验收回执）

- **日期**：2026-12-09
- **变更分档**：`T1`（新增 3 份数据库迁移 `#374`–`#376`、改动 `PaymentRequest` 可空合同绑定与付款容量事务校验、新增 `ExternalContractApplication` 审批与归档成账事务、扩展 `ProjectOwnerContract` 与合作单位自动入库逻辑）
- **分支 / 基线 / 候选 SHA**：
  - 分支：`feat/external-upward-contract-approval-and-workbench`
  - 已合并最新 `origin/main`：`010c05be2`（线上 `6f61ac10a` / 373 迁移基线，含 `finance_accountant` 会计/出纳职责拆分）
  - 经完整验证的候选代码 SHA：`bc60cb8604571c1a84c9e5dd0de916035e84edeb`（含提交 `42fe487e0` → `abfc2093c` → `9f5486342` → `a4240313e` → `fdc19698c` → `79342a7bd` → `3c346fe97` → `bc60cb860`）
  - 数据库迁移基线推进：`373 → 376`（全部为向前增补型 DDL，未改动任何 SHA-256 锁定旧表或 `jg_file_business_binding_columns()`）：
    - `#374` `20261209180000_batch1_party_categories_owner_contracts_director_record`
    - `#375` `20261209181000_batch2_external_contract_approval_applications`
    - `#376` `20261209182000_batch3_offbook_affiliate_payment_requests`

## 1. 业务范围与四批次交付内容

1. **Batch 1 — 合作单位自动入库多标签分类、合同部主管直接登记与「业主主合同」完整台账**：
   - `BusinessParty` 新增多标签分类字段 `categories`（支持同一下游单位同时叠加材料供应商 / 设备租赁商 / 劳务分包商 / 专业分包商 / 一般合作单位），在表内/表外合同正式生效归档或补录确认入账时自动入库并合并标签，不产生重复单位。
   - 开放 `contract_director`（合同部主管）直接补录表外合同、对上合同、业主主合同与补充协议，并在提交登录密码与自确认说明（`selfConfirmReason`）后一步自确认生效。
   - 补齐「业主主合同」及补充协议完整管理接口与前端面板（[OwnerContractPanel.vue](../../apps/web-admin/src/pages/projects/components/OwnerContractPanel.vue)），支持固定总价 / 暂估无上限、退回修改、撤回、作废与补充协议增减调额汇总。
2. **Batch 2 — 新签表外合同（`BW-YYYY-NNN`）与对上合同（`DS-YYYY-NNN`）用印前文档上传审批**：
   - 新增独立模型 `ExternalContractApplication` / `ExternalContractApplicationFile` 及模块 [external-contract-application.service.ts](../../services/api/src/external-contract-application/external-contract-application.service.ts)，允许直接上传未签合同草稿文档送审（不依赖在线合同文本生成器），复用表内合同同一套冻结审批链（`ContractApprovalRouteService`，终审为董事长/总经理或签）。
   - **表外合同（`outside`）**：审批通过后跳过综合部用印节点，直达待双签归档；合同专员/主管上传双签扫描件并经合同部主管确认归档后，在同一事务内生成已确认 `ProjectAffiliateContractFact`（`sourceMode = "approved_new_contract"`）、写入项目经营账并自动入库下游合作单位档案。
   - **对上合同（`upward`）**：明确施工企业为甲方、我方参与公司为乙方；审批通过后须经 `comprehensive_director` 线下用印确认，再上传双签扫描件并经合同部主管确认归档，在同一事务内生成已确认 `ProjectAffiliateCompanyContract`（`sourceMode = "approved_new_contract"`），严守三套账口径不记合并经营成本。
   - 已将 `ExternalContractApplicationController` 登记至运行时写边界白名单（`contract` 模块），并向 `contract_staff` 放行列表与本人/可见项目详情读取权限。
3. **Batch 3 — 付款工作台全面打通已生效表外合同「施工企业付款需求审批单」**：
   - 统一覆盖三类已生效表外合同来源：（1）新签送审归档表外合同（`approved_new_contract`）；（2）线下已签快捷补录确认表外合同（`post_sign_record`）；（3）历史接管已生效表外合同（`ContractVersion.signingSubjectType = "affiliate"`）。
   - 严格拦截对上合同发起付款，拦截表外合同发起预付款（`contract_advance`），事务内校验 `affiliate_settlement_fact`、`signed_settlement`（`outside_fact`）与 `affiliate_direct_payment` 可付额度上限与并发锁（单 CTE `lockPaymentRequestForUpdate`）。
   - 付款工作台、详情页与审批单 PDF（`施工企业付款需求审批单`）醒目标识「施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）」；接口层严格拦截我方出纳执行出款（`POST /payments/:id/executions` 返回 400），引导项目会计（`finance_accountant`）/财务主管跳转项目经营台账登记 `ProjectAffiliatePaymentFact` 并回写 `PaymentRequest.paidAmountCents` 与状态。
4. **Batch 4 — 合同工作台与项目工作台入口重组及全站发布清单对齐**：
   - 合同工作台重构顶部双下拉主入口：「新建合同（送审）」并列呈现表内 / 表外 / 对上新签送审；「登记已签合同（补录）」清晰区分线下已签快捷补录（表外 / 对上 / 业主主合同）与「历史合同接管（含财务期初核对）」。
   - 新增 [ContractWorkbenchClassificationHub.vue](../../apps/web-admin/src/pages/contracts/components/ContractWorkbenchClassificationHub.vue) 与项目工作台显眼「合同与业主主合同」页签（[ProjectContractsTabPanel.vue](../../apps/web-admin/src/pages/projects/components/ProjectContractsTabPanel.vue)），统一使用「施工企业」规范口径。

## 2. 真库回放期间提前拦截并修复的 3 项生产级隐患

1. **PostgreSQL 63 字节标识符截断冲突**：真库回放 `#375` 迁移时拦截到 `ExternalContractApplication_materializedAffiliateCompanyContractId_key` 与 `_fkey` 同被截断为 63 字节同名冲突；已统一缩短全部超长约束与索引名至 56 字节以内，并同步 `schema.prisma` `map` 与迁移哈希。
2. **写冻结边界未登记导致 503**：真实 HTTP 穿过全局 `OperationalWriteFreezeGuard` 时拦截到 `ExternalContractApplicationController` 返回 `503 OPERATIONAL_WRITE_FREEZE_ROUTE_UNCLASSIFIED`；已补登至 `operational-write-freeze.registry.ts` 并通过全部 20 项写冻结守卫单测。
3. **表外付款详情 `baseInfo` 展示瑕疵**：真实接口返回排查发现 `affiliate_settlement_fact` 付款单多余带出 `关联结算: null · 结算单`；已在 `payment-read.service.ts` 补齐分支隔离并加入真库负向断言。
4. **全仓 CI 提前捕获的 2 项边界问题**：
   - `ContractV2ArchiveService` 自动入合作单位档案时，改为跳过对上合同（`relationship === "upward"`），并在表外/表内合同中按 `signingIdentity` 精确排除施工企业/我方公司角色定位下游相对方；
   - `RecordProjectOwnerContractDto.estimatedAmountCents` 改为 `@ValidateIf((_object, value) => value !== undefined)`，确保传入 `null` 时按 Task 3 规范返回精确中文格式校验错误。

## 3. 本地验证结果（绑定候选 SHA `bc60cb8604571c1a84c9e5dd0de916035e84edeb`）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享领域单测 | `pnpm --filter @jiangkong/shared-domain test` | **39/39 文件，305/305 用例通过** |
| 后端核心回归单测 | `pnpm --filter @jiangkong/api exec jest --runInBand src/payment/payment-read.service.spec.ts src/payment/payment-request.service.spec.ts src/payment/affiliate-contract-payment-capacity.spec.ts src/operational-write-freeze/ src/external-contract-application/ src/project/project-owner-contract.service.spec.ts src/project/project-affiliate-business.service.spec.ts src/contract/contract-read.service.spec.ts src/approval/approval-form.service.spec.ts` | **11/11 套件，570 通过（9 项需外部库开关跳过），0 失败** |
| 前端核心 Vitest 单测 | `pnpm --filter @jiangkong/web-admin exec vitest run src/api/core-flow-read.api.test.ts src/pages/contracts/ src/pages/payments/ src/pages/projects/components/OwnerContractPanel.test.ts src/pages/projects/components/AffiliateBusinessLedgerPanel.test.ts` | **41/41 文件，531/531 用例通过** |
| **隔离 PostgreSQL 16 全链路 HTTP E2E（受限非超级用户 `jiangkong_runtime`）** | `node .../scratch/run-external-upward-pg16.cjs` → 运行 [external-upward-contract-and-payment.http.pg.spec.ts](../../services/api/src/database/external-upward-contract-and-payment.http.pg.spec.ts)（完整回放至 `#376`，覆盖 Batch 1 业主主合同/补充协议/主管自确认/合作单位多标签自动合并、Batch 2 `BW-` 跳过用印归档成账与 `DS-` 综合部用印后归档成账、Batch 3 付款工作台三类表外来源/超额拦截/6 节点审批/出纳 400 拦截/会计登记实付同步付款单 `paid`/表外直付限额拦截） | **PASSED（22.9s，`candidateSha: bc60cb8604571c1a84c9e5dd0de916035e84edeb`，`tailAppliedCount: 54`，`terminalMigration: 20261209182000_batch3_offbook_affiliate_payment_requests`，`runtimeRole: jiangkong_runtime`，`runtimeSuperuser: false`，`cleanupVerified: true`，零残留容器/匿名卷）** |
| 数据库迁移基线校验 | `pnpm check:migration-baseline` | **clean（376 迁移，终点 `20261209182000_batch3_offbook_affiliate_payment_requests`，`drift: []`）** |
| 全仓类型检查与代码规范 | `pnpm typecheck && pnpm lint` | **3 个工作区 0 错误** |
| 前端 UI 治理与规范 | `pnpm --filter @jiangkong/web-admin check:ui` | **通过** |
| 前后端生产构建 | `pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/web-admin build` | **通过** |
| 全站发布清单与能力门禁 | `pnpm inspect:release-manifests --skip-build` | **0 阻塞（863 路由、761 接口封装、440 页面动作、POL-21 15/15 主线、POL-23 就绪、能力矩阵 0 阻塞）** |
| CI 编排与归零工具守卫 | `pnpm test:ci-orchestration && env -u NODE_PATH node --test services/api/scripts/business-zeroing-tool.test.cjs` | **266/266 + 74/74 全部通过** |
| 业务语言与英文错误检查 | `node scripts/check-business-language.mjs && pnpm --filter @jiangkong/api check:business-errors` | **全部通过** |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | **自动分档 `T1`，声明 `T1 ✓`** |

## 4. 未覆盖边界与上线前确认说明

- **浏览器人工视觉走查未在本次执行**：本次已通过全站页面动作/权限静态证明、41 组前端单测与生产 Vite 构建验证；上线前或合并后建议在浏览器中快速点验合同工作台双下拉入口、新签表外/对上详情页及付款工作台表外付款提示条。
- **当前已推送并创建 PR #620 等待全量 CI**：分支 `feat/external-upward-contract-approval-and-workbench` 已推送并创建 PR #620（`验证分档: T1`）；尚未合并 PR，也未对 `jgzg-prod`、生产数据库或腾讯云 COS 执行任何写入、迁移或重启操作。
- **生产发布迁移与回滚边界**：若获所有者确认合并上线，生产数据库将顺序执行 `#374`、`#375`、`#376` 三份增补型迁移（含新表与 `PaymentRequest` 可空列扩展）；上线前需按《单人极简运维手册》先做生产数据库快照备份，若需回滚则按同机隔离部署→回滚快照流程恢复至当前线上 `6f61ac10a`（373 迁移基线）。
