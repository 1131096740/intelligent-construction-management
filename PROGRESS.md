# 建工智管当前状态

## 2026-12-09 生产上线 `5f42765e1`（371 迁移基线 + 公共现金实付集中入口与第 10 批权限收口）

- **线上版本**：`5f42765e197f1440579569f3dcb7b500e43c03c6`（`main` CI Run `48214671879` 13/13 全绿；数据库推进至 **371 条迁移基线**）。
- **核心发布**：合入并上线 PR `#611`（综合部主管公共现金实付集中入口、首页/工作台按付款主体分流、期初登记一步认领首任保管人及 5 处未确认保管人一键引导）与 `#610` / PR `#612`（迁移 `#371`：补齐 `ContractEconomicReviewFileReference` 最小权限并物理删除已退役空列 `User.wxOpenid`）。详见回执 [2026-12-09-prod-5f42765e1-371-public-cash-workbench-entry.md](docs/progress/2026-12-09-prod-5f42765e1-371-public-cash-workbench-entry.md)。
- **备份、演练与回滚点**：发版前全库与文件备份 `20261209-104550`（910K + 78K）；同机隔离库 `jiangkong_rehearsal_371` 演练 `370 -> 371` 一次通过并彻底清理；回滚目录 `/srv/jiangkong/apps/.rollback-20261209-pre-5f42765e1/{api,web-admin}`（完整保留 `a7b7f247f` 前端与 `96b4af8a4` 后端）。
- **上线验收**：6 个服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，启动后零警告日志，`https://jgzg.site/` 返回 `200` 命中 `assets/index-BiW-wnYw.js`，7 组受控接口未鉴权均返回 `401`，数据库 `371` 条迁移零失败、`BX-20261208-004` 状态完好；剩余内存 `2.7Gi`、磁盘占用 `56%`（剩余 `26G`）。
- **下一步**：
  1. 综合部主管（杨颖）打开「资金办理工作台」或「资金账户」，按页面黄色提示一键登记本人为首任保管人，随后在「资金办理工作台 → 待我办理」直接点「登记实付」完成 `BX-20261208-004`；
  2. 历史上线回执归档见 [2026-12-09-prod-a7b7f247f-370-batch9-wave2-receipt.md](docs/progress/2026-12-09-prod-a7b7f247f-370-batch9-wave2-receipt.md) 与 [2026-12-09-prod-7419cc1e6-370-batch9-wave1-receipt.md](docs/progress/2026-12-09-prod-7419cc1e6-370-batch9-wave1-receipt.md)。
