# 项目现金回流登记（第二批）T1 验收回执

- **日期**：2026-12-08
- **变更分档**：`T1`（涉及公共现金资金池余额入账/冲销、项目经营账与公司主体分账联动、数据库迁移 `#370` 与私有凭证权限控制）
- **需求规格**：[2026-12-08-public-cash-operational-payment-and-cash-return.md](../specs/2026-12-08-public-cash-operational-payment-and-cash-return.md)
- **分支**：`feat/project-cash-return-registration`（PR `#586`，已同步主干 `c2f44ad77`，含第一批 `#580`、`#584` 与 `#581`）
- **真库验收干净候选 SHA**：`0e943d72c1c451a8492cc1e5356a5171d648cca4`（`worktreeClean: true`，并由 PR `#586` GitHub Actions 全量 PG16 门禁复验）
- **终端迁移**：`20261208210000_project_cash_return_registration`（第 370 条迁移，SHA-256：`b5bdb8d5b71ee4cd8b85781cfa781fe7c4cb47c00e4ac539812ebb6e6b71137e`，`CANDIDATE370`: `6a207cccb000501e9da9e5608b74f341de9fd23f68dfe7d6d4f3b87c6fad4224`）

## 1. 交付能力范围

1. **数据库与触发器防线（迁移 `#370`）**：
   - 新增 `ProjectCashReturnRegistration` 表，强制约束 `grossReturnedAmountYuan = netCashReceivedYuan + handlingFeeYuan`、`netCashReceivedYuan > 0`、`handlingFeeYuan >= 0`、来源类型（表内合同 / 表外合同 / 其他）与关联合同/公司一致性，以及冲销四元组完整性。
   - 扩展 `FundAccountBalanceRegistration_transfer_kind_check` 允许 `cash_return_receipt` 与 `cash_return_reversal`（同时完整保留 `#578` 的 `employee_loan_*` 三种类型）。
   - 新增 5 个数据库触发器：公共现金保管人前置校验、入账余额与专款批次守恒校验、冲销时沿批次血缘检查剩余可用余额/在途转款/旧版分配阻断、历史记录不可删除/不可篡改保护，以及独立的凭证文件独占碰撞/有效状态守卫（`jg_efb_project_cash_return_evidence` + `ON DELETE RESTRICT` 外键，不扰动已封存的 `FileObject` 与中心文件绑定闭包）。
2. **后端接口与三套账实时联动**：
   - 新增 `/project-cash-returns` 5 个路由（`options`、列表、私有凭证上传、登记生效、原登记人直接冲销），并纳入 `operational-write-freeze.registry.ts`（`FundAccountCashReturnController: "finance"`）与全站能力清单（820 条路由、0 阻塞）。
   - 登记与冲销严格限定为公共现金在任保管人（在职 `comprehensive_director`），凭证附件可选、上传进私有存储并走 `FileService` 短期下载票据鉴权。
   - 原生并入 `operating-projection.service.ts` 与 `projection-snapshot-cache.ts`（新增 `cashReturnWm` 水位，登记/冲销后秒级失效缓存）：
     - 整笔回流（如 100 万 -> 98 万现金 + 2 万手续费）：公共现金 `+98 万`（不计入待归还本金、不虚增项目收入），项目合并经营成本 `-100 万 + 2 万 = -98 万`，关联我方主体公司分账同步 `-100 万`（不含手续费、不制造公司内部债），原合同已结算/已付款保持不变。
     - 混合部分回流（如 100 万 = 60 万真实结算 + 40 万现金回流含 0.8 万手续费、39.2 万实收）：按回流对应金额 `40 万` 冲减原成本，项目留存 `60.8 万` 成本、我方主体公司分账留存 `60 万` 真实结算成本。
     - 无合同结算特例（`reduceOriginalCost = false`）：不冲减原成本，仅计公共现金入账与手续费成本。
3. **Web 管理端页面**：
   - 资金账户页新增「登记项目现金回流」快捷入口与「项目现金回流」独立台账页签（`FundProjectCashReturns.vue`），100% 沿用 TDesign Vue Next 与 `--jg-*` 令牌。
   - 登记弹窗内置三金额自动联动与实时三套账影响预览，所有写操作与私有凭证下载均走服务端能力先检。

## 2. 验证命令与实测结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 真实隔离 PG16 全套 6 场景 HTTP 验收（干净 SHA） | `node services/api/prisma/run-cash-return-batch2-local.cjs` | **PASSED**（`candidateSha: 0e943d72c...`, `worktreeClean: true`, `runtimeRole: jg_task01_runtime`, `runtimeSuperuser: false`, `cleanupVerified: true`, 27.6s） |
| 后端单元测试与边界分类 | `pnpm --filter @jiangkong/api exec jest --runTestsByPath src/fund-account/fund-account-cash-return.service.spec.ts src/operating-projection/project-cash-return-projection.spec.ts src/operating-projection/operating-projection.service.spec.ts src/operating-projection/projection-snapshot-cache.spec.ts src/operational-write-freeze/operational-write-freeze.classification.spec.ts` | **5/5 套件，115/115 用例通过** |
| 后端类型、规范与构建 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api build` | **0 错误通过** |
| 前端单测、类型、规范、UI 规则与构建 | `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui && pnpm --filter @jiangkong/web-admin exec vitest run src/pages/funds/ && pnpm --filter @jiangkong/web-admin build` | **全部通过（0 错误，Vite 12.82s 构建成功）** |
| 全站发布清单与能力矩阵 | `pnpm inspect:release-manifests` | **PASSED**（838 路由，0 阻塞，POL-21 15/15，POL-23 就绪） |
| 370 迁移基线与 CI 编排单测 | `pnpm check:migration-baseline && pnpm test:ci-orchestration` | **370 基线无漂移，266/266 通过** |
| 业务语言与分档自检 | `pnpm check:business-language && node scripts/verify-verification-tier.mjs --explain --declare T1` | **通过（自动分档 T1 ✓）** |
| 本地 Docker 一次性容器与匿名卷清理 | `pnpm verify:docker-cleanup:local` | **57/57 脚本通过，`leakedVolumes: 0`** |

## 3. 真实 PG16 六大验收场景明细（`0e943d72c`）

- **场景 A（权限隔离）**：`finance_staff` / `finance_director` 调用 `GET /project-cash-returns/options` 与 `POST /project-cash-returns` 均返回 `403`；在任公共现金保管人（`comprehensive_director`）正常放行 `200`。
- **场景 B（整笔表内合同回流 + 私有凭证下载鉴权）**：一标段原 100 万雄程商贸成本，登记回流 100 万（实收 98 万 + 手续费 2 万，关联表内合同与图片凭证）：
  - 公共现金余额 `10,000.0000 -> 990,000.0000`；`RegisteredFundAdvanceReceipt` 仍为 `0`（未混入待归还本金）；
  - 项目一合并成本 `100 万 -> 2 万`（V1 `2000000` 分，V2 `20000.0000` 元），项目确认收入仍为 `0`，项目实际现金流入 `98 万`；
  - 雄程商贸在一标段公司分账成本 `100 万 -> 0`、往来差额 `0`（无虚假内部债、无手续费串公司），盛泰建筑分账不受影响；
  - 凭证下载票据：`finance_director` 返回 `201` 短期票据，`employee` 越权返回 `403`。
- **场景 C（混合部分回流：60 万真实结算 + 40 万现金回流）**：二标段原 100 万雄程商贸成本，登记回流 40 万（实收 39.2 万 + 手续费 0.8 万）：
  - 公共现金余额 `990,000.0000 -> 1,382,000.0000`；
  - 项目二合并成本 `100 万 -> 60.8 万`（`60800000` 分）；雄程商贸分账成本精确留存 `60 万`（`60000000` 分）。
- **场景 D（无结算特例 `reduceOriginalCost = false`）**：二标段登记 20 万（实收 19.6 万 + 手续费 0.4 万，不冲减原成本）：
  - 公共现金余额 `1,382,000.0000 -> 1,578,000.0000`；
  - 项目二合并成本 `60.8 万 -> 61.2 万`（`61200000` 分，仅新增 0.4 万手续费），雄程商贸分账保持 `60 万`。
- **场景 E（原登记人直接冲销 + 不可篡改防线）**：原保管人直接冲销场景 D 记录：
  - 公共现金立即回退至 `1,382,000.0000`，项目二合并成本立即回退至 `60.8 万`（快照缓存水位失效生效）；
  - 重复冲销返回 `409`，数据库触发器拦截直接 `DELETE`。
- **场景 F（已动用批次冲销阻断）**：从场景 C 的 39.2 万回流专款批次实付报销 1,000 元后（余额 `1,381,000.0000`）：
  - 列表返回 `reversible: false` 并提示「剩余可用余额不足」；
  - 强行提交 `POST /project-cash-returns/:id/reversals` 被服务端与数据库防线返回 `409` 拦截。

## 4. 未覆盖边界说明

- 本次实测均在本地隔离一次性 PostgreSQL 16 容器与本地私有文件存储目录完成，未触碰 `jgzg-prod` 生产服务器、生产数据库或腾讯云 COS 私有桶。
- 尚未在真实浏览器端对「资金账户 -> 项目现金回流」执行人工目视点验（待合并上线前或上线后首笔真实业务观察核对）。
- 第二批分支已推送至 PR `#586` 并通过全量 GitHub Actions CI 验收，等待业务所有者明确确认后再执行合并与生产发布。
