# 2026-12-08 全站审批驳回统一展示与申请人提醒（T1 验证回执）

- **分支与候选提交**：`feat/unified-approval-rejection-ux`（业务代码提交 `cce8b6cbe9e7cff1f6a577250656c47c846d0809`，基于 `origin/main` `6e7a38457`）。
- **变更范围（0 数据库迁移，不改动审批流与权限边界）**：
  1. **统一审批进度投影**（`services/api/src/approval/approval-progress.service.ts`、`independent-approval-progress.service.ts`、`latest-approval-rejection.ts`）：
     - 活跃轮次保持原有旧轮签字隔离；已结束轮次保留本轮通过签字时间戳并识别最终驳回/退回动作；
     - 驳回/退回节点统一返回 `status = "已驳回"` 与 `rejection`（操作人、角色、动作、驳回意见、时间），顶层返回 `rejection` 摘要；
     - 已结束且未审批节点统一返回 `status = "未审批"` 并按原定冻结候选人回显（B 方案），消除已结束流程误显「暂无有效人员」，同时保持 `participants` 访问控制集合不变。
  2. **全站申请人首页驳回待办聚合**（`services/api/src/me/rejected-approval-work-items.ts`、`me.service.ts`、`general-procurement-request-work-items.ts`、`apps/web-admin/src/pages/home/home.config.ts`）：
     - 覆盖费用报销、合同、结算、付款、零星采购/付款、项目支出、公司互转、资金执行及综合采购；
     - 仅在最新一轮审批处于驳回/退回且原业务仍待修改时向申请人首页「待我处理」置顶产出红色 `已驳回` 待办（含驳回环节、驳回人与驳回意见），修改重提后自动消失，不混入审批人「待我审批」。
  3. **全站共用置顶横幅与文案统一**（`ApprovalProgressPanel.vue`、`ApprovalRejectionBanner.vue`、8 个业务详情页、费用工作台列表与审批按钮）：
     - 新增跨领域复用组件 `ApprovalRejectionBanner.vue`（TDesign `<t-alert theme="error">` + `--jg-*` token），接入费用报销（含编辑草稿页）、合同、付款、结算、零星采购、零星材料付款、项目支出与综合采购详情页顶部；
     - 费用报销列表与详情对退回草稿展示红色 `已驳回（待修改）` 与驳回意见摘要，筛选「已驳回」可准确命中；费用、付款与综合采购审批页按钮文案统一为 `驳回（退回修改）` / `驳回意见`。
- **本地验证命令与结果**：
  - `pnpm --filter @jiangkong/api exec jest --runInBand src/approval/approval-progress.service.spec.ts src/me/me.service.spec.ts src/me/rejected-approval-work-items.spec.ts src/me/work-item-action-group.spec.ts src/expense-claim/expense-claim.service.spec.ts src/general-procurement/general-procurement-request.http.spec.ts`：6/6 套件、250/250 用例通过。
  - `pnpm --filter @jiangkong/api exec jest --runInBand src/approval/approval-progress.service.spec.ts src/approval/independent-approval-progress.service.spec.ts src/approval/independent-approval-progress.sources.spec.ts src/me/rejected-approval-work-items.spec.ts`：4/4 套件、147/147 用例通过。
  - `pnpm --filter @jiangkong/api typecheck && lint && check:business-errors && build`：全部通过（扫描 1,124 个文件，0 违规）。
  - `pnpm --filter @jiangkong/web-admin test`：228/228 套件、1,912/1,912 用例全部通过。
  - `pnpm --filter @jiangkong/web-admin typecheck && lint && check:ui && build`：全部通过。
  - `pnpm verify:issue420-approval-center:local`（一次性隔离 `postgres:16` 容器，候选提交 `cce8b6cbe9e7cff1f6a577250656c47c846d0809`，`worktreeClean: true`）：3/3 用例通过（验证真实 PG/HTTP 可见性、当前轮审批单 PDF 与驳回重提不泄漏旧轮签字）。
- **未覆盖边界**：
  - 本地未运行生产环境真实短信通道与全站端到端浏览器点击回放；全量后端 4 分片单测、3 组 PG16 核心门禁与 P0 浏览器冒烟由 GitHub Actions PR CI 补齐验证。
