# 第一批：审批单留存直达原单、按钮换行截断修复与全站核心台账列补全（T1 验收回执）

- 日期：2026-12-08
- 分支：`feat/approval-documents-and-ledger-columns-ux`
- 代码候选 SHA：`903bd8307c31f72c8acd7478ac48fb29f85368fe`（基于 `origin/main` `46759419e`）
- 变更分档：`T1`（由 `pnpm verify:verification-tier:local` 自动判定）

## 改动范围

1. **审批单留存台账（`ApprovalDocumentsPage.vue` + `ApprovalFormService` + `retained-approval-summary.ts`）**
   - 后端批量查询提交人，新增 `applicantName`、`handlerName`、`submittedAt`、`targetPath` 字段，并补齐结算、费用报销、零星采购及附加审批单的 `summary.details`（甲乙方/承担公司/收款对象/采购人/供应商等）。
   - 前端新增「查看原单」直达按钮（桌面端与移动端同步支持）、新增「提交人 / 经办人」与「提交 / 完成时间」列及「全部提交人」筛选下拉；列表改为横向平滑滚动并固定首尾操作列。
2. **整站按钮换行文字截断修复**
   - `ApprovalDocumentsPage.vue`：为 `.preview-link.t-button` 补 `height: auto` 与正常行高，移除固定 `td { height: 56px }` 限制。
   - `NotionBillTable.vue`：为 `.cell-button` 补 `height: auto` 与 `padding-block`。
   - `business-layout.css`：为移动端 `.t-button` 与表格小按钮补 `height: auto`。
3. **七大核心台账列与搜索补全（兼顾旧用户个人列偏好自动并入新列）**
   - 结算工作台：新增 `合同名称`、`乙方单位`、`经办人 / 提交人`。
   - 正式结算台账（已签结算）：新增 `经办人 / 登记人`。
   - 付款台账：新增 `我方付款主体（甲方）`、`合同名称`、`付款事由`、`发起人 / 经办人`。
   - 历史合同接管：新增 `甲方单位`、`录入人`、`更新时间`。
   - 费用与报销台账 & 综合采购台账：新增 `当前节点`、`当前处理人`、`退回原因`（批量读取活跃审批进度与最新退回原因，无 N+1）。
   - 零星材料采购付款工作台：新增 `付款主体（我方公司）`、`经办人 / 申请人`。
   - 资料库：新增 `上传人` 列与关键词搜索。
4. **发布清单同步**
   - 同步刷新 `web-api-wrappers.json`、`web-page-actions.json`、`route-usage.json`、`whole-site-capability-matrix.json` 与 `whole-site-capability-matrix.md`。

## 验证命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查与 Lint | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/web-admin lint` | 通过（0 errors） |
| UI 与中文业务规范 | `pnpm --filter @jiangkong/web-admin check:ui` | 通过 |
| Web Admin 单元测试 | `pnpm --filter @jiangkong/web-admin test -- src/app/personal-table-preferences.test.ts src/pages/approval-center/ src/pages/settlements/ src/pages/payments/ src/pages/archives/ src/pages/contracts/ src/pages/expense-claims/ src/pages/general-procurement/ src/pages/spot-procurement/` | 64/64 文件、641/641 用例通过 |
| API 专项单元测试 | `pnpm --filter @jiangkong/api test -- --runInBand src/approval/active-approval-summary.spec.ts src/approval/retained-approval-form.spec.ts src/approval/approval-form.service.spec.ts src/settlement/settlement-read.service.spec.ts src/settlement/signed-settlement-ledger.service.spec.ts src/payment/payment-read.service.spec.ts src/contract-takeover/contract-simple-takeover.service.spec.ts src/expense-claim/expense-claim.service.spec.ts src/general-procurement/general-procurement-ledger-export.http.spec.ts src/general-procurement/general-procurement-request.http.spec.ts src/spot-procurement/spot-procurement-read.service.spec.ts src/archive/archive.service.spec.ts` | 12/12 套件通过 |
| 生产构建 | `pnpm --filter @jiangkong/api build && pnpm --filter @jiangkong/web-admin build` | 通过 |
| 全站发布清单校验 | `pnpm inspect:release-manifests --skip-build` | 10/10 清单 ready、0 blockers |
| PG16 真库：审批中心与审批单 | `pnpm verify:issue420-approval-center:local` | PASSED（3/3，`worktreeClean: true`，16.6s） |
| PG16 真库：四类台账与导出 | `pnpm verify:issue421b-four-ledger:local` | PASSED（5/5，`worktreeClean: true`，9.7s） |
| PG16 真库：资料库与私有附件 | `pnpm verify:issue422-archives:local` | PASSED（4/4，`worktreeClean: true`，9.1s） |
| PG16 真库：已签结算台账 | `pnpm verify:issue421-ledger:local` | PASSED（6/6，`worktreeClean: true`，8.9s） |
| PG16 真库：历史合同接管 | `pnpm verify:contract-simple-takeover:local` | PASSED（4/4，`worktreeClean: true`，10.9s） |
| 本地 Docker 资源清理核验 | `docker ps -a` | 本轮 5 个一次性 PG16 容器及匿名卷均已自动清理，0 泄漏 |

## 未覆盖边界

- 未执行真实浏览器 E2E 视觉截图回归与腾讯云生产环境发布（待 PR 合并与所有者确认后安排）。
- 本轮未修改 Prisma Schema 或数据库迁移（0 新迁移）；5 项真库回归均在一次性 PG16 容器中完成。
