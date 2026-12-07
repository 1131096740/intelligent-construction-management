# Issue #487 批次 1（P0）T1 验证回执（费用报销全屏子页改造、全员代办/手填报销人与取消证明人）

- 日期：2026-12-07
- 分支：`feat/487-p0-expense-claims-fullscreen`
- 代码候选 SHA：`9b26dd67da527a2dc1f2461396601c52579412c7`（本回执为纯文档追加提交，相对该 SHA 无源码、Schema 或迁移变更）
- 关联 Issue：`#487`（承接 `#471`–`#478` UI 规范基线）
- 验证分档：`验证分档: T1`（由 `pnpm verify:verification-tier:local` 自动判定）
- 外部影响：零生产操作、零生产库写入、零外部服务调用；无数据库 Schema 或迁移变更。

---

## 1. 本批次交付范围与已确认业务口径

1. **费用报销 5 处业务右侧抽屉全部改为独立全屏路由页**：
   - 新增全站共享全屏办理壳 `apps/web-admin/src/components/JgActionPageShell.vue`（TDesign Vue Next + `--jg-*` token + `jg-responsive-flow` 居中限宽，供 P0/P1/P2 复用）。
   - 删除 `ExpenseClaimCreateDrawer.vue`，新增全屏路由页 `ExpenseClaimCreatePage.vue`（`/费用与报销工作台/新建`），保留本机防丢草稿、异常提交待核对保护，并补充 `onBeforeRouteLeave`（TDesign `t-dialog` 二次确认）与 `beforeunload` 离开提醒。
   - 彻底移除 `ExpenseClaimDetailPage.vue` 中的全部 4 处抽屉（含命名导入 `<Drawer>` 登记付款、修改草稿、办理审批、调整付款主体），改为独立可刷新全屏路由：
     - `/费用与报销/:claimId/修改草稿`
     - `/费用与报销/:claimId/办理审批`
     - `/费用与报销/:claimId/调整付款主体`
     - `/费用与报销/:claimId/登记付款`
2. **放开「报销人」仅限综合部主管代办限制（后端 + 前端）**：
   - 所有有权限发起费用申请的用户均可在「本人 / 选择系统同事 / 手填报销人姓名」三模式中选择；无账号手填报销人**仅姓名必填、电话选填**（留空存 `null`）。
   - 严格留存 `handledByUserId`（经办人）与 `applicantUserId / applicantNameSnapshot / applicantPhoneSnapshot`（报销人）双字段审计留痕；员工借款抵扣仍严格绑定 `applicantUserId`；非综合采购代办仍限定在经办人有权访问的业务项目范围内（防止纯技术 `super_admin` 越权选项目）。
   - 关联原采购批次垫付报销（`actualPurchaseBatchId`）**保持仅限垫付人本人发起**（前后端双重锁定，并修补此前传空 `applicantUserId` 回退 `actorUserId` 的潜在绕过）。
3. **取消事实证明人输入并统一普通/垫付报销走并联审批**：
   - 将非项目关联原采购批次报销一并纳入 `supportsExpenseParallelApproval` 并联审批；前端新建与修改草稿彻底移除「事实证明人」输入字段，详情页仅在历史记录已存 `factWitnessNameSnapshot` 时以「历史事实证明人」只读回看；历史在途串行审批仍保持兼容。

---

## 2. 真实隔离 PostgreSQL 16 验证结果

### 2.1 `#404` 多类别报销与原采购垫付实库验证（`9b26dd67da527a2dc1f2461396601c52579412c7`）

- 命令：`pnpm verify:issue404-reimbursement:local`
- 容器与清理：一次性隔离 `postgres:16` 容器（`imageId=sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`），运行结束后脚本自动清理容器与匿名卷。
- 实库结果：**3/3 PASSED**（`worktreeClean: true`，`publicTables: 340`，`enforcementTriggers: 5`，`quantityCheckConstraints: 1`，`durationMs: 13185`）。
- 实库回执摘要：

```json
{
  "purpose": "ISSUE404_MULTI_CATEGORY_REIMBURSEMENT",
  "status": "PASSED",
  "candidateSha": "9b26dd67da527a2dc1f2461396601c52579412c7",
  "worktreeClean": true,
  "publicTables": 340,
  "enforcementTriggers": 5,
  "quantityCheckConstraints": 1,
  "durationMs": 13185
}
```

---

## 3. 单元回归、浏览器 E2E、静态门禁与全站发布清单

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| API 费用域单测（含新增代办/电话选填/采购锁定本人/并联网关回归） | `pnpm --filter @jiangkong/api exec jest src/expense-claim/ --testPathIgnorePatterns='\.pg\.'` | 17/17 套件、159/159 用例通过 |
| API 审批与综合采购关联回归 | `pnpm --filter @jiangkong/api exec jest src/approval/ src/general-procurement/ --testPathIgnorePatterns='\.pg\.'` | 30/30 套件、469/469 通过（9 skipped） |
| API 权限回归 | `pnpm --filter @jiangkong/api exec jest src/auth/ --testPathIgnorePatterns='\.pg\.'` | 13/13 套件、243/243 通过 |
| API 类型检查与 Lint | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint` | 0 错误通过 |
| Web 全量单测（含结构门禁与新路由测试） | `pnpm --filter @jiangkong/web-admin test` | 239/239 文件、2069/2069 用例通过 |
| Web 类型、Lint、UI 门禁与构建 | `pnpm --filter @jiangkong/web-admin check:ui && pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin build` | 0 错误通过 |
| 费用报销浏览器 Playwright E2E（Chromium） | `CI=true VITE_API_PROXY_TARGET=http://127.0.0.1:1 pnpm --filter @jiangkong/web-admin exec playwright test e2e/expense-claim-workbench.e2e.ts --grep-invert "其他项目付款"` | 14/14 用例通过（20.8s，含无账号手填电话选填、原采购锁定本人、离开提醒弹窗与全屏路由零 `.t-drawer` 断言） |
| 全站发布清单与中文业务语言门禁 | `NODE_OPTIONS=--max-old-space-size=4096 pnpm inspect:release-manifests && pnpm check:business-language` | 全部 `READY`（939 路由、389 页面动作、0 阻塞、15/15 跨主线） |
| 变更分档校验 | `pnpm verify:verification-tier:local` | 自动判定 `T1` |

---

## 4. 明确未覆盖边界与后续事项

1. **托管 CI 全量矩阵与真实 HTTP-PG16 用例**：本地 `verify:issue404-reimbursement:local` 通过 `prisma db push` + 迁移 ENFORCEMENT 重放完成真实 PG16 报销/垫付/防重复计成本验证；`expense-claim-entry.http.pg.spec.ts`、`pol115-expense-real.e2e.ts`、`expense-self-service-real.e2e.ts` 及完整 360 迁移账重放将在 Draft PR 推送后由 GitHub Actions 托管 CI 全量执行并核齐。
2. **既有无关 E2E 用例说明**：`e2e/expense-claim-workbench.e2e.ts` 中第 15 条「其他项目付款在三端读回计费结果并回链原费用单」测试 `OtherProjectPaymentPage.vue`（本批次未触及该页；其在主分支既有 `<t-link>` 改造后已不匹配旧 `getByRole('button', { name: '查看详情' })` 定位），不在本批次强行改写。
3. **P1 / P2 批次**：待本 Draft PR 托管 CI 全绿并获所有者确认合并后，依次推进批次 2（15 处核心业务抽屉）与批次 3（16 处剩余抽屉 + `check-ui-rules.mjs` 全站业务 `<t-drawer>`/`<Drawer>` 防回潮门禁）。
