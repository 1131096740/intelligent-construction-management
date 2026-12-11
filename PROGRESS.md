# 建工智管当前状态

## 2026-12-11 生产全量上线 `70339a8af`（0 新增迁移 · UI/UX P0 落地、Outbox 监控修复与全绿对账基线）

- **线上版本**：前后端 `70339a8af4ee6d860e6850adbb69485f5479f66b`（`main` 全量 CI `48747302965` 13/13 全绿）；数据库迁移基线维持 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`，0 新增迁移）。
- **核心交付**：
  1. 完整落地 UI/UX 阶段一 P0（PR `#740`/`#741`：全局微交互与 1280px 侧栏修复、12 项高风险操作二次确认弹窗、V3 基础组件与结算旗舰工作台重建及服务端真筛选）；
  2. 修复 3 处 `DutyNotificationOutbox` `dead` 与 `nextAttemptAt` 监控口径（PR `#744`：每日对账脚本、`SystemHealthService` 与每周汇总脚本），消除正常排期短信误报黄灯；
  3. 事务守卫清理 1 条 `2026-12-08` 既有已完结历史通知（`audit:5dada736...`，`UPDATE 1`，保留 2 条下周一 `09:30` 正常排期短信），完整沙箱 `--dry-run` **全绿通过**：`overallStatus: healthy`、**6/6 经营账项目 0 差异**（50 条经营事实 / 82 条资金影响）、**5/5 全局红线全 `0`**（含 `outbox_dead_letters=0`）、回执 `0644` `ubuntu` 可读。详见回执 [2026-12-11-prod-70339a8af-ui-p0-and-outbox-reconciliation-receipt.md](docs/progress/2026-12-11-prod-70339a8af-ui-p0-and-outbox-reconciliation-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `jiangkong-20261211-170446.dump`（`11,898,500` 字节，含 `.sha256` 与成都 COS `.offsite.json`）；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.M7iKMfW6/previous-runtime/{api,web-admin}`（上一版 `19aa26435`）；`api.env` 备份 `/etc/jiangkong/api.env.bak-20261211-pre-reconcile`；一步停用巡检 `sudo systemctl disable --now jiangkong-daily-reconciliation.timer`。
- **上线验收**：8 项核心服务与定时守护 `active`（下次巡检 `Sat 2026-12-12 07:30:00 CST`），`runtime health ok`，外网金丝雀 `/`、`assets/index-3arcGdeM.js`、`/api/health`、`/api/health/readiness` 均 `200`，未鉴权 `/api/contracts` 返回 `401`，缺失资源 `404` 且无 `immutable`，API 重启后 0 告警日志；可用内存 `2.7Gi`、磁盘占用 `39%`（剩余 `35G`）。
- **下一步**：持续观察次日 `2026-12-12 07:30 CST` 首次全绿正式对账巡检及真实业务使用反馈；上一份已归档发版回执见 [2026-12-11-prod-19aa26435-cleanup-and-daily-reconciliation-receipt.md](docs/progress/2026-12-11-prod-19aa26435-cleanup-and-daily-reconciliation-receipt.md)。
