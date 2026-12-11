# 2026-12-11 生产全量上线验收回执（`2782f54b3` · 0 新增迁移 · 整站品牌 Logo 统一为纯矢量立体建筑 SVG）

## 1. 发布概况

- **发布与验收时间**：2026-12-11 23:07 CST（已获所有者明确确认「确认上线」）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，`NODE_OPTIONS=--max-old-space-size=2560`，耗时 `4m21s`，`stage`/`snapshot`/`installed` 文件清单比对 `0` 差异）
- **线上版本 SHA**：`2782f54b370aac0bc638783d57722187b7854f19`（由前一线上基线 `639666994` 升版，合入 PR `#752`、`#753`）
- **数据库迁移基线**：维持 **391**（`20261211150000_user_form_draft_box`，`0` 新增迁移）
- **发版前 CI 证据**：`main` 全量 CI Run `#48803189537` 13/13 全部门禁通过（`success`），含 Quality gates、API 4 分片单测、Web 单测、Shared Domain 单测、3 组 PostgreSQL 16 核心门禁与 Build and smoke gates（含 UI 门禁与 P0 冒烟）。

## 2. 备份与回滚点

- **上线前全库异机备份**：`/srv/jiangkong-backups/db/jiangkong-20261211-230653.dump`（`11,914,195` 字节，已核验 `.sha256` 97 字节与成都 COS `.offsite.json` 508 字节）。
- **应用运行目录回滚快照**：`/srv/jiangkong/.deploy-evidence.8wkZFecx/previous-runtime/{api,web-admin}`（上一版 `639666994` 完整运行目录，文件清单比对 `0` 差异）。

## 3. 线上验收结果（`2026-12-11 23:08 CST` 实测）

| 验收项 | 实测结果 |
| --- | --- |
| 8 项核心服务与定时守护 | `jiangkong-api`、`nginx`、`postgresql`、`jxc-erp`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer` **8/8 全部 `active`** |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 **`runtime health ok`** |
| 数据库迁移基线 | 维持 **391**（`No pending migrations to apply.`），5 份运行角色权限脚本 `0` 报错 |
| 外网金丝雀（`https://jgzg.site`） | 首页 `/` 命中新入口 **`/assets/index-CA55o0qs.js`** `200` 并挂载 `/favicon.svg` 与 `/favicon-512.png`；`/favicon.svg` 返回 `200`（`image/svg+xml`，`868B`）；`/favicon-512.png` 返回 `200`（`image/png`，`9585B`）；`/api/health` `200`；`/api/health/readiness` `200`（`database: ok`）；未鉴权 `/api/contracts` 返回 `401` |
| API 日志与资源余量 | `jiangkong-api`（`MainPID=2526425`，`23:07:01 CST` 启动）重启后警告日志 **0 条**；可用内存 **`2.8Gi`**（总量 `3.6Gi`，已用 `865Mi`）；根分区 `/` 占用 **`41%`**（剩余 `34G`） |
