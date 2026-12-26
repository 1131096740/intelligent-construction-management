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
  - **运行身份与权限隔离**：服务以专用无特权系统用户 `User=jiangkong-reconcile` / `Group=jiangkong-reconcile` + `UMask=0077` 运行（与 `root`、`ubuntu` API 进程完全隔离），仅加载专用只读环境文件 `/etc/jiangkong/reconciliation.env`（`0600 root:root` 或 `0640 root:jiangkong-reconcile`，仅含只读 PostgreSQL `DATABASE_URL`，模板见 `deploy/systemd/reconciliation.env.example`）及可选告警配置 `-/etc/jiangkong/reconciliation-alert.env`（仅放 `https://` Webhook 或 SMTP 告警凭据）；**绝不加载 `/etc/jiangkong/api.env` 或 `/etc/jiangkong/healthcheck.env`**，从根源避免向对账任务暴露 JWT 签名密钥、COS 秘钥或写库密钥。后端脚本 `DailyOperatingReconciliationModule` 仅注入 `DatabaseModule` 与只读核账服务，不启动业务模块或后台轮询。
  - **状态目录与回执可读性保障**：服务仅对 `ReadWritePaths=/var/lib/jiangkong/status /var/lib/jiangkong/reconciliation-watchdog` 具备写权限；`/var/lib/jiangkong/status` 为 `0755 jiangkong-reconcile:jiangkong-reconcile`，`/var/lib/jiangkong/reconciliation-watchdog` 为 `0700 jiangkong-reconcile:jiangkong-reconcile`。汇总回执先写入临时文件、显式 `chmod 0644` 再原子替换至 `/var/lib/jiangkong/status/daily-reconciliation.json`，确保以 `ubuntu` 用户运行的 `jiangkong-api` 只读读取（在 `/etc/jiangkong/api.env` 配置 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE` 后，老板可在 `/系统配置 → 系统健康` 页面直接看到每日对账绿灯/红灯卡片，超 36 小时未更新自动黄灯提示）。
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
- **PDF 系统字体基线（一次性初始化）**：共享 Chromium PDF 渲染默认使用系统本机字体（不再每次向 HTML 注入 10.6 MB Base64 字体）。Linux 服务器虽已由 API 自动挂载 `FONTCONFIG_FILE` 兜底，但正式生效前仍建议安装系统字体到 fontconfig 标准目录（Wave 4B 离线补装开源真粗体与宋体详见下方「场景 E」）：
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
- **专用系统用户、只读环境文件与目录部署**（在 `jgzg-prod` 仓库目录执行，先确认无并发发版）：
  ```bash
  # 1) 创建专用无特权系统用户（无登录 shell，隔离 root 与 ubuntu）
  sudo getent group jiangkong-reconcile >/dev/null || sudo groupadd --system jiangkong-reconcile
  sudo id -u jiangkong-reconcile >/dev/null 2>&1 || sudo useradd --system --gid jiangkong-reconcile \
    --home-dir /nonexistent --shell /usr/sbin/nologin --comment "JiangKong daily read-only reconciliation" jiangkong-reconcile

  # 2) 创建状态与回执目录（仅允许 jiangkong-reconcile 写入；回执目录 0755 供 ubuntu 只读读取）
  sudo install -d -m 0755 -o jiangkong-reconcile -g jiangkong-reconcile /var/lib/jiangkong/status
  sudo install -d -m 0700 -o jiangkong-reconcile -g jiangkong-reconcile /var/lib/jiangkong/reconciliation-watchdog

  # 3) 生成专用只读环境文件（从 deploy/systemd/reconciliation.env.example 复制并填入只读 PG 账号密码；严禁复用 api.env）
  sudo install -m 0600 -o root -g root deploy/systemd/reconciliation.env.example /etc/jiangkong/reconciliation.env
  # 如需启用 Webhook(https://)/SMTP 告警，另建 /etc/jiangkong/reconciliation-alert.env（同样 0600 root:root 或 0640 root:jiangkong-reconcile）

  # 4) 安装巡检脚本与 systemd 单元
  sudo install -m 755 scripts/ops/daily-reconciliation-watchdog.sh /usr/local/bin/jiangkong-daily-reconciliation
  sudo install -m 644 scripts/ops/systemd/jiangkong-daily-reconciliation.service /etc/systemd/system/
  sudo install -m 644 scripts/ops/systemd/jiangkong-daily-reconciliation.timer /etc/systemd/system/
  sudo systemctl daemon-reload
  ```
  - 权限说明：`/etc/jiangkong/reconciliation.env` 推荐 `0600 root:root`（systemd PID 1 在降权为 `jiangkong-reconcile` 前读取，连对账进程自身也无法从磁盘读该文件）；若需人工以 `jiangkong-reconcile` 身份排障，也可设 `0640 root:jiangkong-reconcile`，**严禁赋予 `ubuntu` 或其他用户读权限**。
  - 接入 `/系统配置 → 系统健康` 对账卡片：先备份 `/etc/jiangkong/api.env`（保持 `0600 root:root`），再追加 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE=/var/lib/jiangkong/status/daily-reconciliation.json` 并重启 `jiangkong-api`。
- **先干跑验收，再开启定时任务**（`--dry-run` 绝不外发告警邮件；用 `systemd-run` 复刻正式 `jiangkong-reconcile` 身份、专用 `EnvironmentFile` 与 `UMask=0077`）：
  ```bash
  sudo systemd-run --wait --pipe --collect \
    -p User=jiangkong-reconcile \
    -p Group=jiangkong-reconcile \
    -p WorkingDirectory=/srv/jiangkong/apps/api \
    -p Environment=NODE_ENV=production \
    -p Environment=API_DIST_DIR=/srv/jiangkong/apps/api \
    -p Environment=RECONCILIATION_RECEIPT_FILE=/var/lib/jiangkong/status/daily-reconciliation.json \
    -p Environment=RECONCILIATION_STATE_DIR=/var/lib/jiangkong/reconciliation-watchdog \
    -p EnvironmentFile=/etc/jiangkong/reconciliation.env \
    -p ProtectSystem=strict \
    -p ReadOnlyPaths=/srv/jiangkong \
    -p ReadWritePaths="/var/lib/jiangkong/status /var/lib/jiangkong/reconciliation-watchdog" \
    -p UMask=0077 \
    /usr/bin/bash /usr/local/bin/jiangkong-daily-reconciliation --dry-run
  ls -ld /var/lib/jiangkong/status /var/lib/jiangkong/status/daily-reconciliation.json
  sudo -u ubuntu test -r /var/lib/jiangkong/status/daily-reconciliation.json && echo "api-readable-ok"
  sudo -u jiangkong-reconcile test ! -r /etc/jiangkong/api.env && echo "api-env-isolated-ok"
  sudo systemctl enable --now jiangkong-daily-reconciliation.timer
  ```
  - 验收标准：`/var/lib/jiangkong/status` 为 `0755 jiangkong-reconcile:jiangkong-reconcile`，回执文件为 `0644 jiangkong-reconcile:jiangkong-reconcile`，`ubuntu` 用户可读回执，`jiangkong-reconcile` 不可读 `/etc/jiangkong/api.env`，且 `systemctl list-timers jiangkong-daily-reconciliation.timer` 显示次日 `07:30`。
- **日常排查与回滚停用**：
  - 看最近运行记录：`journalctl -u jiangkong-daily-reconciliation.service -n 30 --no-pager`。
  - 系统健康页未展示对账卡片时，按顺序核查：① `/etc/jiangkong/api.env` 已配置 `SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE` 且已重启 `jiangkong-api`；② 状态目录为 `0755 jiangkong-reconcile:jiangkong-reconcile` 且回执文件为 `0644`（若此前旧版本在 `root` 下创建过目录或写成了 `0600`/`0640`，需修正目录属主并重跑一次脚本原子恢复 `0644`）；③ 回执里的 `executedAt` 未超过 36 小时。
  - 安全停用/回滚：`sudo systemctl disable --now jiangkong-daily-reconciliation.timer`（零业务影响，不影响在线 API 与数据库；如需回滚单元/环境文件，还原旧单元后 `sudo systemctl daemon-reload`，若需移除卡片则还原 `api.env` 备份并重启 `jiangkong-api`）。

### 场景 E：Wave 4B 生产宿主机开源中文字体激活与裸机兜底（写入前须获所有者确认）
- **现网基线（零宿主机拷字即生效）**：2026-12-26 生产只读体检确认，`jgzg-prod` 系统已自带 Ubuntu 开源字体包 `fonts-noto-cjk` 与 `fonts-noto-cjk-extra`（包含 `NotoSansCJK-Bold.ttc` 真粗体与 `NotoSerifCJK-{Regular,Bold}.ttc` 真宋体）。后端 PDF 无衬线字体栈已将 `"Noto Sans CJK SC", "Source Han Sans SC"` 排在 `"Noto Sans SC"` 之前（宋体标题栈保持 `"Noto Serif CJK SC", "Source Han Serif SC"` 严格优先于无衬线黑体），无需往 `jgzg-prod` 额外拷贝字库即可直接消除假粗体（faux bold）并激活真宋体与真粗体层级，且发布包体积 `0 MB` 增重。**严禁删除或替换应用自带的 `/srv/jiangkong/apps/api/assets/fonts/NotoSansSC-Regular.otf`**（PDF 矢量水印与页码硬依赖该 CFF 字体），亦不触碰已冻结的正式合同 Word 母版 1.0。
- **日常只读验收**（在 `jgzg-prod` 直接执行，确认命中系统 `fonts-noto-cjk` 真粗体与真宋体）：
  ```bash
  fc-match "Noto Sans CJK SC:weight=bold"
  fc-match "Noto Serif CJK SC"
  fc-match "Noto Serif CJK SC:weight=bold"
  ```
  预期分别命中 `/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc`、`NotoSerifCJK-Regular.ttc` 与 `NotoSerifCJK-Bold.ttc`（若在极简裸机启用下方独立目录兜底，则命中 `/usr/local/share/fonts/jiangkong/` 下对应 `.otf`），随后抽检审批单/对账单/凭证单/合同正文 PDF 导出正常。
- **极简未装 `fonts-noto-cjk` 裸机兜底（仅当上述 `fc-match` 未命中任何思源/Noto CJK 粗体与宋体时启用，获所有者确认后执行）**：
  先将核验无误的开源（OFL 1.1）字体文件传至临时目录如 `/tmp/wave4b-fonts/`，再放入独立目录并刷新缓存：
  ```bash
  sudo install -d -m 755 /usr/local/share/fonts/jiangkong
  sudo install -m 644 \
    /tmp/wave4b-fonts/NotoSansCJKsc-Bold.otf \
    /tmp/wave4b-fonts/NotoSerifCJKsc-Regular.otf \
    /tmp/wave4b-fonts/NotoSerifCJKsc-Bold.otf \
    /usr/local/share/fonts/jiangkong/
  sudo fc-cache -fv
  ```
- **裸机兜底秒级回滚**（移除独立宿主机字体目录并刷新缓存，API 自动回退至系统 `fonts-noto-cjk` 或随包自带的 `NotoSansSC-Regular.otf`，无需重启数据库或回滚代码）：
  ```bash
  sudo rm -rf /usr/local/share/fonts/jiangkong
  sudo fc-cache -fv
  ```

## 4. 本地仓库卫生规范

- 默认只在 `/Users/leoyang/Projects/建工智管` 单目录开发；PR 合并回 `main` 后，及时 `git checkout main && git pull` 并删除已合并本地分支。
- 如确需并行任务而建临时 worktree，合并后第一时间 `git worktree remove` 并 `git worktree prune`，避免再次积累大量冗余目录与分支。
