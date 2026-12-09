# 建工智管当前状态

## 2026-12-09 生产上线 `2cf0d1af6`（376 迁移基线 + 表外/对上新签用印前审批、业主主合同、付款工作台与合同入口改造）

- **线上版本**：`2cf0d1af678dda62dcbc67c802cd9f6111d3e261`（PR `#620`，`main` CI Run `48239981994` 全绿；数据库推进至 **376 条迁移基线**）。
- **核心发布**：上线合作单位多标签自动入库、合同部主管直接补录与自确认、业主主合同与补充协议台账（`#374`）；新签表外（`BW-`）/对上（`DS-`）合同用印前文档上传审批（`#375`）；付款工作台打通三类已生效表外合同「施工企业付款需求审批单」并拦截出纳出款（`#376`）；合同工作台双下拉入口重组、分类看板及项目工作台「合同与业主主合同」页签。详见回执 [2026-12-09-prod-2cf0d1af6-376-external-upward-contract-workbench-receipt.md](docs/progress/2026-12-09-prod-2cf0d1af6-376-external-upward-contract-workbench-receipt.md)。
- **备份、演练与回滚点**：发版前全库与文件备份 `20261209-140800`（962K + 78K）；同机隔离库 `jiangkong_rehearsal_376` 演练 `373 -> 376` 迁移与权限核验一次通过并彻底清理；回滚快照 `/srv/jiangkong/apps/.rollback-20261209-pre-2cf0d1af6/{api,web-admin}`。
- **上线验收**：6 项服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，启动后零警告日志，`https://jgzg.site/` 命中 `assets/index-DEFcEIXk.js`，10 组新增及核心受控接口未鉴权均返回 `401`，生产库新表角色权限全通；可用内存 `2.7Gi`、磁盘占用 `57%`（剩余 `25G`）。
- **下一步**：
  1. 业务侧刷新页面后即可在合同工作台顶部直接使用「新建合同（送审）」「登记已签合同（补录）」、在项目工作台使用「合同与业主主合同」、在付款工作台为已生效表外合同发起「施工企业付款需求审批单」；
  2. 历史上线回执归档见 [2026-12-09-prod-6f61ac10a-373-finance-split-targeted-sms-receipt.md](docs/progress/2026-12-09-prod-6f61ac10a-373-finance-split-targeted-sms-receipt.md) 与 [2026-12-09-prod-082c3b9f8-371-takeover-pdf-and-expense-void-receipt.md](docs/progress/2026-12-09-prod-082c3b9f8-371-takeover-pdf-and-expense-void-receipt.md)。
