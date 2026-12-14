# 建工智管当前状态

## 2026-12-14 生产全量上线 `2a6f44dd6`（全站审批流程图统一 + 全业务并联审批 + 北京时间修正 + 表格吸底滚动条修复）

- **线上版本**：前后端 `2a6f44dd6195e40455096d98d998a4fb66d0db8f`（涵盖 PR `#773`、`#774`、`#775`，`main` 全量 CI `#49208865487` 与 Gitleaks `#49208865527` 双绿）；通过脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-2a6f44dd6195.tar.gz`（Run `#49210097973`，0 次生产机 `pnpm install`，`75s` 一次成功）完成发版；运行时保持 Node `v22.24.0` LTS，数据库迁移基线保持 **394**（0 新增迁移）。
- **核心交付**：
  1. **全站统一可视化审批流程图 + 全部业务升级并联审批**：共用组件默认展示可视化流程图并补齐 6 个缺失详情/工作台页面；表外/对上合同、普通合同付款申请、待补合同暂付款（含转无合同费用特批）、项目支出审批、项目垫资额度全部升级为并联审批，100% 兼容在途旧串联单据，缺业主合同/超额风险确认按所有者拍板仅在董事长/总经理节点勾选；停用的旧线上结算保持只读历史不升级。
  2. **全站北京时间统一与表格吸底滚动条修复**：修复前后端展示时间与导出文件/按年编号/当日判断偶发差 8 小时问题（统一固定 `Asia/Shanghai`）；移除 `AdminLayout.vue` 持久 `translateZ(0)` 根因，彻底消除 TDesign 表格横向吸底滚动条浮在数据行中间的错位。详见回执 [2026-12-14-prod-2a6f44dd6-parallel-approvals-diagram-timezone-receipt.md](docs/progress/2026-12-14-prod-2a6f44dd6-parallel-approvals-diagram-timezone-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机备 `/srv/jiangkong-backups/db/jiangkong-20261214-124219.dump`；运行目录快照 `/srv/jiangkong/.deploy-evidence.LYcK7bF1/previous-runtime/{api,web-admin}`（上一版 `482c56a1f`）。
- **上线验收**：全套服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-DRLgpfF2.js` `200`（带 `CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、`/api/contracts` `401`、`/.env` `403`、同机 `/jxc/` `200`（独立 CSP 零污染），API（`PID 3441409`）重启后 0 告警；可用内存 `2.7Gi`、磁盘 `37%`（剩余 `36G`）。
- **下一步**：业务侧实测新版并联审批、可视化流程图、北京时间显示与表格吸底滚动条体验；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-14-prod-482c56a1f-security-upgrade-and-lock-ui-receipt.md](docs/progress/2026-12-14-prod-482c56a1f-security-upgrade-and-lock-ui-receipt.md)。
