# 建工智管当前状态

## 2026-12-07 生产上线 `5cb42196b`（356 迁移基线全量生效）

- **线上版本**：`5cb42196bcad932888993471f2bf0ccef8fd9019`（`main`，合入 PR #448 全站飞书/Arco UI、PR #455/#456 副总经理并联审批与进销存 SSO、PR #460 极简三步新合同/历史合同接管重构与 39 项深度审计修复及极速 CI、PR #461 P0 浏览器冒烟同步）。
- **托管 CI 验证**：`main` 推送全量 CI（Run `47663483110`）13/13 全绿；354 停服基线 `c61c3b53a` 全量矩阵 CI（Run `47654206680`）57/57 全绿。
- **生产数据库状态**：`jgzg-prod` 已于 `2026-12-04 00:49` 完成 197→354 升级，本次于 `2026-12-07 00:00:31+08` 增量应用 `#355`（`20261206000000_contract_rich_html_pdf_archive_v1`）与 `#356`（`20261206200000_contract_invoice_type_none`），`_prisma_migrations` 现为 **356 条**（0 回滚/失败）。
- **备份与回滚点**：部署前执行 `jiangkong-backup` 生成快照 `20261206-234858`；旧前后端运行目录保留在 `/srv/jiangkong/apps/.rollback-20261207-pre-5cb42196b/`。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 均为 `active`，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`GET /health` 返回 `{"status":"ok","service":"jiangkong-api"}`，新路由 `/contract-takeovers/simple` 未鉴权正确返回 `401`。
- **历史记录与已知说明**：2026-12-06 及之前的历史进度归档至 [2026-12-06-archive-pre-356-progress.md](docs/progress/2026-12-06-archive-pre-356-progress.md)；`ci-full-matrix.yml` 历史 354 封口夹具尚未升至 356（日常 PR/main 走极速变更感知 CI 13/13 覆盖）。
- **下一步**：线上业务观察与真实使用反馈收集；如发现体验或业务问题，直接从最新 `main` 拉分支修复并走极速 PR 发布。
