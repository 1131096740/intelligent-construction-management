# 2026-12-09 生产上线回执：`082c3b9f8`（371 迁移基线不变 + 历史接管中文 PDF 与报销作废约束双项热修）

- **上线日期**：2026-12-09 11:20（+08:00）
- **线上主干提交**：`082c3b9f89cf41bc29aa9ad6e08d0fdba39980be`（`main` CI Run `48218665076`：13/13 项全部 **completed / success**，含 4 组后端全量单测、前端单测、P0 浏览器冒烟与 3 组 PostgreSQL 16 核心门禁）
- **合入变更**（相对上一线上版本 `5f42765e1`，**0 数据库迁移、0 前端改动、0 新增依赖**）：
  1. PR `#614`（T1）：
     - `ContractSimpleTakeoverService`：`buildOpeningSettlementEvidencePdf` 改用 `pdfkit` + 仓库内置 `NotoSansSC-Regular.otf`（思源黑体），彻底修复含中文/中文括号合同编号的历史结算型合同（如 `YNTT1（新运粮河分洪）-2025(分)-001`）在主管复核归档时抛 `WinAnsi cannot encode` 500 错误；同步计入 `historicalAdvancePaidCents` 期初已付口径。
     - `ExpenseClaimService`：`abandonReturnedClaim` 补齐写入 `voidedByUserId` 与 `voidReason`，彻底修复退回/驳回报销单点击「放弃申请」（如 `BX-20261208-002`、`BX-20261208-003`）违反 `ExpenseClaim_void_tuple_check`（SQLSTATE `23514`）报 500 的问题。
  - 详见研发与本地 T1 验证回执 [2026-12-09-takeover-opening-pdf-cjk-t1-receipt.md](2026-12-09-takeover-opening-pdf-cjk-t1-receipt.md)。
- **所有者确认**：已向业务所有者说明纯后端改动范围、约 3–5 秒重启中断风险、发版前备份与回滚点，获明确确认「确认上线」。

## 1. 发版前备份、纯净构建与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-111952`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-111952.sql.gz`（918K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-111952.tar.gz`（78K）
- **纯净产物构建**：通过 `git archive 082c3b9f89cf41bc29aa9ad6e08d0fdba39980be` 在独立临时目录隔离安装冻结依赖并编译 `services/api/dist`，确保 100% 严格对应 `082c3b9f8`、零混入本机其他分支未提交改动；上传后立即删除本机与远端临时构建包。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-082c3b9f8/api`（`cp -a` 完整保留 `5f42765e1` 后端目录与 `node_modules` 软链）。
- **原子切换**：`2026-12-09 11:20 CST` 短暂停止 `jiangkong-api`、原子替换 `/srv/jiangkong/apps/api/dist` 并重启服务，前端 `web-admin/dist`、Nginx 与 PostgreSQL 零变更。

## 2. 上线后只读验收证据

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `NestApplication` 于 `11:20:47` 正常启动完成（`+352ms`），重启后 `journalctl -u jiangkong-api -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS、受控路由与产物核验**：
  - `https://jgzg.site/` -> `HTTP 200`；
  - 7 组核心受控接口（`/api/contract-takeovers/simple`、`/api/expense-claims`、`/api/funds-workbench`、`/api/fund-accounts`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `401`；
  - 线上内置思源黑体 `/srv/jiangkong/apps/api/assets/fonts/NotoSansSC-Regular.otf`（8.0M）完整就位，`dist` 产物确认命中 `NotoSansSC-Regular.otf` 与 `voidedByUserId: actorUserId`。
- **主机资源**：可用内存 `2.7Gi`（已用 `978Mi` / 总 `3.6Gi`），根分区磁盘占用 `56%`（剩余 `26G`）。
