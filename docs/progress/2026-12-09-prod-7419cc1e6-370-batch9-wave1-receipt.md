# 2026-12-09 生产上线回执：`7419cc1e6`（370 迁移基线不变 + 四维体检第 9 批首波上线）

- **上线日期**：2026-12-09 08:16（+08:00）
- **线上主干提交**：`7419cc1e6cc73c3881c5f9cf2e181790348794e7`（`main` CI Run `48123681810`：**13/13 全绿**）
- **合入变更**（相对上一线上版本 `96b4af8a4`，零数据库迁移）：
  1. `#589` / PR `#590`（T1）：费用资金通知轮询服务 `ExpenseClaimFundingNotificationService` 迁入 `DutyNotificationPollingBase` 统一轮询基类；
  2. `#591` / PR `#592`（T3）：产出全站清单精简评估报告；
  3. `#593` / PR `#594`（T3，B1）：全站清单单进程复用提速 61.1%（`126.5s -> 49.2s`），移除 4 份纯派生快照（净删 91,967 行），补齐前端 API 转发导出解析；
  4. `#595` / PR `#596`（T2，第 9 批 3a）：`apps/web-admin/src/api/core-flow-read.api.ts` 由 7,443 行拆解瘦身至 2,519 行（-66.2%），拆出 7 个域/类型模块并保持 100% 向后兼容；
  5. `#599` / PR `#600`（T2，第 9 批 4a）：新增 `JgApprovalDetailShell.vue` 与 `approval-detail-layout.css`，全部 7 个大型审批详情页接入共用壳并净删 1,083 行重复代码。
- **所有者确认**：已提前向业务所有者交底发布范围、风险与回滚点并获明确「确认上线」授权。

## 1. 发版前备份与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-081555`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-081555.sql.gz`（895K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-081555.tar.gz`（78K）
- **独立发布产物目录**：`/srv/jiangkong/releases/7419cc1e6cc73c3881c5f9cf2e181790348794e7/{services/api/dist,apps/web-admin/dist}`（`package.json` / `pnpm-lock.yaml` / `prisma` / `shared-domain` 相对 `96b4af8a4` 零变化，复用已验证的 Linux 原生 `node_modules` 软链）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-7419cc1e6/{api,web-admin}`（完整保留上一版 `96b4af8a4` 前后端产物及依赖软链）。
- **平滑切换与重启**：`2026-12-09 08:16:52` 完成前后端目录原子切换、`jiangkong-api` 重启与 `nginx -t && systemctl reload nginx`，第 5 秒探活返回 `runtime health ok`。

## 2. 上线后只读验收证据

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与启动日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `Nest application successfully started +289ms`；
  - `journalctl -u jiangkong-api --since "2026-12-09 08:16:51" -p warning` -> `-- No entries --`（0 警告 / 0 错误）；
  - 确认线上已生效 `DutyNotificationPollingBase` 与 `2026-12-09 08:16` 前端构建产物。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`；
  - `https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` -> `HTTP/2 200`（`content-type: application/javascript`）；
  - 7 组核心受控接口（`/api/project-cash-returns`、`/api/temporary-contract-advances`、`/api/fund-accounts`、`/api/expense-claims`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `401`。
- **数据库与主机资源**：
  - `_prisma_migrations`：`370 | 20261208210000_project_cash_return_registration | 0`（0 新增迁移，0 未完成/失败）；
  - 主机可用内存 `2.7Gi`（已用 `942Mi` / 总 `3.6Gi`），根分区磁盘占用 `55%`（剩余 `26G`）。
