# 建工智管当前状态

## 2026-12-10 生产上线 `3931f2f64`（纯前端零停服发布：全入口合同「计价方式」四选一收口）

- **线上版本**：前端 `3931f2f648215c2d95c6b08111579a0750ef7d13`（PR `#651` + 清单行号同步 `#652`，`main` CI Run `48456042244` 13/13 全绿）；后端 `84638b9eb` 与数据库迁移基线 **380**（`20261209230000_runtime_role_missing_function_and_archive_grants`）保持不变、零重启、零迁移。
- **核心发布**：保留 `#627` 全部后端敞口与预付款风控规则不变，仅做前端交互收口，将表内新签、表外/对上新签、业主主合同登记、表外补录、对上补录、对上金额修订与历史合同接管等 6 处表单统一合并为单个「计价方式」四选一下拉框（`固定总价 / 固定单价 / 暂定总价 / 无固定总价（按实结算）`），消除重复字段混淆。详见回执 [2026-12-10-prod-3931f2f64-web-pricing-mode-receipt.md](docs/progress/2026-12-10-prod-3931f2f64-web-pricing-mode-receipt.md)。
- **备份与回滚点**：今晨 02:30 本机快照与 03:00 成都 COS 异机库备份（`jiangkong-20261210-030001.dump`）均已核验有效；切流前留存前端回滚快照 `/srv/jiangkong/apps/.rollback-20261210-pre-3931f2f64-web/dist`（保留 `84638b9eb` / `assets/index-DsV4StBW.js`）。
- **上线验收**：零停服毫秒级原子切流；6 项核心服务与定时守护均为 `active`，`runtime health ok`，`GET /api/health` 与本地 `/health` 均返回 `200`，近 10 分钟零警告日志；`https://jgzg.site/` 命中新版 `assets/index-BUmD6KFx.js`（`200`）与 `assets/contract-pricing-mode-DyOHxk_d.js`，受控核心接口未鉴权均返回 `401`；可用内存 `2.7Gi`、磁盘占用 `60%`（剩余 `24G`）。
- **下一步**：
  1. 合同部员工刷新浏览器即可在全部合同入口直接使用新版「计价方式」四选一下拉框；
  2. 待所有者验看配套新版 PDF 手册与全 8 章高清教学视频后，确认合入 `feat/632-contract-training-video` 并收口 `#632` / `#625`；上一份已归档发版回执见 [2026-12-09-prod-154fa844f-379-fund-ledger-offline-backfill-receipt.md](docs/progress/2026-12-09-prod-154fa844f-379-fund-ledger-offline-backfill-receipt.md)。
