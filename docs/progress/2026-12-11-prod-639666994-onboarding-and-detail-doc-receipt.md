# 2026-12-11 生产全量上线验收回执（`639666994` · 0 新增迁移 · 入职申请顶部仅展未办结 + 审批单移入员工详情）

## 1. 发布概况

- **发布与验收时间**：2026-12-11 22:13 CST（已获所有者明确确认「确认上线」）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，`NODE_OPTIONS=--max-old-space-size=2560`，耗时 `4m24s`，`stage`/`snapshot`/`installed` 文件清单比对 `0` 差异）
- **线上版本 SHA**：`639666994d2044177301efb179a23957498a0441`（由前一线上基线 `cce95c5d9` 升版，合入 PR `#750`、`#751`）
- **数据库迁移基线**：维持 **391**（`20261211150000_user_form_draft_box`，`0` 新增迁移）
- **发版前 CI 证据**：`main` 全量 CI Run `#48797594807` 13/13 全部门禁通过（`success`），含 Quality gates、API 4 分片单测、Web 单测、Shared Domain 单测、3 组 PostgreSQL 16 核心门禁与 Build and smoke gates（含全站清单与 P0 冒烟）。

## 2. 备份与回滚点

- **上线前全库异机备份**：`/srv/jiangkong-backups/db/jiangkong-20261211-221222.dump`（`11,913,907` 字节，已核验 `.sha256` 97 字节与成都 COS `.offsite.json` 508 字节）。
- **应用运行目录回滚快照**：`/srv/jiangkong/.deploy-evidence.bDJBKAtt/previous-runtime/{api,web-admin}`（上一版 `cce95c5d9` 完整运行目录，文件清单比对 `0` 差异）。

## 3. 线上验收结果（`2026-12-11 22:13 CST` 实测）

| 验收项 | 实测结果 |
| --- | --- |
| 8 项核心服务与定时守护 | `jiangkong-api`、`nginx`、`postgresql`、`jxc-erp`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer` **8/8 全部 `active`** |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 **`runtime health ok`** |
| 数据库迁移基线 | 维持 **391**（`No pending migrations to apply.`），5 份运行角色权限脚本 `0` 报错 |
| 外网金丝雀（`https://jgzg.site`） | 首页 `/` 命中新入口 **`/assets/index-DsnJkJso.js`** `200`；`/api/health` `200`；`/api/health/readiness` `200`（`database: ok`）；未鉴权 `/api/contracts` 与 `/api/employee-onboarding/applications` 均返回 `401` |
| API 日志与资源余量 | `jiangkong-api`（`MainPID=2511132`，`22:12:31 CST` 启动）重启后警告日志 **0 条**；可用内存 **`2.8Gi`**（总量 `3.6Gi`，已用 `851Mi`）；根分区 `/` 占用 **`40%`**（剩余 `34G`） |
