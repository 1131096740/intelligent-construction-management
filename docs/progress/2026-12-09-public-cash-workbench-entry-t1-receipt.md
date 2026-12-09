# 综合部主管公共现金实付集中入口、待办分流与首任保管人引导（T1 验收回执）

- **日期**：2026-12-09
- **变更分档**：`T1`（涉及公共现金首任保管人初始化事务、待付款职责分流、资金办理工作台实付能力标记）
- **分支 / PR**：`feat/public-cash-payment-workbench-ux`（PR `#611`，基于主干 `988b226bf`，**零数据库迁移**）

## 1. 交付范围

1. **统一集中办理入口（「资金办理工作台」+「付款台账」引导）**：
   - `FundsWorkbenchService` 补齐费用报销、综合采购付款、零星费用与暂支放款在「待我办理」视图下的数据库计数与行级过滤，并向前端返回每行 `canRecordPayment` 与顶层 `publicCashCustodySetupRequired`；
   - `FundsWorkbenchPage.vue` 在列表行尾对有权登记实付的单据直接提供 **「登记实付」** 主按钮，点击直达原单详情并自动弹出实付/放款窗口（合同付款自动切到实付办理区并定位）；
   - `PaymentListPage.vue` 顶部增加轻量指引与按导航权限受控显示的「前往资金办理工作台」入口。
2. **首页待办与工作台「待我办理」按拟付款主体精准分流**：
   - 费用报销、综合采购付款、零星费用、零星材料付款与暂支放款中，拟付款主体为 `public_cash` 的已批待付单据仅推给在任公共现金保管人（综合部主管）；
   - 公司户或「待付款时确定」单据继续推给财务，综合部主管仍可在「已批待付」总表中按需临时改用公共现金实付。
3. **公共现金首任保管人自动确认与防踩坑提示**：
   - `FundAccountService.registerOpening` 支持可选 `claimInitialCustody: true`（在同事务内安全写入 `PublicCashCustody` 与审计日志，未传该选项时保持既有行为以兼容独立交接流程）；`FundAccountsPage.vue` 综合部主管登记公共现金期初时默认勾选并支持 `?tab=handover` 直达交接页签；
   - 抽离通用组件 `PublicCashCustodianSetupAlert.vue`，在资金办理工作台、资金账户、项目现金回流、报销/采购详情、零星材料付款详情页遇到“未确认首任保管人”时明确提示并提供一键跳转。

## 2. 本地验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 后端核心单测与合成 HTTP 回归 | `pnpm --filter @jiangkong/api exec jest --runTestsByPath src/funds-workbench/funds-workbench.service.spec.ts src/me/me.service.spec.ts src/fund-account/fund-account.http.spec.ts src/fund-account/fund-account-cash-return.service.spec.ts src/expense-claim/expense-claim.service.spec.ts src/expense-claim/expense-claim-funding-notification.service.spec.ts` | **6/6 套件，215/215 用例通过** |
| 后端类型、规范与构建 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api build` | **0 错误通过** |
| 前端单测、类型、规范、UI 规则与构建 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/funds/ src/api/funds-workbench.api.test.ts && pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui && pnpm --filter @jiangkong/web-admin build` | **6/6 套件（18/18 用例）及全部检查 0 错误通过（Vite 10.02s）** |
| 全站发布清单与能力矩阵 | `pnpm inspect:release-manifests` | **PASSED（838 路由、736 封装、424 动作、0 阻塞、POL-21 15/15、POL-23 ready）** |
| 业务语言与分档自检 | `pnpm check:business-language && node scripts/verify-verification-tier.mjs --explain --declare T1` | **通过（自动分档 T1 ✓）** |

## 3. 未覆盖边界说明

- 本次无数据库 Schema 或迁移变更（继续复用 370 迁移基线）；全量 PostgreSQL 16 核心门禁与全站单测由 PR `#611` GitHub Actions 云端流水线执行复验。
- 未触碰生产服务器 `jgzg-prod`、生产数据库或腾讯云 COS 私有桶；上线前须待 PR `#611` 13/13 门禁全绿并获业务所有者确认。
