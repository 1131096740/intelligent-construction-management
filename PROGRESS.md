# 建工智管当前状态

## 2026-12-11 生产全量上线 `19aa26435`（0 新增迁移 · 废弃前端清理与每日 07:30 只读对账巡检启用）

- **线上版本**：前后端 `19aa264355c864be475af3320aa0d05f4e31b6f7`（PR `#739`，`main` 全量 CI `48737482920` 13/13 全绿）；数据库迁移基线维持 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`，0 新增迁移）。
- **核心交付**：
  1. 清理已退役旧前端模块与失效清单（20 个文件净减 `3,659` 行）；
  2. 安装加固版每日只读对账守护（`User=root`/`UMask=0077`，公开回执 `0644`、状态目录 `0755`、私有防抖目录 `0700`/`0600`），备份 `api.env` 并接入 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE`，启用 `jiangkong-daily-reconciliation.timer`（每日 `07:30:00 CST`，下次 `2026-12-12 07:30:00 CST`）；
  3. 完整沙箱 `--dry-run` 演练通过（`exit=0`，`ubuntu` 可读回执）：**6/6 已启用经营账项目 0 差异**（50 条经营事实 / 82 条资金影响）、4 项全局只读红线全 `0`，并检出 1 条 `2026-12-08` 既有历史 `outbox_dead_letters` 黄灯。详见回执 [2026-12-11-prod-19aa26435-cleanup-and-daily-reconciliation-receipt.md](docs/progress/2026-12-11-prod-19aa26435-cleanup-and-daily-reconciliation-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `jiangkong-20261211-160214.dump`（`11,897,575` 字节，含 `.sha256` 与成都 COS `.offsite.json`）；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.jP3W9vzE/previous-runtime/{api,web-admin}`；`api.env` 备份 `/etc/jiangkong/api.env.bak-20261211-pre-reconcile`；一步停用巡检 `sudo systemctl disable --now jiangkong-daily-reconciliation.timer`。
- **上线验收**：8 项核心服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/`、`assets/index-DDH16gb_.js`、`/api/health`、`/api/health/readiness` 均 `200`，未鉴权 `/api/contracts` 返回 `401`，缺失资源 `404` 且无 `immutable`，API 重启后 0 警告日志；可用内存 `2.8Gi`、磁盘占用 `38%`（剩余 `36G`）。
- **下一步**：跟进 `2026-12-08` 既有 `outbox_dead_letters` 历史黄灯只读排查并观察次日 `07:30` 首次正式对账巡检；上一份已归档发版回执见 [2026-12-11-prod-a81b41d71-full-settlement-ledger-and-opening-fixes-receipt.md](docs/progress/2026-12-11-prod-a81b41d71-full-settlement-ledger-and-opening-fixes-receipt.md)。
