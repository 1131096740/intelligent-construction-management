# 建工智管当前状态

## 2026-12-09 生产上线 `16aeff3b0`（378 迁移基线 + 采购直连付款清理、费用与报销整合及 7 项漏洞修复）

- **线上版本**：`16aeff3b0423c45fbffb193b0fd9c53857308070`（第一批 PR `#624` + 第二批 PR `#633`，`main` CI Run `48268002958` 13/13 全绿；数据库推进至 **378 条迁移基线**）。
- **核心发布**：上线零星材料采购与综合采购直连付款及垫付报销、合并零星付款工作台、下线采购批次与历史收货、付款单保留发票资料补传与综合采购付款保留副总节点（`#377`）；取消独立「其他项目付款」入口并整合进「费用与报销工作台」三类合一、全员可发起项目及公司日常无合同直接付款、修复全部 7 项体检漏洞（代人补传、查看权限、凭证与归档 PDF 下载、台账导出待付额、北京时间校验、出纳短信提醒、草稿编辑与银行卡号一键复制）并重做手机友好单屏新建/编辑页（`#378`）。详见回执 [2026-12-09-prod-16aeff3b0-378-procurement-direct-payment-and-expense-consolidation-receipt.md](docs/progress/2026-12-09-prod-16aeff3b0-378-procurement-direct-payment-and-expense-consolidation-receipt.md)。
- **备份、演练与回滚点**：发版前全库与文件备份 `20261209-171728`（987K + 78K）；同机隔离库 `jiangkong_rehearsal_378` 演练 `376 -> 378` 迁移与 8 项角色权限一次通过并彻底清理；回滚快照 `/srv/jiangkong/apps/.rollback-20261209-pre-16aeff3b0/{api,web-admin}`。
- **上线验收**：6 项服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，启动后零警告日志，`https://jgzg.site/` 命中 `assets/index-C3Xl-AbO.js`，10 组新增及核心受控接口未鉴权均返回 `401`，生产库 `378/378` 与角色权限全通；可用内存 `2.7Gi`、磁盘占用 `58%`（剩余 `25G`）。
- **下一步**：
  1. 业务侧刷新页面后即可在「零星采购工作台」「综合采购」直接发起付款审批或垫付报销，在「费用与报销工作台」统一使用三类申请与手机端单屏填报；
  2. 后续如需推进第三批体验增强（记住个人常用银行卡、复制再报一笔、审批后未付款作废/退回通道等），另开新分支排期；历史上线回执归档见 [2026-12-09-prod-2cf0d1af6-376-external-upward-contract-workbench-receipt.md](docs/progress/2026-12-09-prod-2cf0d1af6-376-external-upward-contract-workbench-receipt.md)。
