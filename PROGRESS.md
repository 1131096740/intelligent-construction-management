# 建工智管当前状态

## 2026-12-09 生产上线 `154fa844f`（379 迁移基线 + 资金全量业务明细账、无合同线下已付补录闭环与会计只读查账）

- **线上版本**：`154fa844f07c657957f6f69e785c910cdaf74d8a`（PR `#637` 关闭 `#634` + PR `#641` 关闭 `#635` + PR `#642`–`#644`，`main` CI Run `48299918110` 13/13 全绿；数据库迁移基线从 `378` 推进至 **379**，终点 `20261209220000_offline_paid_backfill_records`）。
- **核心发布**：公共现金与各公司资金账户全面升级为类银行对账单式全量业务明细账（补齐合同/结算实付、红绿收支与余额列、一键查看原单、展开行查来源与凭据、零抽屉、导出对账单 CSV，`#634`）；上线「无合同线下已付单据补录」双入口全屏闭环（覆盖报销/直接付款/零星采购/员工暂支 3 态防呆、双轨审批与顶部复核提醒、合并单据上传、单次冲销回补，`#635`）；同步向会计（`finance_accountant`）开放「资金账户」及项目现金回流只读查账视图并严格拦截写操作，同时带入无固定总价表内合同 V2 送审修复（`#643`）。详见回执 [2026-12-09-prod-154fa844f-379-fund-ledger-offline-backfill-receipt.md](docs/progress/2026-12-09-prod-154fa844f-379-fund-ledger-offline-backfill-receipt.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261209-202406`（990K + 78K），同机隔离库 `jiangkong_rehearsal_379` 演练通过并清零；回滚快照 `/srv/jiangkong/apps/.rollback-20261209-pre-154fa844f/{api,web-admin}`（保留 `8985789e1` 完整运行产物）。
- **上线验收**：6 秒完成停服迁移与原子切流；6 项服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，启动后零警告日志，`https://jgzg.site/` 命中 `assets/index-B53q8ug2.js` 及 `FundAccountsPage` / `OfflinePaidBackfill{Create,Detail}Page` 新 chunk，10 组新增及核心受控接口未鉴权均返回 `401`；生产库 `379/379/0` 且角色权限核验通过；可用内存 `2.7Gi`、磁盘占用 `59%`（剩余 `24G`）。
- **下一步**：
  1. 业务侧刷新页面即可在「资金账户 → 流水与核对记录」核对逐笔业务明细，在「资金账户」卡片或「费用与报销工作台」补录无合同线下已付单据，会计亦可只读查阅全部资金账户明细；
  2. 持续观察线上新功能真实业务使用与对账反馈；上一版本回执见 [2026-12-09-prod-8985789e1-378-contract-workbench-unification-receipt.md](docs/progress/2026-12-09-prod-8985789e1-378-contract-workbench-unification-receipt.md)。
