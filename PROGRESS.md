# 建工智管当前状态

## 2026-12-09 生产上线 `082c3b9f8`（371 迁移基线不变 + 历史接管中文 PDF 与报销作废约束双项热修）

- **线上版本**：`082c3b9f89cf41bc29aa9ad6e08d0fdba39980be`（`main` CI Run `48218665076` 13/13 全绿；数据库保持 **371 条迁移基线**不变，0 迁移、0 前端改动，纯后端发布）。
- **核心发布**：合入并上线 PR `#614`——修复历史合同接管期初结算确认依据 PDF 遇到中文/中文括号合同编号（如 `YNTT1（新运粮河分洪）-2025(分)-001`）报 `WinAnsi cannot encode` 500 错误（改用 `pdfkit` + 仓库内置思源黑体，并补齐超付期初金额口径），同时修复退回/驳回报销单点击「放弃申请」（如 `BX-20261208-002` / `003`）漏写 `voidedByUserId` 与 `voidReason` 触发 `ExpenseClaim_void_tuple_check` 报错的问题。详见回执 [2026-12-09-prod-082c3b9f8-371-takeover-pdf-and-expense-void-receipt.md](docs/progress/2026-12-09-prod-082c3b9f8-371-takeover-pdf-and-expense-void-receipt.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261209-111952`（918K + 78K）；后端回滚快照 `/srv/jiangkong/apps/.rollback-20261209-pre-082c3b9f8/api`（完整保留 `5f42765e1` 运行目录与依赖软链）。
- **上线验收**：6 个服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，启动后零警告/报错日志，`https://jgzg.site/` 返回 `200`，7 组受控接口未鉴权均返回 `401`，思源黑体资产与两处热修产物核验命中；剩余内存 `2.7Gi`、磁盘占用 `56%`（剩余 `26G`）。
- **下一步**：
  1. 合同部主管刷新后可直接点击「复核通过并归档」完成 `YNTT1（新运粮河分洪）-2025(分)-001`，综合部可正常对 `BX-20261208-002` / `003` 执行「放弃申请」并按原指引完成 `BX-20261208-004` 首任保管人确认与实付；
  2. 历史上线回执归档见 [2026-12-09-prod-5f42765e1-371-public-cash-workbench-entry.md](docs/progress/2026-12-09-prod-5f42765e1-371-public-cash-workbench-entry.md) 与 [2026-12-09-prod-a7b7f247f-370-batch9-wave2-receipt.md](docs/progress/2026-12-09-prod-a7b7f247f-370-batch9-wave2-receipt.md)。
