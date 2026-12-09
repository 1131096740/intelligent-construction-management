# 建工智管当前状态

## 2026-12-09 生产上线 `8985789e1`（378 迁移基线 + 合同工作台三入口统一、对上历史接管、无固定总价与全口径合同台账）

- **线上版本**：`8985789e15c04d0bb43c7337c436cccdd87df7c7`（PR `#638` 关闭 `#626`–`#629` + 清单同步 PR `#639`，`main` CI Run `48281322414` 12/12 全绿；数据库维持 **378 条迁移基线**，无新增迁移）。
- **核心发布**：打通「对上合同（施工企业 ↔ 我方公司）」历史合同接管（`#626`）；新签与接管全入口统一支持「无固定总价」并落地预付款硬上限校验与全站口径统一（`#627`）；新增独立全页「已签合同补录」专页并赋予合同专员补录权限、统一合同工作台顶部三组对称入口与左侧 5 项清晰导航（`#628`）；升级「合同台账」为 4 类生效合同全口径台账（4 张分项统计卡物理隔离、多维筛选与全口径 Excel 导出，`#629`）。详见回执 [2026-12-09-prod-8985789e1-378-contract-workbench-unification-receipt.md](docs/progress/2026-12-09-prod-8985789e1-378-contract-workbench-unification-receipt.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261209-180342`（990K + 78K）；回滚快照 `/srv/jiangkong/apps/.rollback-20261209-pre-8985789e1/{api,web-admin}`（保留 `16aeff3b0` 完整运行产物）。
- **上线验收**：6 项服务与定时守护均为 `active`，`runtime health ok`，`GET /health` 返回 `200`（5 秒就绪），启动后零警告日志，`https://jgzg.site/` 命中 `assets/index-B_4jtoiD.js` 与 `SignedContractRecordPage-NLjQ9Mmk.js`，12 组新增及核心受控接口未鉴权均返回 `401`；可用内存 `2.7Gi`、磁盘占用 `58%`（剩余 `24G`）。
- **下一步**：
  1. 业务侧刷新页面后即可在统一后的「合同工作台 / 已签合同补录 / 历史合同接管 / 合同台账」使用全部新能力；
  2. 收到所有者录制的真人试音干声后，基于已上线的正式界面启动第二阶段合同部培训手册（PDF）与长教学视频（`#630`–`#632`）；上一版本回执见 [2026-12-09-prod-16aeff3b0-378-procurement-direct-payment-and-expense-consolidation-receipt.md](docs/progress/2026-12-09-prod-16aeff3b0-378-procurement-direct-payment-and-expense-consolidation-receipt.md)。
