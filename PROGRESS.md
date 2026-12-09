# 建工智管当前状态

## 2026-12-09 生产上线 `6f61ac10a`（373 迁移基线 + 会计/出纳拆分、精准短信催办与资金账户直达复核）

- **线上版本**：`6f61ac10ac825b50a0f2e1e84a8e23190705267d`（`main` CI Run `48229979428` 13/13 全绿；数据库推进至 **373 条迁移基线**）。
- **核心发布**：合入并上线 PR `#616`（迁移 `#372`：公共现金日常资金池实付支持）与 PR `#617`（迁移 `#373`：正式新增「会计」`finance_accountant` 岗位、规范「出纳」`finance_staff` 名称与融资额度约束，收口全站精准短信/09:30 逾期催办与手动催办防群发，并在「资金账户」顶部与卡片补齐「待财务主管复核」提示与一键「处理复核」按钮）。详见回执 [2026-12-09-prod-6f61ac10a-373-finance-split-targeted-sms-receipt.md](docs/progress/2026-12-09-prod-6f61ac10a-373-finance-split-targeted-sms-receipt.md)。
- **备份、演练与回滚点**：发版前全库与文件备份 `20261209-124019`（947K + 78K）；同机隔离库 `jiangkong_rehearsal_373` 演练 `371 -> 373` 迁移与曾颖切岗一次通过并彻底清理；回滚快照 `/srv/jiangkong/apps/.rollback-20261209-pre-6f61ac10a/{api,web-admin}`。
- **上线验收与岗位切换**：6 项服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，启动后零警告日志，`https://jgzg.site/` 命中 `assets/index-i9OW5IzP.js`，8 组受控接口未鉴权均返回 `401`；已完成 **曾颖** 切换「会计」（全公司 + 6 个启用项目）并写审计日志，核验 **梁昆艳** 为「出纳」（全公司 + 6 个启用项目），线上实时权限完整性 **0 阻塞 / 0 警告**；可用内存 `2.7Gi`、磁盘占用 `57%`（剩余 `25G`）。
- **下一步**：
  1. 财务主管刷新打开「资金账户」页，可在顶部提醒区直接看到「待财务主管复核」并点「处理复核」完成待复核余额更正；曾颖与梁昆艳重新刷新页面后即按最新「会计 / 出纳」职责与精准短信口径运行；
  2. 历史上线回执归档见 [2026-12-09-prod-082c3b9f8-371-takeover-pdf-and-expense-void-receipt.md](docs/progress/2026-12-09-prod-082c3b9f8-371-takeover-pdf-and-expense-void-receipt.md) 与 [2026-12-09-prod-5f42765e1-371-public-cash-workbench-entry.md](docs/progress/2026-12-09-prod-5f42765e1-371-public-cash-workbench-entry.md)。
