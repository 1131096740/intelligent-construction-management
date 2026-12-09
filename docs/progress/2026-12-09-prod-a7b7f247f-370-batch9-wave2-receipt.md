# 2026-12-09 生产上线回执：`a7b7f247f`（370 迁移基线不变 + 四维体检第 9 批全面收官上线）

- **上线日期**：2026-12-09 09:48（+08:00）
- **线上主干提交**：`a7b7f247fecd98aeeb26c493b42f981894161faa`（`main` CI Run `48206694878`：**completed / success**）
- **合入变更**（相对上一线上版本 `7419cc1e6`，零数据库迁移、零后端运行代码变更）：
  1. `#597` / PR `#598`（T3，B2a）：12 域短信硬编码 AST 证明替换为路由守卫与语义消费校验；
  2. PR `#601`（T3）：归档第 9 批首波 `7419cc1e6` 生产上线回执与进度卡；
  3. `#602` / PR `#603`（T2，B2b）：6 份合同硬编码 AST 证明替换为与 API 文件路径解耦的语义校验，净删 3,814 行；
  4. PR `#605`（T3）：CI `actions/cache` 升级至 v6.1.0 并收口前端 Vue 模板格式 lint 提示；
  5. `#604` / PR `#606`（T2，第 9 批 3b）：完成 `apps/web-admin/src/api/core-flow-read.api.ts` 收官拆分（拆出合同、付款、结算、私有文件 4 个领域模块，累计从 7,443 行瘦身至 23 行，-99.7%）；
  6. `#607` / PR `#608`（T2，第 9 批 4b）：合同、付款、费用报销三大审批详情页抽离 7 个纯只读子组件，页面再减重 1,001 行并消除费用明细 3 处重复代码。
- **所有者确认**：已向业务所有者交底改动范围、零后端/零迁移风险评估与回滚点并获明确「3（确认上线 + 看第 10 批）」授权。

## 1. 发版前备份与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-094806`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-094806.sql.gz`（898K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-094806.tar.gz`（78K）
- **独立发布产物目录**：`/srv/jiangkong/releases/a7b7f247fecd98aeeb26c493b42f981894161faa/apps/web-admin/dist`（`services/api/`、`packages/shared-domain/`、`pnpm-lock.yaml` 相对 `7419cc1e6` 零变化，后端零中断无需重启）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-a7b7f247f/web-admin/dist`（完整保留上一版 `7419cc1e6` 前端产物）。
- **平滑切换**：`2026-12-09 09:48:08 CST` 完成前端 `dist` 目录原子切换与 `nginx -t && systemctl reload nginx`，后端 API 零中断。

## 2. 上线后只读验收证据

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `journalctl -u jiangkong-api --since "2026-12-09 08:16:51" -p warning` -> `-- No entries --`（0 警告 / 0 错误）；
  - 当日异机备份核验（09:45）：`jiangkong-20261209-030001.dump` 有效。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-sR42s8-V.js` 与 `ContractDetailPage-C7cByazG.js`；
  - `https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` -> `HTTP/2 200`（`content-type: application/javascript`）；
  - 7 组核心受控接口（`/api/project-cash-returns`、`/api/temporary-contract-advances`、`/api/fund-accounts`、`/api/expense-claims`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `401`。
- **数据库与主机资源**：
  - `_prisma_migrations`：`370 | 20261208210000_project_cash_return_registration | 0`（0 新增迁移，0 未完成/失败）；
  - 主机可用内存 `2.6Gi`（已用 `1.0Gi` / 总 `3.6Gi`），根分区磁盘占用 `55%`（剩余 `26G`）。
