# 建工智管当前状态

## 2026-12-07 生产上线 `c7d46fbc7`（360 迁移基线全量生效，`#457`/`#459` 已收口）

- **线上版本**：`c7d46fbc7c72c773794bb5b5b0d622beaf866c5d`（`main` 全量 CI Run `47759278930` **13/13 全绿**；已含 `#357–#360`、`#457` 永久只读封存关闭、`#459` 合同补充协议全 3 阶段收敛关闭、`#458` 阶段 1/3、`#466` 审批留存 PDF 预览下载、`#469` 资金执行三方独立并签与前端 UI `#479–#492`）。
- **生产升级与回执**：`jgzg-prod` 已于 `2026-12-07 14:24:46–14:24:48+08` 完成 `356 → 360` 升级（停机约 2 秒；先在隔离恢复副本 `jiangkong_rehearsal_360` 演练全绿并清理）；增量应用 `#357–#360` 后 `_prisma_migrations` = **360**（0 失败），已由 `jiangkong` 对 `jiangkong_runtime` 授予 `#358` 4 个受控删草稿函数最小 `EXECUTE`，`#360` 历史回填 9/9（0 缺口、0 禁用触发器）。详单见 [2026-12-07-rollout-checklist-356-to-360.md](docs/progress/2026-12-07-rollout-checklist-356-to-360.md)。
- **备份与回滚点**：上线前备份快照 `20261207-141047`（`/srv/backups/jiangkong/db-20261207-141047.sql.gz` + `files-20261207-141047.tar.gz`）；旧前后端运行目录保留于 `/srv/jiangkong/apps/.rollback-20261207-pre-c7d46fbc7/`。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 均为 `active`，`Nest application successfully started` 零报错，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`GET /health` 返回 `{"status":"ok","service":"jiangkong-api"}`，未鉴权路由边界均返回 `401`。
- **在途分支与下一步**：
  1. 待合入 Draft PR `#495`（`#458` 阶段 2：下线付款工作台旧阶段选择器与未用阶段分支，0 数据库迁移）；
  2. 线上真实岗位抽检与持续观察；历史回执见 [2026-12-07-prod-5cb42196b-356.md](docs/progress/2026-12-07-prod-5cb42196b-356.md) 与 [2026-12-06-archive-pre-356-progress.md](docs/progress/2026-12-06-archive-pre-356-progress.md)。
