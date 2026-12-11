# 2026-12-11 生产全量上线与每日 07:30 只读对账巡检启用验收回执（`19aa26435` · 废弃前端清理与 Layer 5 对账守护落地）

## 1. 发布概况

- **发布时间**：2026-12-11 16:04 CST（已获所有者明确确认，采用方案二：先发版 `19aa26435`，再干跑验收并启用每日 `07:30` 只读对账巡检）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，耗时 `4m04s` 完成，`stage`/`snapshot`/`installed` 文件清单比对 `0` 差异，发布后 `/srv/jiangkong/.deploy.lock` 已释放）+ 每日 `07:30` 只读对账守护安装与启用
- **线上版本 SHA**：`19aa264355c864be475af3320aa0d05f4e31b6f7`（由前一线上基线 `a81b41d71` 升版，合入 PR `#739`，含 4 个小步提交 `71d8011d6`、`55ecd5d1e`、`83265b5b5`、`2267b85fd`）
- **数据库迁移基线**：维持 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`，本次 **0 新增数据库迁移**，`No pending migrations to apply`；5 份最小权限脚本与 `verify-operating-ledger-runtime-role.sh` 全部通过）
- **发版前 CI 证据**：
  - PR `#739`（https://github.com/1131096740/intelligent-construction-management/pull/739）：PR CI 11/11 门禁全绿（1 项按变更范围跳过）；
  - `main` 全量 CI Run `#48737482920`（https://github.com/1131096740/intelligent-construction-management/actions/runs/48737482920，Attempt 2）：**13/13 全部门禁通过（`success`）**（含 `Detect changes`、`Quality gates`、`Build and smoke gates`、`Unit test gates` 6 组、`PostgreSQL 16 core gate` 3 组与 `Release gates`；Attempt 1 中 `issue420_approval_center` 偶发 GitHub runner 冷启动 PDF 渲染 30096ms/503 超时，复跑即通过）。

## 2. 本次上线与巡检启用范围

1. **已退役旧前端模块清理（净减 3,659 行）**：共变更 20 个文件（`+232 / -3,891` 行），移除已退役的现场零星采购收货旧页面簇、旧 `ActualPurchaseBatchPanel` 与对应 API 包装及失效页面动作证明，并同步刷新 `web-api` 与 `page-action` 清单，消除历史冗余代码负担。
2. **加固版每日只读对账守护（Layer 5）落地**：
   - 将守护脚本 `/usr/local/bin/jiangkong-daily-reconciliation`（`0755 root:root`）与 systemd 单元 `/etc/systemd/system/jiangkong-daily-reconciliation.{service,timer}`（`0644 root:root`）从 `releases/19aa26435...` 安装就位；
   - 按生产规范对齐加固权限：`User=root` / `Group=root` / `UMask=0077` / `ProtectSystem=strict`，状态目录 `/var/lib/jiangkong/status` 新建时显式设为 `0755 root:root`，公开回执文件 `/var/lib/jiangkong/status/daily-reconciliation.json` 显式设为 `0644 root:root`（供 `ubuntu` 运行态 API 只读），私有防抖状态目录 `/var/lib/jiangkong/reconciliation-watchdog` 严格保持 `0700 root:root`（内部文件 `0600`）。
3. **`api.env` 备份与巡检回执路径接入**：
   - 先备份 `/etc/jiangkong/api.env.bak-20261211-pre-reconcile`（`0600 root:root`）；
   - 向 `/etc/jiangkong/api.env` 安全追加 1 行 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE` 指向每日对账回执文件（权限保持 `0600 root:root`），重启 `jiangkong-api` 后 `MainPID=2412046`（`16:03:01 CST`），重启后告警日志 **0 条**。
4. **加固沙箱 `--dry-run` 演练验收与 `07:30` 定时启用**：
   - 在完整 systemd 加固沙箱下执行 `systemd-run ... --dry-run`，**成功退出（`exit=0`，耗时 `5.080s`，未发外部邮件）**；
   - 核验 `sudo -u ubuntu test -r /var/lib/jiangkong/status/daily-reconciliation.json` 返回 **`api-readable-ok`**；
   - 已启用 `jiangkong-daily-reconciliation.timer`（`enabled` 且 `active (waiting)`），`systemctl list-timers` 确认每日 `07:30:00 CST` 触发（下次触发：`Sat 2026-12-12 07:30:00 CST`）。

## 3. 首次 `--dry-run` 只读对账实测摘要

- **项目经营账核对（100% 一致）**：**6/6 个已启用经营账项目全部 `0` 差异**，累计核验 **50 条经营事实 / 82 条资金影响**（`JGXM-001` 18/18、`JGXM-002` 8/8、`JGXM-003` 4/4、`JGXM-004` 18/18、`JGXM-005` 0/0、`JGXM-006` 2/2）。
- **全局只读资金红线与附件完整性（4 项全 `0`）**：
  - 结算已付金额超过应付上限：`0`（`ok`）
  - 付款申请实付金额超过批准上限：`0`（`ok`）
  - 已生效结算关联非生效合同版本：`0`（`ok`）
  - 有效文件对象缺少存储键或大小为零：`0`（`ok`）
- **巡检首跑检出 1 条既有历史黄灯（`overallStatus: warning`，非本次发版引起）**：
  - `outbox_dead_letters`（待办通知队列存在失败或超 1 小时积压）：**1 条**（单号 `audit:5dada736a3ad56c51b90938e49350a8ef9e7e179412e1c5d4fe35a33d529de13`，元数据 `status=pending`，创建于 `2026-12-08 08:00:46`，最后更新 `2026-12-10 09:34:31`）；
  - 说明：`/系统配置 → 系统健康` 的「每日只读对账巡检」卡片当前显示 `6/6 项目 0 差异` 与黄灯「需关注」（同时验证卡片已正确读取回执）；该历史积压条目的只读根因排查已另行展开，如次日 `07:30` 首次正式巡检时尚未清理，系统将按设计发送中文「【关注提醒】」邮件提醒处理。
- *(非阻塞附注：发布末尾自动清理更早期历史快照时，对早期 root 属主目录 `.deploy-evidence.7rRGdFNp` 报过权限提示，不影响本次生效版本与新快照。)*

## 4. 备份与已验证回滚锚点

1. **停用每日 `07:30` 巡检（1 条命令、零业务影响）**：
   `sudo systemctl disable --now jiangkong-daily-reconciliation.timer`（如需彻底移除：删除 `/etc/systemd/system/jiangkong-daily-reconciliation.{service,timer}` 与 `/usr/local/bin/jiangkong-daily-reconciliation` 并执行 `sudo systemctl daemon-reload`）。
2. **还原 `api.env` 配置**：
   `/etc/jiangkong/api.env.bak-20261211-pre-reconcile`（`0600 root:root`），还原命令：
   `sudo install -m 0600 -o root -g root /etc/jiangkong/api.env.bak-20261211-pre-reconcile /etc/jiangkong/api.env && sudo systemctl restart jiangkong-api`。
3. **本次上线前全库异机备份**：
   `/srv/jiangkong-backups/db/jiangkong-20261211-160214.dump`（`11,897,575` 字节，已核验 `.sha256` 与成都 COS `.offsite.json` 回执）。
4. **本次上线前应用运行目录回滚快照**：
   `/srv/jiangkong/.deploy-evidence.jP3W9vzE/previous-runtime/{api,web-admin}`（上一版 `a81b41d71` 完整运行目录，文件清单比对 `0` 差异）。

## 5. 线上验收结果（`2026-12-11 16:04 CST` 实测）

| 验收项 | 实测结果 |
| --- | --- |
| 发版前并发核验 | 无活动构建/发版进程，`/srv/jiangkong/.deploy.lock` 空闲；发版后锁已释放 |
| 8 项核心服务与定时守护 | `jiangkong-api`、`nginx`、`postgresql`、`jxc-erp`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer` **8/8 全部 `active`** |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 **`runtime health ok`** |
| 外网金丝雀（`https://jgzg.site`） | 首页 `/` `200`（命中 `/assets/index-DDH16gb_.js` `200`）；`/api/health` `200`（`ok`）；`/api/health/readiness` `200`（`ready / database: ok`）；未鉴权 `/api/contracts` `401`；缺失资源 `/assets/nonexistent-check.js` `404` 且无 `Cache-Control: immutable` |
| 巡检权限与回执可读性 | `/var/lib/jiangkong/status` `0755 root:root`、`daily-reconciliation.json` `0644 root:root`、`reconciliation-watchdog` `0700 root:root`；`ubuntu` 读取回执返回 `api-readable-ok` |
| 每日定时触发计划 | `jiangkong-daily-reconciliation.timer` 为 `enabled` / `active (waiting)`，下次触发 `Sat 2026-12-12 07:30:00 CST` |
| 运行资源与告警日志 | 重启后 `jiangkong-api` 警告日志 **0 条**；可用内存 **`2.8Gi`**（总量 `3.6Gi`，已用 `880Mi`）；根分区 `/` 占用 **`38%`**（剩余 `36G`） |
