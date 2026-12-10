# 接管基准日前三类历史收款补录、日常营业外收入与接管日防错闭环正式规格

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-10 |
| 决策来源 | Epic #687（业务所有者 `/grill-me` 逐轮确认 + 代码仓库核查结论，分 #688 / #689 / #690 三批落地） |
| 适用范围 | 资金账户（公共现金与公司对公户）、项目现金回流、垫资/借款与待归还本金、营业外收入、项目经营总账与单公司分账、完工利润与资金明细账 |
| 变更分档 | T1（资金与不可逆：涉及迁移 `#385`、资金守恒与不可变触发器、待归还本金并发锁、文件物理绑定守卫、经营总账投影与权限/冲销链路） |

本规格在已确认范围内补充并细化 `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`、`docs/specs/2026-11-05-enterprise-simplification-spec.md` 与 `docs/specs/2026-12-08-public-cash-operational-payment-and-cash-return.md`。其中针对现金回流双轨权限、冲销权限（去除原制单人限制、补齐本人密码二次确认）、接管日防错及营业外收入的规则优先于旧条款；未触及的既有合同、结算、审批、私有文件与审计规则继续生效。

---

## 一、统一日期三态防错底线

适用于全部三类收款（**项目现金回流**、**垫资 / 借款**、**营业外收入**），以目标资金账户**最新一条已确认登记（`FundAccountBalanceRegistration.status = 'confirmed'`）的核对日期 `asOfDate`** 为界，在前端、后端服务与数据库约束/触发器三端强制锁定，不得写死 `version = 1` 期初日：

1. **早于核对日（`receivedOn < current.asOfDate`）**：自动锁死为 **「已含在当前核对余额内（`included_in_opening`）」**。仅补记台账、项目经营成本/营业外收入或待归还本金及凭证归档，**绝不写入 `FundAccountBalanceRegistration` / `FundAccountSourceBatch`，绝不重复增加当前账户余额**。
2. **等于核对日当天（`receivedOn === current.asOfDate`）**：允许经办人二选一——盘点前已含在当前核对余额内（`included_in_opening`），或盘点后实收增加账户余额（`post_opening_add`）。
3. **晚于核对日（`receivedOn > current.asOfDate`）**：自动锁死为 **「核对后实收（`post_opening_add`）」**。实时增加账户余额并形成可用资金来源池。
4. **余额未知边界（`current.balanceYuan IS NULL`）**：账户已有已确认基准日但余额尚未明确时，**禁用 `post_opening_add`**，**放行 `included_in_opening`** 历史补录。
5. **锚点日冻结与退回重提口径锁死**：三类单据均持久化 `anchorAsOfDate` 冻结提交时的核对基准日。仅 `included_in_opening` 会进入 `pending_review -> returned`；出纳对被退回单据修改重提时，后端强制锁死 `openingTreatment = 'included_in_opening'` 且 `receivedOn <= latestConfirmed.asOfDate`（如核实为核对日后实收，须先对退回单执行「作废放弃 (`cancelled`)」，再按实时收款另起新单）。

---

## 二、三大口径业务与账务规则

### 2.1 项目现金回流（公共现金）

- **适用账户**：公共现金（`public_cash`）。
- **核心账务**：沿用 `回流对应金额 = 实收现金 + 手续费`（手续费允许为 `0`），不进「待归还本金」，不虚增业主合同收入。默认勾选「同步冲减对应原成本」（原付款未入账时可取消）：
  - **表内合同**：同步冲减项目合并经营成本与对应我方主体公司成本；
  - **表外合同**：仅冲减项目合并经营成本，不动任何我方公司账；
  - **手续费**：统一仅记项目合并经营成本。
- **历史补录与投影隔离**：`included_in_opening` 不增加公共现金余额，且在项目经营总览中**严禁计入 `actualFunds.confirmedProjectInflowsCents`**（仅投成本冲减与手续费）；经营投影仅纳入 `status IN ('confirmed', 'reversed')` 且按 `confirmedAt <= readAt` 与 `reversedAt IS NULL OR reversedAt > readAt` 截断，禁止 `pending_review` / `returned` / `cancelled` 穿透。
- **与 `#665` 极简历史合同接管联动**：
  - 表内合同选项仅限已生效的 `our_company` 合同（剔除 `upward` 对上合同、`affiliate` 表外合同、草稿与桥接补充协议；若 `Contract.companyEntityId` 为空，回退取最新生效 `ContractVersion.companyEntityIdSnapshot`）；
  - 表外合同选项合并 `ProjectAffiliateContractFact (status = 'confirmed')` 与已生效的 `Contract (signingSubjectType = 'affiliate')`，数据库检查约束放行 `outside_contract` 在 `affiliateContractFactId` 与 `contractId` 之间二选一互斥（`linkedCompanyEntityId` / `linkedCompanyNameSnapshot` 仍强制为 `NULL`）；
  - 对仅填历史预付未填结算（`historicalSettledCents = 0` 且无已确认结算）的历史合同，接口透出提示标识，前端明确预警引导取消勾选「同步冲减对应原成本」；
  - 经营投影 `foldCostBearing` 经 `holderAliasByKey` 归一化 `companyEntityVersionId -> companyEntityId`，表内下游结算补齐承担公司推导，消除「待归属 +X / 某公司 -X 负成本」分裂。

### 2.2 垫资 / 借款（公共现金 + 启用中的公司对公户）

- **适用账户**：公共现金 + 启用中的我方公司对公户。
- **核心账务**：只管**本金**与出资方明细，不做自动计息（后续付息走费用报销或直接付款）；有归属项目选具体项目，无具体项目归公司日常。
- **历史归还三态（仅 `included_in_opening` 开放）**：
  1. `unrepaid`（未归还，`historicalRepaidYuan = 0`）：全额挂「待归还本金」；
  2. `partial`（接管基准日前已部分归还，`0 < historicalRepaidYuan < amountYuan`）：记录原垫资总额与接管前已还金额，仅剩余净额 `amountYuan - historicalRepaidYuan` 挂「待归还本金」；
  3. `full`（接管基准日前已全额还清，`historicalRepaidYuan = amountYuan`）：仅留档查账，不挂「待归还本金」。
  - `post_opening_add`（核对后实时垫资）在数据库表级 `CHECK` 锁死 `historicalRepaymentStatus = 'unrepaid' AND historicalRepaidYuan = 0`，后续归还一律走正式本金归还审批。
  - `historicalRepaidYuan` 与 `amountYuan`、`requestedYuan` 保持相同精度 `DECIMAL(24,4) NOT NULL DEFAULT 0`。
- **与「公司自有本金（`company_owned`）」的硬隔离**：
  - `RegisteredFundCompanyOwnedReceipt` 关联行**严禁任何 `UPDATE` / `DELETE` / 冲销**（数据库触发器与角色权限双重封死）；
  - `RegisteredFundCompanyOwnedReceipt_bank` 触发器加固校验：关联垫资行必须为 `openingTreatment = 'post_opening_add' AND status = 'confirmed' AND historicalRepaymentStatus = 'unrepaid' AND historicalRepaidYuan = 0`；
  - `company_owned` 与核对后实收的无项目普通垫资均维持 `FundAccountSourceBatch.projectStatus = 'pending'`（不改为 `'company_daily'`，确保既有合同实付资金池逻辑与 `planRegisteredProjectAdvance` 不被破坏）。
- **待归还本金核算与并发互斥**：
  - `FundPrincipalReturnService` 与 SQL 触发器 `jg_registered_principal_return_application_check()` 双端过滤 `status = 'confirmed' AND historicalRepaymentStatus <> 'full' AND (amountYuan - historicalRepaidYuan) > 0 AND contributorId IS NOT NULL`，可还上限统一改为 `amountYuan - historicalRepaidYuan`；
  - 垫资冲销事务必须先锁定 `RegisteredPrincipalReturnSource('advance_receipt', receipt.id)`（与 `FundPrincipalReturnService.apply()` 同一锁对象）消除 TOCTOU 并发竞态；存在未终止（`status NOT IN ('rejected', 'withdrawn')`）本金归还申请时，Service 与 SQL 触发器双拦截冲销。

### 2.3 营业外收入（新增，公共现金 + 启用中的公司对公户）

- **适用账户与范围**：公共现金 + 启用中的我方公司对公户；涵盖废钢/废料变卖、违约金/罚款收入、保险理赔、政府补贴/退税、利息及其他杂项收入；同时支持 `included_in_opening` 历史补录与 `post_opening_add` 日常实时入账；**绝不进入「待归还本金」**。
- **金额与资金池**：整分 `amountCents BIGINT (> 0)` 落库（避免触发完工利润亚分错误）；`post_opening_add` 实收增加账户余额并生成 `FundAccountSourceBatch`（归属项目写 `projectStatus = 'project', projectId = <项目ID>`，归属公司日常写 `projectStatus = 'company_daily', projectId = NULL`，`sourceStatus = 'known'`）；`included_in_opening` 不动账户余额、不建来源批次。
- **项目经营损益与单公司分账口径（所有者拍板：记法 B）**：
  - **独立损益列**：项目经营总览（V1/V2）与完工利润单列「营业外收入（`nonOperatingIncomeCents / nonOperatingIncomeYuan`）」，**绝不写入 `confirmed_income` / `receivable_*` / `confirmed_cost`**；利润公式更新为 `currentOperatingProfit = confirmedIncome + nonOperatingIncome - confirmedCost`、`currentEstimatedProfit = currentOperatingProfit - estimatedClearing`；
  - **归属具体项目且收进某家我方公司对公户（`accountKind = 'company'` 且 `companyEntityId IS NOT NULL`）**：计入项目合并总览的营业外收入与综合盈亏，**同时归属该收款公司的单家公司分账营业外收入与盈亏**（其他公司为 `0`，不构造公司间内部债务）；
  - **归属具体项目且收进公共现金（`accountKind = 'public_cash'`）**：仅计入项目合并总览的营业外收入与综合盈亏，不强挂任何一家公司（任意单公司分账为 `0`）；
  - **非项目（公司日常，`projectId IS NULL`）**：不进任何项目经营账，仅入对应资金账户与营业外收入台账；
  - **实际资金流入防炸护栏**：`included_in_opening` 一律不进 `actualFunds`；`post_opening_add` 中仅当收款公司于收款日为该项目有效 `ProjectParticipatingCompany` 时产生 `company_project_funds_increase`，公共现金或非项目参与公司代收走项目合并资金旁路流入，**严禁将 `moneyComplete` 置 `false` 导致项目收口失败**。

---

## 三、已确认的 4 项业务边界与双轨权限、冲销规则

### 3.1 4 项边界确认最终结论

1. **归属项目的营业外收入单公司分账**：采用**记法 B**——打入我方公司对公户的项目营业外收入同步计入项目合并总览与该收款公司分账；收进公共现金的项目营业外收入仅计入项目合并总览、不强挂任何公司。
2. **历史垫资「出资方待核对 (`unknown`)」限制**：`included_in_opening` 中 `unrepaid` 与 `partial`（需要挂入「待归还本金」）**禁止选择 `contributorKind = 'unknown'`**，必须明确出资方；`full`（接管前已全额还清，仅留档不挂待还）可放宽允许 `unknown`。
3. **无项目普通垫资的资金池属性**：核对后实收的无项目普通垫资与 `company_owned` 一致，维持 `FundAccountSourceBatch.projectStatus = 'pending'` 统筹池（可用于合同付款与日常付款），不改 `'company_daily'`；无项目营业外收入使用 `'company_daily'`。
4. **被退回草稿作废放弃路径**：三类收款状态机统一支持 5 态：`pending_review | returned | confirmed | reversed | cancelled`。当出纳协助补录的历史单据被财务主管退回（`returned`）且核实不应继续走历史补录时，允许原提单出纳直接执行 **「作废放弃 (`cancelled`)」** 留痕收尾。

### 3.2 双轨权限矩阵与本人密码二次确认

统一以 `isPublicCashCustodian = roles.includes("comprehensive_director") && currentCustodianId === actorUserId` 判定当前具名在任公共现金保管人（非在任综合部主管不得冒充保管人，兼任财务主管/出纳时按财务轨正常运行）：

| 场景 | 公共现金（`public_cash`） | 公司对公户（`company`） | 生效方式与安全门控 |
| --- | --- | --- | --- |
| **核对后实收（`post_opening_add`，动余额）** | 仅 `isPublicCashCustodian` | `finance_staff` / `finance_director` | 一步直生效（免密码 + 幂等键与账户版本锁） |
| **接管前已含期初（`included_in_opening`，不动余额）— 直接生效轨** | `isPublicCashCustodian` 或 `finance_director` | `finance_director` | 一步直生效，**双方一律强制本人密码二次确认**并写 `create_direct_confirm` 审计日志 |
| **接管前已含期初（`included_in_opening`，不动余额）— 协助补录复核轨** | `finance_staff` 提交 `pending_review` -> `finance_director` 复核/退回 -> 原提单出纳重提或作废放弃（`cancelled`） | 同左 | 复核通过时记审计并置 `confirmed` |
| **冲销作废（已确认 `confirmed -> reversed`）** | `isPublicCashCustodian` 或 `finance_director` | `finance_director` | **移除 `createdByUserId` 原制单人限制**；**一律强制本人密码二次确认**并写审计日志 |
| **只读查账与导出** | `finance_accountant`、财务主管、出纳、综合部主管及高管 | 同左 | `finance_accountant` 对三类收款列表、待归还本金与资金明细全量只读（写按钮全锁 `false`） |

### 3.3 跨「余额核对更正 (`correction`)」冲销拦截与资金池占用保护

- **跨 `correction` 冲销拦截（防余额蒸发/双重扣减）**：对全部三类 `post_opening_add` 收款，若该笔入账登记之后在同账户已存在 `status = 'confirmed' AND kind = 'correction' AND version > receipt.registration.version`（涵盖推进 `asOfDate` 与同日重锚 `asOfDate`），Service 与 SQL 冲销触发器**一律禁止直接扣余额冲销**，提示通过余额核对更正处理。
- **`included_in_opening` 冲销隔离**：因历史补录不动账户余额、不建来源批次，即使之后发生过 `correction` 仍可合法冲销（垫资仍须通过未终止本金归还申请校验）。
- **资金池 3 项占用校验**：`post_opening_add` 冲销须确认来源批次存在唯一最新后代批次，且 `后代批次余额 - 待确认/拒收留置转款 (held_transfer_yuan) - 未覆盖旧实付分摊 (legacy_alloc_yuan) >= 本单入账金额`，不足则阻断冲销。

### 3.4 凭证附件、独立文件守卫与资金明细账

- **凭证要求**：三类收款均强制填写核对文字依据，图片/PDF 附件统一开放且选填。
- **独立文件绑定守卫**：严禁修改已 SHA-256 密封的 `jg_file_business_binding_columns()` 或在 `FileObject` 上新增触发器；沿用 `#367/#379` 独立 `UNIQUE REFERENCES "FileObject"("id") ON DELETE RESTRICT` + `SECURITY DEFINER` `jg_efb_*` 触发器模式；4 张资金凭证表（`ProjectCashReturnRegistration`、`OfflinePaidBackfillRecord`、`RegisteredFundAdvanceReceipt`、`NonOperatingIncomeRegistration`）在触发器内互查防跨表复用（`UPDATE` 时 `id <> NEW.id` 放行重提保留原附件），并受控纳入 `NON_RECEIPT_FILE_BINDINGS` 修复 `DraftRetentionService.unboundFilePreview` 孤儿文件误判，同步补齐 `file.service.ts` 下载鉴权。
- **资金明细账与导出**：`included_in_opening` 已确认单据按 `accountId` 吐出且默认折叠（`affectsBalance = false, includedInOpening = true`），严禁计入期间收支小计；明细面板按收支方向区分「原收 / 原付」；CSV 导出保留「原单金额（元）」「口径」列；新登记 `kind` 全部登记业务类型映射，严禁跌落为 `"correction"` 被小计吞零。

---

## 四、12 项 P0 技术红线汇总

1. **迁移基线与授权**：衔接 `#657`（`#381`）、`#658`（`#382`）、`#659`（`#383`）与 `#677`（`#384`）后占迁移 `#385`（`20261210160000_historical_receipts_and_non_operating_income`，同步 5 处动态门禁链式哈希与 `business-zeroing-policy`）；显式授予 `jiangkong_runtime` 对 `RegisteredFundAdvanceReceipt` 的 `SELECT, INSERT, UPDATE`（严禁授予 `RegisteredFundCompanyOwnedReceipt` `UPDATE/DELETE`）；`NonOperatingIncomeRegistration` 授 `runtime` 读写与 `jiangkong_backup_reader` 只读；新增写 Controller 登记到 `operational-write-freeze.registry.ts`（`"finance"` 模块）。
2. **现存两表约束与触发器重构**：`ProjectCashReturnRegistration` 与 `RegisteredFundAdvanceReceipt` 放宽 `registrationId` / `sourceBatchId` / `custodianUserId` 可空、升级 5 态状态机与不可变触发器；更新 `ProjectCashReturnRegistration_contract_link_check` 支持 `#665` 历史表外合同关联 `contractId`；扩展 `FundAccountBalanceRegistration_transfer_kind_check`（补 `advance_reversal`、`non_operating_income_receipt`、`non_operating_income_reversal`）；存量行一律回填 `openingTreatment = 'post_opening_add'` 与对应 `anchorAsOfDate`（严禁按 `receivedOn < asOfDate` 倒推）。
3. **跨 `correction` 冲销拦截与双向日期锁**：按版本号在 Service 与 SQL 双拦截跨 `correction` 的 `post_opening_add` 冲销；`included_in_opening` 不受阻塞；双向校验三态日期与重提口径锁死。
4. **`company_owned` 硬隔离**：严禁任何 `UPDATE` / 冲销，强制保持 `projectStatus = 'pending'`，强化 `RegisteredFundCompanyOwnedReceipt_bank` 校验。
5. **待还本金精度与并发互斥**：`historicalRepaidYuan DECIMAL(24,4)` 双端扣减上限并过滤 `status = 'confirmed' AND historicalRepaymentStatus <> 'full'`；垫资冲销先锁 `RegisteredPrincipalReturnSource('advance_receipt', receipt.id)`。
6. **独立文件守卫与防孤儿误报**：严禁改动密封 `jg_file_business_binding_columns()` 或 `FileObject` 触发器；4 表互查 + `NON_RECEIPT_FILE_BINDINGS` + `file.service.ts` 下载鉴权。
7. **现金回流投影隔离**：按 `status` / `confirmedAt` / `reversedAt` 截断，且 `summarizeProjectCashReturnPublicCashInflow` 排除 `included_in_opening`。
8. **`#665` 历史合同接管联动修复**：表内剔除 `upward`/`affiliate`/草稿并回退版本快照公司，表外合并台账与 `affiliate` 合同，归一化 `foldCostBearing` 公司版本并预警无结算历史合同。
9. **营业外收入经营总账防炸与记法 B**：整分落库、单列 `nonOperatingIncome`、非参与公司代收走旁路不炸 `moneyComplete`、同步放行导出与完工利润白名单、更新缓存水印与锁账指纹。
10. **资金明细账与导出修复**：按 `accountId` 查历史单据、新 `kind` 不跌落 `correction`、拆分双门禁并修正 UI/CSV 文案与金额列。
11. **前端 `localStorage` 死锁与权限防漏**：仅 `confirmed && post_opening_add` 校验 `registrationId`/`sourceBatchId`，严禁密码写入 `localStorage`；修复 `canRegisterAdvance` 非在任保管人越权；统一冲销权限与密码二次确认。
12. **兼容 `#662/#670` 前端硬规矩**：新增接口采用独立顶层路径（`/project-cash-returns/*`、`/fund-account-advance-receipts/*`、`/non-operating-incomes/*`），严禁挂 `/fund-accounts/<单段>` 撞 `read-cache.ts` 1.5s 缓存；遵守 `*WithCapability` AST 溯源、manifest 同步、单 DOM + 虚拟滚动与 4 个 `<OperatingMetricPanel>` 结构单测锚点。

---

## 五、分批实施规划与验收映射

| 批次 | 对应 Issue | 交付范围 | 验证分档 |
| --- | --- | --- | --- |
| 第 1 批 | `#688` | 本正式规格文档；迁移 `#385`（含 `NonOperatingIncomeRegistration` 建表/授权/触发器、两表改造、4 表文件守卫、5 处动态门禁与 `business-zeroing-policy` 同步）；共享策略模块；现金回流 / 垫资与借款 / 待归还本金服务与控制器升级（含 `#665` 合同选项兼容）；单元 + 真实 PG16（`jiangkong_runtime`）验收回归 | T1 |
| 第 2 批 | `#689` | `NonOperatingIncomeService/Controller` 全链路；项目经营总账 V1/V2 与单公司分账「记法 B」投影、现金回流与 `#665` 投影修复、完工利润与缓存水印联动；资金明细账升级 | T1 |
| 第 3 批 | `#690` | 资金账户三类收款合一升级、全屏 `JgActionPageShell` 工作页、双轨待办横幅与首页待办、明细账/CSV 修复、项目总览与收口面板营业外收入展示、`check:ui` 与全站 manifest 校验 | T2（触及 `me/` 待办按自动计算最高档） |
