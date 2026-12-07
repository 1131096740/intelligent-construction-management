# Issue #494 T1 验证回执（短信多场景纯文字模板、全链路退回/已签结算通知与超期自动催办）

- 日期：2026-12-07
- 分支：`feat/494-sms-domain-templates-overdue`
- 代码候选 SHA：`ee09bf98d2c13a6d26e516e4396903deb3f4b580`（本回执为纯文档追加提交，相对该 SHA 无源码、Schema 或迁移变更）
- 关联 Issue：`#494`
- 关联规格：[2026-12-07-sms-domain-templates-rejection-coverage-overdue-reminder.md](../specs/2026-12-07-sms-domain-templates-rejection-coverage-overdue-reminder.md)
- 验证分档：`验证分档: T1`（由 `pnpm verify:verification-tier:local` 自动判定）
- 外部影响：零生产操作、零生产库写入、零真实短信外发（全部测试拦截或模拟网关）；14 条新增纯文字通知短信模板已由用户授权在腾讯云后台提审并全部通过审核（模板 ID 仅交付用户写入服务器受控环境文件，不提交进仓库）。

---

## 1. 真实隔离 PostgreSQL 16 验证结果

### 1.1 `#494` 新增链路受限角色实库验证（`ee09bf98d2c13a6d26e516e4396903deb3f4b580`）

- 执行对象：`services/api/src/approval/issue494-sms-upgrade.pg.spec.ts`
- 容器与清理：本机 Unix Socket Docker（`postgres:16`，`imageId=sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`，仅监听 `127.0.0.1` 随机端口），运行结束后已执行 `docker rm --force --volumes 61a210087a68c5a225dd43a42d3f76bb5e9fc33534408066f8ea155930805c0e` 并核验 `remainingContainers=0`、`remainingVolumes=0`（匿名卷 `40a9791732181dcd7895a0299af31e67aaaeed87f0a9b447bff742ad1b8adebb` 已删除）。
- 受限运行时身份：`jiangkong_runtime_494`（`rolsuper=false`、`isDbOwner=false`；仅授 `CONNECT`、`USAGE ON SCHEMA public`、`SELECT ON ALL TABLES`、`INSERT ON public."AuditLog"`）。
- 实库发现并即时修复的问题：初跑暴露 `loadEffectiveProjectApprovalAssignments` 默认带 `FOR SHARE` 锁在只读查询/受限角色下触发 `P2010`，已在提交 `ee09bf98d` 中为超期扫描与已签结算提交通知显式传 `lockAssignments=false` 后复跑全绿。
- 实库证明输出（`durationMs=4805`，`publicTables=340`，`realExternalSends=0`）：

```json
{
  "runtimeRole": "jiangkong_runtime_494",
  "rolsuper": false,
  "isDbOwner": false,
  "afterRollbackCount": 0,
  "rejectionFailedThenRetried": "accepted",
  "signedSettlementDispatched": 1,
  "overdueDigestAccepted": 6,
  "overdueTiersConsumed": 6,
  "totalSimulatedSmsCalls": 9,
  "realExternalSends": 0
}
```

验证项覆盖：
1. 业务事务回滚后 `AuditLog` outbox 残留为 `0`。
2. 退回通知同键幂等入队、真实 `ApprovalSmsService` 精确路由至 `tpl-fund-rej`（`TemplateParamSet=[]`）、模拟失败后 `status=failed/canRetry=true`、手动重试后变 `accepted` 且不再可重试。
3. 已签结算提交待复核按人去重路由至 `tpl-settlement-duty`；已确认结算自动取消不外发。
4. 超期自动催办在真实 PG16 覆盖 `SignedContractSettlement` 与 `ApprovalInstance`：北京时间 `09:29` 跳过，`09:30` 触发并按人每日合并为 1 条 `tpl-overdue`（`TemplateParamSet=[]`），同日重入 0 条，严格按 `24h / 72h / 144h` 三档封顶（`digestAccepted=6`、`tiersConsumed=6`），且不催已驳回审批的发起人。

### 1.2 `#419` 既有退回修改通知实库回归（`ee09bf98d2c13a6d26e516e4396903deb3f4b580`）

- 命令：`pnpm verify:issue419-notification:local`
- 结果：`PASSED`（`durationMs=6830`，`publicTables=340`，`externalSends=0`，一次性容器与匿名卷自动清理）。

---

## 2. 单元回归、静态检查与全站发布清单

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| API 定向单测 | `pnpm --filter @jiangkong/api exec jest src/approval/approval-sms.service.spec.ts src/approval/independent-rejection-notification.service.spec.ts src/approval/overdue-duty-sms.service.spec.ts src/approval/approval-progress.service.spec.ts src/approval/independent-approval-progress.service.spec.ts` | 5/5 套件、128/128 用例通过（另含 `company-transfer` / `fund-account` / `expense-claim` / `contract` / `payment` 通知回归 10/10 套件 163/163 通过） |
| API 类型检查与 Lint | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint` | 0 错误通过 |
| Web 审批中心单测 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/approval-center/approval-center-view.test.ts` | 5/5 通过 |
| Web 类型、Lint 与 UI 门禁 | `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui` | 0 错误通过 |
| 全站发布清单 | `pnpm inspect:release-manifests` | 全部 `READY`（939 路由、389 页面动作、0 阻塞） |

---

## 3. 明确未覆盖边界与后续事项

1. **Schema 建立方式**：本地两项 PG16 实库用例均使用 `prisma db push`（本任务无新增 Schema 或迁移文件），完整迁移账重放与全量 13/13 托管 CI 门禁待推送分支、创建 PR 后由 GitHub Actions 核齐。
2. **浏览器真库 E2E**：本次 Web 改动仅限 `ApprovalCenterPage.vue` / `approval-center-view.ts` 的退回与逾期置顶排序和 TDesign 标签展示，已通过 Vitest、`vue-tsc`、`eslint`、`check:ui` 与全站页面动作清单校验；未重跑 Playwright 浏览器套。
3. **生产启用与真实送达**：尚未推送/合并代码、尚未在生产环境注入新通过审核的 14 个腾讯云模板 ID；真实手机送达需在正式发布并注入环境变量后，按既有口径分别记录供应商受理与手机送达。
