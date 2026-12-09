# Issue #597 T3 验证回执（第 9 批-B2a：用后端单测与路由守卫校验替换 12 域短信字面 AST 证明并松绑父页面硬编码）

- **关联单据**：#597（父单 #510，接续 #591 方案 B 第二阶段与 #595 第 3a 步）
- **验证分档**：`T3`（仅改动 `scripts/` 与回执文档，零改动后端运行代码、数据库 Schema/迁移与前端业务代码）
- **改动规模**：`scripts/lib/whole-site-page-action-manifest.mjs` **净删 958 行**（24,357 → 23,399 行），`scripts/inspect-whole-site-page-action-manifest.test.mjs` 精简 121 行，总计净删 **1,079 行**脆性源码字面 AST 证明代码。

## 先验后撤：12 域后端短信单测覆盖确认

在撤除 12 个 `*SmsAuthorityIsProven` 后端源码字面 AST 校验函数前，已全部实测确认 12 个短信通知域均具备可执行 Jest 单测 / HTTP 集成测试（`23/23` 非 PG 套件、**`277/277` 用例全通过**，耗时 5.22 秒）：

1. 付款执行（`registeredPaymentSmsAuthority`）：`registered-payment-execution.http.spec.ts`
2. 资金互转（`fundTransferSmsAuthority`）：`fund-account-transfer-notification.service.spec.ts`
3. 银行核验（`bankDutySmsAuthority`）：`contract-bank-verification-notification.service.spec.ts`
4. 独立台账 4 域（`ledgerDutySmsAuthority`）：`contract-economic-review-finance-notification.spec.ts`、`contract-proxy-notification.service.spec.ts`、`upward-amount-notification.service.spec.ts`、`upward-receipt-match-notification.service.spec.ts`
5. 余额复核（`balanceDutySmsAuthority`）：`fund-balance-review-notification.service.spec.ts`
6. 付款审批（`paymentApprovalSmsAuthority`）：`payment-approval-notification.service.spec.ts`
7. 垫资本金归还（`principalDutySmsAuthority`）：`fund-principal-return-notification.service.spec.ts`
8. 审批进度与费用审批（`approvalSmsAuthority`）：`expense-claim-funding-notification.service.spec.ts`（9/9）、`approval-progress.service.spec.ts`
9. 公司互转（`companyDutySmsAuthority`）：`company-transfer-notification.service.spec.ts` + `company-transfer-notification-integration.spec.ts`
10. 综合采购（`generalProcurementDutySmsAuthority`）：`general-procurement-request.http.spec.ts`
11. 零星采购（`spotProcurementDutySmsAuthority`）：`spot-procurement-approval-notification.service.spec.ts`、`spot-payment-execution-notification.service.spec.ts`、`spot-procurement-receipt-review-notification.service.spec.ts`
12. 合同与完工（`contractDutySmsAuthority`）：`contract-duty-notification.service.spec.ts`、`contract-work-completion-notification.service.spec.ts`

## 保留的安全不变量与松绑效果

1. **后端运行期路由与权限守卫校验 100% 保留**：`dutySmsReadAndWriteAuthoritiesMatch` 与 `multiDutySmsReadAndWriteAuthoritiesMatch` 继续对全部 15 个单待办短信域 + 4 个多待办短信域的 `GET` 状态与 `POST /retry` 重试路由执行 `nestManifest` 严格核验（`authentication === "authenticated"`、`!isPublic`、精确控制器/方法/岗位与 `requiredProjectAction` 一致）。
2. **前端面板能力支配与域覆盖语义校验**：
   - `DutySmsStatusPanel.vue` / `MultiDutySmsStatusPanel.vue` 仍必须受服务端 `notice.canRetry` 布尔能力支配，且绑定与允许域完全一致的 GET/POST `/retry` 路由；
   - 新增 `collectReachableSmsPanelDomains`：验证所有已登记域均存在可达生产 Vue 消费者传入 `domain` 与 `:business-id`（同时原生支持共享审批详情壳转发 `:domain` / `:business-id`），彻底解除原 `DUTY_SMS_DOMAINS` / `MULTI_SMS_DOMAINS` 对具体父页面文件名和字面 `v-if` 表达式的硬绑定，为第 4 步抽取共用审批详情壳组件铺路。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 12 域后端短信单测与 HTTP 回归 | `pnpm --filter @jiangkong/api exec jest --testPathPattern '(notification\|registered-payment-execution\.http\|general-procurement-request\.http).*\.spec\.ts$'` | **PASS**（23/23 套件、**277/277** 用例全通过，5.22s） |
| 全站 10 项共享清单门禁 | `pnpm inspect:release-manifests --skip-build` | **PASS**（**47,241 ms**，838 routes，736 wrappers / 820 bindings，424 actions，0 blockers，清单 0 漂移） |
| 更新后短信门禁单测（含共享壳转发） | `node --test --test-name-pattern="SMS retry" scripts/inspect-whole-site-page-action-manifest.test.mjs` | **PASS**（2/2 通过） |
| CI 编排与门禁单测 | `pnpm test:ci-orchestration` | **PASS**（**266/266**） |
| 中文业务语言检查 | `pnpm check:business-language` | **PASS** |
| 变更分档检查 | `pnpm verify:verification-tier:local` | **PASS**（`T3`） |

## 未覆盖边界

- 未触碰任何后端运行源码、`services/api/prisma/*.json` 及生产服务器（`jgzg-prod`）、生产数据库、腾讯云 COS。
