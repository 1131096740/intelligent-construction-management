# 2026-12-10 T1 验证回执：营业外收入后端全链路、项目经营总账与单公司分账「记法 B」、完工利润投影与资金明细账升级（Issue #689）

- **关联需求与分支**：
  - GitHub Issue `#689`（Epic `#687` 第 2 批 `[2/3]` 后端）
  - 开发分支：`feat/689-non-operating-income-and-operating-ledger`（已合入最新 `origin/main` `32f4a2ec4`，含 `#688` 迁移 `#385`、`#712` M2 路由清单及 `#713` Wave 3A 迁移 `#386` 实时水印与持久化快照；本批无新增数据库迁移）
  - 已验证代码候选 SHA：`7497233e45b3f5b04a6f4cf420cb92d065a905ec`（`worktreeClean: true`）
  - 变更分档：**T1（资金与不可逆）**
- **变更范围**：
  1. **「营业外收入」后端全链路（`NonOperatingIncomeService` / `NonOperatingIncomeController` / `NonOperatingIncomeDto`）**：
     - 独立顶层路由 `/non-operating-incomes/*`（共 10 条端点：`options`、`list`、`detail`、`upload-evidence`、`create`、`confirm`、`return`、`resubmit`、`cancel`、`reverse`，避开 `/fund-accounts/<单段>` 1.5s 读缓存）；
     - 登记 `NonOperatingIncomeController` 到 `services/api/src/operational-write-freeze/operational-write-freeze.registry.ts`（`"finance"` 模块，维护冻结期 fail-closed 返回 503）；
     - 覆盖公共现金与启用中的公司对公户、支持归属项目或公司日常（`projectId = null`）、5 类预设收入分类、整数分 `amountCents` 落库；复用 `fund-receipt-opening-policy.ts` 三态日期锁与双轨权限/密码二次确认、`fund-source-batch-occupancy.ts` 跨 `correction` & 3 项资金池占用冲销拦截；对 `finance_accountant` 与高管开放只读查账；**绝不写入 `RegisteredPrincipalReturnSource`**。
  2. **项目经营总账、单公司分账「记法 B」、现金回流与 `#665` 投影修复及结项联动**：
     - V1/V2 经营投影单列 `nonOperatingIncomeCents` / `nonOperatingIncomeYuan`（`project-operating-read.ts` 同步输出 `business.nonOperatingIncomeCents` / `nonOperatingIncomeYuan`），不污染 `confirmedIncome` / `receivable` / `confirmedCost` / `contractDrilldown`；利润公式升级为 `confirmedIncome + nonOperatingIncome - confirmedCost`（V2 同步修正 `distributionWithExactOperatingAmounts` 覆盖 `ownerSettlement`/`confirmedCostYuan`）；
     - 按所有者拍板「记法 B」：公司户项目营业外收入同时体现在项目合并总览与收款公司单家分账（其他公司为 0、无内部债务）；公共现金项目营业外收入仅体现于项目合并总览；公司日常不进任何项目账；
     - 实际资金防炸护栏：`included_in_opening` 一律不进 `actualFunds`；`post_opening_add` 仅当收款公司在收款日为有效 `ProjectParticipatingCompany` 时写 `company_project_funds_increase`，公共现金或非参与公司代收走项目合并资金旁路流入，确保 `integrity.moneyComplete` 恒为 `true`；
     - 现金回流与 `#665` 修复：`loadActiveProjectCashReturns` 按 `status IN ('confirmed','reversed')` 与 `confirmedAt <= readAt` / `reversedAt > readAt` 严格截断；`summarizeProjectCashReturnPublicCashInflow` 排除 `included_in_opening`；`foldCostBearing`、`foldExactCostAttribution`、`foldSignedSettlementImpact` 按 `holderAliasByKey` 归一化公司版本 ID，`costBearingSubject` 对表内下游结算补齐 `debtorSubject` 兜底，消除 `#665` 历史表内合同现金回流假负成本；
     - 同步登记导出与收口 Fail-Closed 白名单（`project-operating-contracts.ts`、`operating-projection-export.ts`、`project-close-impact-policy.ts`、`SOURCE_TYPE_LABELS`）、`readMergedDetailPageInTransaction` 合并分页与导出、`ProjectionSnapshotCache` 水印（传统 MVCC 升级 `cashReturnWm` + 新增 `nonOperatingIncomeWm`，并同步对接 `#713` Wave 3A 快速水印单查询与 `NonOperatingIncomeService` 写事务内原子递增 `ProjectLedgerWatermark`），以及 `project-close-profit.service.ts`（`reconcileImpacts` & 即时失效钩子自动触发 `needs_reconfirmation`，并修复多阶段同批重开前置版本校验）；
     - 同步全站发布清单（`nest-business-routes.json`、`route-usage.registry.json`、`contract-workbench-capability-matrix.md`）。
  3. **资金账户全量明细账升级（`fund-account-history-details.ts`）**：
     - `cashReturns`、`advanceReceipts`、`nonOperatingIncomes` 三表改按 `accountId: { in: accountIds }` 查询，完整吐出 `openingTreatment === "included_in_opening" && status === "confirmed"` 历史单据（`affectsBalance: false, includedInOpening: true, direction: "none", changeYuan: null, originalAmountYuan, balanceAfterYuan: null`），并将关联项目 ID 与用户 ID 并入批量名称查询；
     - 完整登记 `advance_reversal`、`non_operating_income`、`non_operating_income_reversal`，杜绝任何新登记 `kind` 跌落到 `"correction"`；补齐三类 6 种明细直达详情页 `detailPath` 与 `detailActionLabel`。
- **本地单测、构建、静态守卫与发布清单核验（基于 `7497233e4`）**：
  - `pnpm --filter @jiangkong/shared-domain test && pnpm --filter @jiangkong/shared-domain typecheck`：**通过**（38/38 文件、301/301 用例通过）；
  - `pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint`：**通过**（0 errors, 0 warnings）；
  - `pnpm --filter @jiangkong/web-admin typecheck`：**通过**（确认共享领域变更无前端类型回归）；
  - `pnpm --filter @jiangkong/api check:business-errors`：**通过**；
  - `pnpm check:business-language`：**通过**；
  - 定向 Jest（`src/operating-projection/` 含 Wave 3A 水印单飞与快速水印联动、`src/project-close-profit/`、`src/project/`、`src/fund-account/`、`src/operational-write-freeze/`、`src/me/wave2a-me-and-n-plus-1-query-counts.spec.ts`、`src/validation/`、`src/database/operating-projection-watermark-migration-386.spec.ts`）：**87/87 活跃套件、1191/1191 用例通过**（1 个 PG16 专项按设计在未启容器时跳过）；
  - 全站发布清单（`pnpm inspect:release-manifests --skip-build`）：**11/11 READY/PASS**（881 路由，0 unclassified，773 封装 / 858 绑定，448 页面动作 / 0 阻塞，POL-21 15/15，POL-23 ready）；
  - 变更分档校验（`pnpm verify:verification-tier:local`）：**自动计算 T1**（提交 PR 正文须写 `验证分档: T1`）。
- **真实隔离 PostgreSQL 16 T1 验收（一次性容器 + 非超管 `jiangkong_runtime` 角色）**：
  - 执行命令：`node services/api/prisma/run-issue689-non-operating-income-local.cjs`；
  - 环境：`postgres:16`（`sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`），仅绑定 `127.0.0.1`，原样回放全部 386 个迁移（至 `20261210170000_operating_projection_watermark_and_storage_tuning`，实测启用 Wave 3A `ProjectLedgerWatermark` + `ProjectOperatingProjectionSnapshot`）并以真实非超管角色 `jiangkong_runtime`（`rolsuper = false`）启动 NestJS 跑完 4 大端到端场景（总耗时 21.6s，`status: "PASSED"`，`candidateSha: "7497233e45b3f5b04a6f4cf420cb92d065a905ec"`，`worktreeClean: true`）；
  - **4 大验收场景全部通过**：
    1. **`/non-operating-incomes/*` 全套 HTTP、权限、凭证与真实触发器**：`options` / 公共现金与公司对公户 / 项目归属与公司日常 / 未知余额禁增放行历史补录 / 双轨协助退回重提与作废 / 密码二次确认 / 会计与高管只读 / `FileService` 私有下载票据鉴权与 4 表跨表文件防复用 409 / 在途转款占用 409 与跨 `correction` 冲销拦截（`post_opening_add` 409、`included_in_opening` 放行）/ 零写入 `RegisteredPrincipalReturnSource`；
    2. **`OperatingProjectionService` V1/V2 记法 B、`#665`、分页导出与缓存水印**：验证项目合并总览与单公司分账「记法 B」、非参与公司代收走旁路保持 `moneyComplete = true`、`included_in_opening` 不虚增 `actualFunds`、`pending_review` 现金回流不穿透投影、`#665` 表内合同现金回流零假负成本分裂、合并明细分页与 CSV 导出（无 409）以及 `ProjectionSnapshotCache` 冲销即失效刷新；
    3. **`ProjectCloseProfitService` 结项后重开**：完成 1–5 阶段锁账后补录项目营业外收入，真实触发写入 `ProjectCloseImpact` 并立即将 `final_profit_confirmed` 置为 `needs_reconfirmation`；
    4. **`GET /fund-accounts` 全量明细账**：真实库验证三类 `included_in_opening` 已确认单据完整吐出（`affectsBalance: false, includedInOpening: true, direction: "none", changeYuan: null`）、`advance_reversal` 与 `non_operating_income` / `non_operating_income_reversal` 零跌落 `correction`，全部详情跳转路径准确；
  - **资源清理**：`cleanupVerified: true`（容器 `f7437f19e3c9...` 与匿名卷 `1c068fca38e7...` 已通过 `docker rm --force --volumes` 删除并核验消失，`docker ps -a --filter "name=jiangkong-issue689"` 为空）。
- **未覆盖边界与后续安排**：
  - Web Admin 前端营业外收入独立页面、三类历史补录双轨表单、退回重提与资金明细账升级 UI 及浏览器 E2E 属于第 3 批 Issue `#690`（`route-usage.registry.json` 已将本批新增 10 条 `/non-operating-incomes/*` 后端路由登记为待 `#690` 接入前端）；
  - 经业务所有者明确授权推送分支并创建 PR 接受 GitHub CI 检查，待 CI 全绿且获所有者明确拍板后再执行合入（不触碰线上生产 `jgzg-prod`）。
