# 建工智管当前状态

## 2026-12-11 生产全量上线 `a81b41d71`（迁移 389 → 390 · 全口径结算台账、付款台账期初已付与 3 项历史接管口径修复）

- **线上版本**：前后端 `a81b41d714bea75e50bfd75de7490c8694621613`（PR `#737`，`main` 全量 CI `48723578274` 13/13 全绿）；数据库迁移基线 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`，经隔离临时库演练后平滑升级）。
- **核心交付**：
  1. 「结算台账」（`/结算台账`）升级为全口径 4 类独立小计台账（表内下游、表外下游、对上应收、业主收入绝不混加，纳入历史接管期初与已签结算并修复权限与移动端布局），「结算工作台」常驻「已签结算登记」入口；
  2. 「付款台账」（`/付款管理`）只读层展示极简历史接管期初已付（标明「历史接管期初」、支持跳转原单，不重复扣减当前可用资金）；
  3. 修复 `#682` 对上简易历史合同在「已签结算登记」误判为表内下游（迁移 `#390` + 应用层防线）、往来对账单期初结算双算与 403、以及合同详情「资金与结算」页明细为空与保守可申请余额错算为 `¥0.00`。详见回执 [2026-12-11-prod-a81b41d71-full-settlement-ledger-and-opening-fixes-receipt.md](docs/progress/2026-12-11-prod-a81b41d71-full-settlement-ledger-and-opening-fixes-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `jiangkong-20261211-142358.dump`（含 `.sha256` 与成都 COS `.offsite.json`）；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.1SKgAyAk/previous-runtime/{api,web-admin}`（文件清单 `0` 差异）。
- **上线验收**：6 项核心服务与定时守护 `active`，`runtime health ok`，`GET /api/health`、`GET /api/health/readiness` 与 `https://jgzg.site/`（`assets/index-DDH16gb_.js`）均 `200`，未鉴权 `/api/contracts` 返回 `401`，重启后 0 警告日志；线上 12 笔历史接管期初结算（¥665.56 万）全口径可见，对上合同 `YNHF(海口产业园)[雄程】-材-2026-003` 已准确识别为 `upward`；可用内存 `2.8Gi`、磁盘占用 `38%`（剩余 `36G`）。
- **下一步**：通知业务与财务刷新浏览器核对新版「结算台账」「付款台账」及合同详情资金页；上一份已归档发版回执见 [2026-12-11-prod-18fa04104-full-release-and-chunk-guard-receipt.md](docs/progress/2026-12-11-prod-18fa04104-full-release-and-chunk-guard-receipt.md)。
