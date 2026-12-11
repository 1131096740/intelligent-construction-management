# 建工智管 · 单人极简安全运维手册

> 适用对象：单一业务所有者（非程序员）+ AI 助手（Antigravity）。
> 原则：**日常维护做减法，资金/数据/生产安全守底线**。本手册不存放任何密钥、密码或私钥。

## 1. 生产资产总览（腾讯云）

| 资产 | 标识 / 位置 | 说明 |
| --- | --- | --- |
| 生产服务器 | SSH 别名 `jgzg-prod`（腾讯云轻量应用服务器） | Ubuntu + PostgreSQL 16 + NestJS API + Nginx |
| 域名与证书 | `jgzg.site` / `www.jgzg.site` | Let's Encrypt 证书，由 `certbot.timer` 自动续期 |
| 核心服务 | `jiangkong-api`、`nginx`、`postgresql` | 均为 systemd 托管服务 |
| 应用运行目录 | `/srv/jiangkong/apps/api`、`/srv/jiangkong/apps/web-admin/dist` | 每次上线前保留 `.rollback-<日期>-pre-<sha>/` 回滚快照 |
| 业务附件 COS 桶 | `jiangkong-prod-files-1438687719`（`ap-chengdu`） | 私有桶，凭据位于服务器 `/etc/jiangkong/api.env` |
| 异机备份 COS 桶 | `jiangkong-prod-db-backups-1438687719`（`ap-chengdu`） | 私有桶，凭据位于服务器 `/etc/jiangkong/db-backup*.env` |

所有者平时在腾讯云控制台只需关注 3 个账单/续费项：**轻量服务器续费、域名续费、COS 桶账单**；证书续期、每日备份与异机上传均自动执行。

## 2. 自动守护与备份机制

- **02:30 每日全量本机快照**：生成于 `/srv/backups/jiangkong/`（`db-*.sql.gz` + `files-*.tar.gz`）。
- **03:00 每日数据库异机备份 + 每月 1 日 03:30 月备**：由 `/etc/cron.d/jiangkong-offsite-db-backup` 执行，导出全库并上传至成都 COS 备份桶。
- **每 15 分钟备份核验**：`jiangkong-db-backup-monitor.timer` 自动核验当日异机备份有效。
- **每 5 分钟健康检查**：`jiangkong-healthcheck.timer` 调用 `/usr/local/bin/jiangkong-healthcheck`（对应仓库 `scripts/ops/check-runtime-health.sh`），核验 API 健康接口、systemd 状态、磁盘占用（< 85%）与近 15 分钟告警日志；支持**故障指纹冷却去重（默认 1 小时防邮件轰炸）**、**故障消除自动发恢复通知**，且 SMTP 口令通过临时 `0600` `--config` 传入不落进程命令行。
- **每日 07:30 只读对账与运行健康主动巡检（Layer 5 运行时护栏）**：`jiangkong-daily-reconciliation.timer` 调用 `/usr/local/bin/jiangkong-daily-reconciliation --execute`（对应仓库 `scripts/ops/daily-reconciliation-watchdog.sh` 与后端 `services/api/src/scripts/daily-operating-reconciliation.ts`）。全程在 PostgreSQL `SET TRANSACTION READ ONLY` 下对所有已启用经营账的活跃项目逐一执行 `OperatingSourceReplayService.compareProject` 与 5 项全局资金红线检查，同时联动检查 `/health`、`/health/readiness`、服务状态与磁盘容量：
  - **运行身份与权限约定**：与 `jiangkong-db-backup-monitor.service` 保持一致，服务以 `User=root` / `Group=root` + `UMask=0077` 运行，只读加载 `0600 root:root` 的 `/etc/jiangkong/api.env` 与 `/etc/jiangkong/healthcheck.env`（复用现有 SMTP 告警配置，无需改动密码）；状态目录 `/var/lib/jiangkong/reconciliation-watchdog` 与敏感临时文件严格保持 `0700` / `0600`。
  - **回执可读性保障**：汇总回执先写入临时文件、显式 `chmod 0644` 再原子替换至 `/var/lib/jiangkong/status/daily-reconciliation.json`（状态目录 `/var/lib/jiangkong/status` 为 `0755 root:root`），确保以 `ubuntu` 用户运行的 `jiangkong-api` 稳定读取；在 `/etc/jiangkong/api.env` 配置 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE` 后，老板可在 `/系统配置 → 系统健康` 页面直接看到每日对账绿灯/红灯卡片（超 36 小时未更新自动黄灯提示）。
  - 默认**静默平安、异常必报**：任一项目出现对账差异、红线异常或健康探针失败即通过 Webhook / SMTP 邮件主动发送通俗中文告警（含项目编号、差异数与明细摘要，支持 12 小时同指纹去重冷却，新差异立即穿透告警，清零恢复后自动发恢复通知）；直接手工运行默认 `--dry-run`（绝不误发通知）。
  - 模板位于 `scripts/ops/systemd/jiangkong-daily-reconciliation.{service,timer}`（需经所有者确认后部署至 `jgzg-prod`，安装、干跑验收与排障步骤见下方「场景 D」；停用仅需 `sudo systemctl disable --now jiangkong-daily-reconciliation.timer`，零业务影响）。
- **站外免费合成拨测**：按 [站外免费合成拨测接入手册](./external-uptime-probe.md) 配置腾讯云免费云拨测或 UptimeRobot，每 5 分钟从站外探测 `https://jgzg.site/api/health/readiness` 与 HTTPS 证书到期（提前 14 天），补齐整机宕机盲区。
- **COS 防公开与防勒索 WORM**：应用上传默认开启 `AES256` 加密与 `Content-MD5` 校验；腾讯云控制台 Bucket Policy 与备份桶 WORM 不可变锁按 [COS 防公开与 WORM 操作手册](./cos-worm-and-bucket-policy.md) 经所有者确认后配置。
- **发布快照自动留存清理与外网金丝雀**：`scripts/ops/deploy-production-server.sh` 在切流后自动验收外网首页入口脚本 `200`、`/api/health/readiness` 就绪以及受保护接口未鉴权 `401`（任一失败自动秒级回滚），发布成功后自动调用 `deploy/ops/prune-old-releases.sh` 仅保留最近 3 份历史快照（手工排查可先运行 `bash deploy/ops/prune-old-releases.sh --dry-run` 只读预览）。
- **5 分钟 RPO 连续 WAL 归档与 0ms 蓝绿发版（Wave 3B / `#664`）**：脱机构建发布包、蓝绿双槽零停服切流/回滚与 PG16 连续 WAL 归档（复用成都私有 COS 备份桶）及隔离 PITR 恢复演练，详见 [蓝绿零停服发版与 5 分钟 RPO 容灾手册](blue-green-and-pitr.md)。

## 3. 常见场景与安全边界

### 场景 A：日常只读体检（零风险）
获用户授权后，AI 通过 `ssh jgzg-prod` 只读检查以下 5 项并汇总成通俗结论：
1. `uptime`、`free -h`、`df -h`（负载、内存、磁盘，重点看磁盘是否超过 70%）；
2. `systemctl is-active jiangkong-api nginx postgresql` 与 `/usr/local/bin/jiangkong-healthcheck`；
3. `journalctl -u jiangkong-db-backup-monitor.service -n 5 --no-pager`（确认当日 03:00 异机备份有效）；
4. `systemctl is-active jiangkong-healthcheck.timer jiangkong-db-backup-monitor.timer certbot.timer`（如已启用每日对账巡检，一并核对 `jiangkong-daily-reconciliation.timer` 与 `/var/lib/jiangkong/status/daily-reconciliation.json`）；
5. 核对证书到期日与最近报错日志（`journalctl -u jiangkong-api -p warning -n 20`）。

### 场景 B：按风险分档开发（告别一刀切）
开发前运行 `pnpm verify:verification-tier:local`，按自动计算的档位执行检查，PR 正文必须写明 `验证分档: T1|T2|T3`：
- **T3（纯文档 / 样式 / 静态资源）**：引用与清单检查 +（Web 可见改动加 `check:ui`），直接走 GitHub 极速 CI。
- **T2（普通前端页面 / 一般业务交互，不碰钱与数据库表结构）**：定向单测 + 受影响包 `typecheck` / `lint` / `check:ui` + GitHub CI 全绿。
- **T1（资金 / 结算 / 合同 / 审批 / 权限 / 审计 / 归档 / Prisma 迁移与 SQL）**：完整后端回归 + 隔离 PostgreSQL 16 验证 + 上线前备份与回滚预案，不可降档。

### 场景 C：正式发布与应急回滚（必须先获所有者确认）
- **发布前**：确认候选已合并 `main` 且 GitHub CI 全绿；若含数据库迁移，先在隔离副本演练升级并确认运行角色权限；上线前务必先执行备份并保存 `.rollback-<日期>-pre-<sha>/` 旧运行目录。
- **PDF 系统字体基线（一次性初始化）**：共享 Chromium PDF 渲染默认使用系统本机字体（不再每次向 HTML 注入 10.6 MB Base64 字体）。Linux 服务器虽已由 API 自动挂载 `FONTCONFIG_FILE` 兜底，但正式生效前仍建议安装系统字体到 fontconfig 标准目录：
  ```bash
  sudo install -d -m 755 /usr/local/share/fonts/jiangkong
  sudo install -m 644 /srv/jiangkong/apps/api/assets/fonts/NotoSansSC-Regular.otf /usr/local/share/fonts/jiangkong/
  sudo fc-cache -fv && fc-match "Noto Sans SC"
  ```
- **发布后**：立即核验三大服务 `active`、`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`、`GET /health` 正常、关键未鉴权路由返回 `401`，随后更新 `PROGRESS.md`。
- **应急回滚**：
  - 仅应用层故障且无不可逆新表写入：经所有者确认后，蓝绿模式下直接执行 `deploy/blue-green/rollback-blue-green.sh` 实现 0ms 回滚（传统单槽模式则停止 `jiangkong-api`，切回最近的 `.rollback-*` 旧运行目录并重启服务）。
  - 涉及数据异常或破坏性写入：立即停止写入口，使用部署前快照整库恢复或按 [蓝绿零停服发版与 5 分钟 RPO 容灾手册](blue-green-and-pitr.md) 执行 PITR 按时间点恢复，严禁手工篡改 `_prisma_migrations`。

### 场景 D：每日 07:30 只读对账巡检部署、干跑验收与排障（写入前须获所有者确认）
- **部署与权限约定**（在 `jgzg-prod` 仓库目录执行，先确认无并发发版）：
  ```bash
  sudo install -d -m 755 /var/lib/jiangkong/status
  sudo install -m 755 scripts/ops/daily-reconciliation-watchdog.sh /usr/local/bin/jiangkong-daily-reconciliation
  sudo install -m 644 scripts/ops/systemd/jiangkong-daily-reconciliation.service /etc/systemd/system/
  sudo install -m 644 scripts/ops/systemd/jiangkong-daily-reconciliation.timer /etc/systemd/system/
  sudo systemctl daemon-reload
  ```
  - 接入 `/系统配置 → 系统健康` 对账卡片：先备份 `/etc/jiangkong/api.env`（保持 `0600 root:root`），再追加 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE=/var/lib/jiangkong/status/daily-reconciliation.json` 并重启 `jiangkong-api`。
- **先干跑验收，再开启定时任务**（`--dry-run` 绝不外发告警邮件；用 `systemd-run` 复刻正式 `EnvironmentFile` 与 `UMask=0077` 环境）：
  ```bash
  sudo systemd-run --wait --pipe --collect \
    -p WorkingDirectory=/srv/jiangkong/apps/api \
    -p Environment=NODE_ENV=production \
    -p Environment=API_DIST_DIR=/srv/jiangkong/apps/api \
    -p Environment=RECONCILIATION_RECEIPT_FILE=/var/lib/jiangkong/status/daily-reconciliation.json \
    -p Environment=RECONCILIATION_STATE_DIR=/var/lib/jiangkong/reconciliation-watchdog \
    -p EnvironmentFile=/etc/jiangkong/api.env \
    -p UMask=0077 \
    /usr/bin/bash /usr/local/bin/jiangkong-daily-reconciliation --dry-run
  ls -ld /var/lib/jiangkong/status /var/lib/jiangkong/status/daily-reconciliation.json
  sudo -u ubuntu test -r /var/lib/jiangkong/status/daily-reconciliation.json && echo "api-readable-ok"
  sudo systemctl enable --now jiangkong-daily-reconciliation.timer
  ```
  - 验收标准：`/var/lib/jiangkong/status` 为 `0755 root:root`，回执文件为 `0644 root:root`，`ubuntu` 用户（`jiangkong-api` 运行身份）可读回执，且 `systemctl list-timers jiangkong-daily-reconciliation.timer` 显示次日 `07:30`。
- **日常排查与一键停用**：
  - 看最近运行记录：`journalctl -u jiangkong-daily-reconciliation.service -n 30 --no-pager`。
  - 系统健康页未展示对账卡片时，按顺序核查：① `/etc/jiangkong/api.env` 已配置 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE` 且已重启 `jiangkong-api`；② 状态目录为 `0755` 且回执文件为 `0644`（若此前旧版本在严格 `umask` 下写成了 `0600`/`0640`，重跑一次新脚本即可原子恢复为 `0644`）；③ 回执里的 `executedAt` 未超过 36 小时。
  - 临时停用：`sudo systemctl disable --now jiangkong-daily-reconciliation.timer`（零业务影响；如需同时移除卡片，还原 `api.env` 备份并重启 `jiangkong-api`）。

## 4. 本地仓库卫生规范

- 默认只在 `/Users/leoyang/Projects/建工智管` 单目录开发；PR 合并回 `main` 后，及时 `git checkout main && git pull` 并删除已合并本地分支。
- 如确需并行任务而建临时 worktree，合并后第一时间 `git worktree remove` 并 `git worktree prune`，避免再次积累大量冗余目录与分支。
