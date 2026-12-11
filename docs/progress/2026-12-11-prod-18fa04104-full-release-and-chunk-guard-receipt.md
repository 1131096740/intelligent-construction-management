# 2026-12-11 生产全量上线与白屏根治验收回执（`18fa04104` · 迁移 386 → 389 + Nginx 缓存/并发治理）

## 1. 发布概况

- **发布时间**：2026-12-11 13:09 CST（已获所有者明确确认 Nginx 调优、PR 合并与方案 B 全量上线）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`）+ 生产 Nginx 配置热重载调优
- **线上版本 SHA**：`18fa0410404f990cb22b52ae4c33c779d7216fb8`（由前一线上基线 `e7f9c3082` 升版，含 PR `#722`/`#723`/`#726`/`#728`/`#731`/`#732`/`#733`/`#734`/`#735`）
- **数据库迁移基线**：由 **386**（`20261210170000_operating_projection_watermark_and_storage_tuning`）平滑升至 **389**（`20261211130000_expense_claim_payment_batches`），新增 3 项迁移：
  1. `20261211010000_operational_payment_and_loan_opening_treatment`（`#704`）
  2. `20261211120000_expense_claim_merged_procurement_links`（`#708`）
  3. `20261211130000_expense_claim_payment_batches`（`#710`）
- **发版前 CI 证据**：`main` 全量 CI Run `48715934166` 全部门禁通过（含 PostgreSQL 16 核心门禁、前后端全量单测、构建与 P0 真实浏览器冒烟、发布门禁）。

## 2. 变更与止血范围

1. **生产 Nginx 根治 503 缓存中毒与静态并发误伤**（12:34 CST 零停服热重载，不动同机 `/jxc/`）：
   - 站点顶层单 IP 并发连接上限 `limit_conn jgzg_conn 40;` 放宽至 `200;` 并设为返回 `429`；
   - 将 `limit_conn jgzg_conn 60; limit_conn_status 429;` 下沉至 `location /api/`；
   - `location ^~ /assets/` 移除 `Cache-Control ... immutable` 末尾的 `always` 与冗余 `expires 1y;`，杜绝 `404`/`429`/`5xx` 错误被浏览器永久缓存。
2. **新标签页白屏死循环根治与全员自动绕开旧缓存**（`#734` + `#735`）：
   - `chunk-reload-guard.ts` 统一标准化中文路径并加入全局熔断；
   - `App.vue` 增加顶层 chunk 加载失败恢复卡片；`routes/index.ts` 为未匹配路径兜底重定向至 `/首页`（未登录跳 `/login`）；修复零星采购收货页死链与业主合同附件预览；
   - `SignedContractRecordPage.vue` 改为按需异步加载三类面板；`vite.config.ts` 合并过碎分包（238 → 158）并启用 `-r2` 资源文件名后缀，上线后全员浏览器自动绕开旧的中毒缓存。
3. **随 `18fa04104` 一并上线的业务与运维能力**：历史收款（`#690`）、费用/零星材料/暂支期初核销（`#704`）、工作日 09:30/14:30 汇总短信与 30 条纯文字模板（`#715`/`#716`）、合并采购员工报销与批量付款（`#707`/`#731`）、架构边界门禁（`#732`）与每日只读对账巡检脚本（`#733`）。

## 3. 隔离演练、备份与回滚点

- **隔离临时库演练**：先以今日 03:00 生产全库备份 `jiangkong-20261211-030001.dump` 在临时库 `jiangkong_rehearsal_18fa0410` 演练 386 → 389 迁移、全部 5 份最小权限脚本与 `verify-operating-ledger-runtime-role.sh`，19 秒一次全绿后自动销毁临时库。
- **上线前全库异机备份**：`/srv/jiangkong-backups/db/jiangkong-20261211-130850.dump`（已核验 `.sha256` 与成都 COS `.offsite.json` 回执）。
- **应用与配置回滚点**：
  - Nginx 原配置备份：`/etc/nginx/backups/jiangkong.20261211-123449.bak`
  - 应用运行目录回滚快照：`/srv/jiangkong/.deploy-evidence.zFKYZlPv/previous-runtime/{api,web-admin}`（文件清单比对 0 差异）。

## 4. 线上验收结果

| 验收项 | 实测结果 |
| --- | --- |
| 6 项核心服务与定时守护 | `jiangkong-api` / `nginx` / `postgresql` / `jiangkong-healthcheck.timer` / `jiangkong-db-backup-monitor.timer` / `certbot.timer` 全部 `active` |
| 运维健康探针 | `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok` |
| 数据库迁移与权限 | `_prisma_migrations` 已达 **389**（`20261211130000_expense_claim_payment_batches`），`verify-operating-ledger-runtime-role.sh` 0 报错 |
| 新前端与缓存头治理 | `https://jgzg.site/` 命中 `/assets/index-Ccs7I-a2.js`（`200`），`-r2` 资源共 841 份，旧中毒文件 `JgActionPageShell-Futs_YBs.css` / `JgFullscreenActionPage-Bu3uno7k.css` 已全部清除；缺失资源 `404` 不再携带 `Cache-Control: immutable` |
| API 健康与鉴权边界 | `/api/health` 返回 `ok`，`/api/health/readiness` 返回 `ready (database: ok)`，未鉴权 `/api/contracts` 返回 `401` |
| 运行资源与告警日志 | 重启后 `jiangkong-api` 警告日志 **0 条**；可用内存 `2.8Gi`，根分区占用 `38%`（剩余 `36G`） |
