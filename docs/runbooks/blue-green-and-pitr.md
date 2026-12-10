# 建工智管 · 脱机构建、0ms 蓝绿发版与 5 分钟 RPO 容灾手册

> 对应需求：GitHub Issue `#664`（Wave 3B）
> 适用对象：单一业务所有者（非程序员）+ AI 助手（Antigravity）。
> 安全铁律：**任何对 `jgzg-prod`、生产数据库或腾讯云 COS 私有桶的写入、重启、切流与回滚，必须先向所有者用大白话说明改动范围、风险与回滚点，获明确确认后才执行**；本手册与配套 `deploy/` 模板不含任何明文密钥。

---

## 1. 大白话看懂这次升级解决了什么

在不花钱买新服务器的前提下，把现有 2 核 / 3.6 GiB 单机的发布体验和数据兜底拉到物理极限：

1. **不在生产机上编译代码（脱机构建）**：以前每次发版都在 3.6 GiB 生产机上现跑 `pnpm install`、`nest build`、`vite build`，容易内存抖动且每次残留大量开发文件。现在改由 GitHub Actions 脱机编译、剥离 1,000+ 份无用 `.d.ts` 类型文件、裁剪生产依赖并生成逐文件 `SHA256SUMS` 校验清单，打包成一个 `.tar.gz` 传上服务器直接解压启动。
2. **发版停服从 5～6 秒降到 0 毫秒（蓝绿双槽接力）**：平时仍只跑 **1 个**主进程（守住 3.6 GiB 内存和 60 条数据库连接红线）；发版时只在 20 秒切换窗口临时拉起备用槽，新版本完全健康后再瞬间切流，老版本优雅排空在途请求后退出，做到**用户无感知 0 断连**且**后台定时任务 0 重复派发**。
3. **数据最多丢失上限从 24 小时缩到 5 分钟（PG16 连续 WAL 归档）**：在原有每日 03:00 全量备份之外，把 PostgreSQL 16 的实时事务日志（WAL）每隔不超过 5 分钟自动加密上传到现有成都私有 COS 备份桶（`jiangkong-prod-db-backups-1438687719`，线上已自动走 `169.254.0.47` 内网不花公网流量），极端误操作可按精确分钟做时间点恢复（PITR）。

```mermaid
flowchart LR
    CI["GitHub Actions / 本机脱机构建\npackage-release-bundle.mjs"] -->|"产物 .tar.gz + SHA256SUMS"| REL["/srv/jiangkong/releases/<版本>\n不可变只读目录"]
    REL -->|"阶段1: 备用槽 @3001 预热\nBACKGROUND_WORKERS_ENABLED=false"| B["槽位 3001 校验 /health/readiness=200"]
    B -->|"阶段2: 0ms 原子切流\nNginx upstream + current-web + nginx -t"| N["Nginx (全程保留 /jxc/ -> 18732)"]
    N -->|"阶段3: 优雅停止旧 @3000\n503 draining 排空退出"| OLD["旧槽完全退出 (旧后台归零)"]
    OLD -->|"阶段4: @3000 挂新版本开后台\nBACKGROUND_WORKERS_ENABLED=true"| A["主槽 3000 就绪后 0ms 回切并停 3001"]
    PG["PostgreSQL 16"] -->|"每 <=5 分钟加密上传 (AES256)\n内网 169.254.0.47"| COS["成都私有 COS\nwal/pg16/<host>/<segment>"]
```

---

## 2. 上线前必须守住的 4 条单机红线

| 红线项 | 生产约束 | 配套落盘配置 |
| --- | --- | --- |
| **同机共存 `jxc-erp` 零误伤** | 生产机同时跑着另一套系统 `jxc-erp`（`127.0.0.1:18732`），挂载在 `/jxc/` 与 `/jxc/api/v1/sso/callback` | [jiangkong-site.conf.example](../../deploy/nginx/jiangkong-site.conf.example) 完整保留上述路由；每次切流/回滚脚本均在动 Nginx 前强制校验这三项存在，缺失即中止 |
| **3.6 GiB 内存上限** | 平时严格只常驻 1 个 API 进程；API cgroup 设为 `MemoryHigh=1800M` / `MemoryMax=2200M`（给共享 Chromium 与单并发 `docx4j` JVM 留足空间），`OOMScoreAdjust=200` 保护 PG（`-900`）与 Nginx（`-500`） | [jiangkong-api@.service.example](../../deploy/systemd/jiangkong-api@.service.example) |
| **60 条 PostgreSQL 连接上限** | `max_connections = 60` + API `connection_limit=12`，平时占用 16～22 条，蓝绿切换 20 秒瞬时峰值 32～38 条，不引入 PgBouncer | [99-jiangkong-tuning.conf.example](../../deploy/postgresql/99-jiangkong-tuning.conf.example) |
| **59 GiB 磁盘防爆** | 发版前强制校验可用磁盘 `>= 4 GiB`；限制 `journald` 上限 `250M` 并配 `logrotate` | [journald-jiangkong.conf.example](../../deploy/systemd/journald-jiangkong.conf.example)、[jiangkong.conf.example](../../deploy/logrotate/jiangkong.conf.example) |

---

## 3. 首次启用准备（一次性，须所有者逐项确认后由 AI 执行）

所有配置文件已作为模板纳入仓库 `deploy/`，首次切换至蓝绿 + WAL 体系前，按以下顺序由 AI 汇报风险并获确认后分步落盘：

1. **系统底座模板（零业务停服）**：
   - 内核 BBR 与 `vm.swappiness=10`：部署 [99-jiangkong.conf.example](../../deploy/sysctl/99-jiangkong.conf.example) 至 `/etc/sysctl.d/99-jiangkong.conf`，执行 `sysctl --system`。回滚：删除该文件并 `sysctl --system`。
   - 日志配额：部署 [journald-jiangkong.conf.example](../../deploy/systemd/journald-jiangkong.conf.example) 与 [jiangkong.conf.example](../../deploy/logrotate/jiangkong.conf.example)。
2. **Nginx 蓝绿上游与站点配置（热重载，0 停服）**：
   - 先备份现有 `/etc/nginx/sites-available/jiangkong` 与 `/etc/nginx/conf.d/`。
   - 落盘 [jiangkong-upstream-active.conf.example](../../deploy/nginx/jiangkong-upstream-active.conf.example) 至 `/etc/nginx/conf.d/jiangkong-upstream-active.conf`（初始指向 `127.0.0.1:3000`）。
   - 对照线上现有配置合并 [jiangkong-site.conf.example](../../deploy/nginx/jiangkong-site.conf.example)（重点核对 `jxc-sso-log-format.conf`、`/jxc/`、`127.0.0.1:18732`、`/jxc/api/v1/sso/callback` 与证书路径）。
   - 执行 `sudo nginx -t && sudo systemctl reload nginx`，立刻抽查 `https://jgzg.site/api/health` 与 `https://jgzg.site/jxc/` 均正常。
3. **Systemd 双槽模板（切换约 3～5 秒，仅首次从旧单单元迁到 `@3000` 时发生一次）**：
   - 安装 [jiangkong-api@.service.example](../../deploy/systemd/jiangkong-api@.service.example) 至 `/etc/systemd/system/jiangkong-api@.service` 并 `systemctl daemon-reload`。
   - 写入 `/etc/jiangkong/slot-3000.env`（`PORT=3000` 与 `BACKGROUND_WORKERS_ENABLED=true`，`0640`）与 `/etc/jiangkong/slot-3001.env`（`PORT=3001` 与 `BACKGROUND_WORKERS_ENABLED=false`，`0640`）——因为 systemd 的 `EnvironmentFile=` 优先级高于 `Environment=`，把 `PORT` 放在最后一个 `slot-%i.env` 可确保即使 `/etc/jiangkong/api.env` 写了 `PORT=3000` 也不会把备用槽 `3001` 顶回 `3000` 冲突。
   - 启用 `ProtectHome=true` / `ProtectSystem=strict` 前，先核对线上 `PLAYWRIGHT_BROWSERS_PATH` 与 `CONTRACT_DOCX4J_RUNTIME_MANIFEST` 的 `scratchDirectory` 是否位于 `/home/ubuntu` 或 `/var/lib/jiangkong`（如在 `/home` 下，先迁至 `/opt/ms-playwright` 并确认可写目录已加入 `ReadWritePaths`）。
   - 首次初始化 `/srv/jiangkong/slots/3000` 与 `/srv/jiangkong/current-web` 指向当前活跃版本后，停旧 `jiangkong-api.service` 并启 `jiangkong-api@3000.service`。之后所有发版均走 **0ms 蓝绿切流**。
4. **PG16 连续 WAL 归档（需要一次约 5 秒计划内 PG 重启）**：
   - 安装 [cos-wal-transfer.mjs](../../deploy/postgresql/wal-archive/cos-wal-transfer.mjs) 至 `/usr/local/lib/jiangkong-wal-archive/cos-wal-transfer.mjs`（`0644`）。
   - 安装 [archive-wal-to-cos.sh](../../deploy/postgresql/wal-archive/archive-wal-to-cos.sh) 至 `/usr/local/bin/jiangkong-archive-wal.sh`（`0755`），安装 [restore-wal-from-cos.sh](../../deploy/postgresql/wal-archive/restore-wal-from-cos.sh) 至 `/usr/local/bin/jiangkong-restore-wal.sh`（`0755`）。
   - 创建 `/etc/jiangkong/wal-archive.env`（`postgres:postgres 0600`），填入独立备份 CAM 密钥、桶名 `jiangkong-prod-db-backups-1438687719`、地域 `ap-chengdu`、`WAL_ARCHIVE_PREFIX=wal/pg16`、`WAL_ARCHIVE_HOST_TAG=jgzg-prod`。
   - 落盘 [98-jiangkong-wal-archive.conf.example](../../deploy/postgresql/wal-archive/98-jiangkong-wal-archive.conf.example) 至 `/etc/postgresql/16/main/conf.d/98-jiangkong-wal-archive.conf`，在所有者确认窗口重启 `postgresql`。
   - 执行 `SELECT pg_switch_wal();` 与 `SELECT archived_count, last_archived_wal, failed_count FROM pg_stat_archiver;`，确认 `archived_count >= 1` 且 `failed_count = 0`。

---

## 4. 日常发版流程（脱机构建 + 0ms 蓝绿发版）

### 第一步：脱机构建发布包（不碰生产服务器）
- **推荐方式（GitHub Actions，生产唯一推荐）**：在 GitHub Actions（`ubuntu-latest` / `linux/x64`）手动运行 **`Build Release Bundle`**（`.github/workflows/build-release-bundle.yml`），或打 `v*` 标签自动触发。因 `sharp` 与 Prisma Query Engine 为原生二进制，`jgzg-prod`（`linux/x64`）生产发布包**必须在 Linux x64 环境构建**（不能用 macOS 本机打包直接发生产，`deploy-blue-green.sh` 也会拦截平台不匹配的包）。完成后下载生成的 3 个文件：
  - `jiangkong-release-<releaseId>.tar.gz`
  - `jiangkong-release-<releaseId>.tar.gz.sha256`
  - `jiangkong-release-<releaseId>.manifest.json`
- **本机构建/预演方式（仅限本地验证或在同构 Linux x64 构建机使用）**：在干净的 `main` 目录运行：
  ```bash
  node scripts/release/package-release-bundle.mjs --out-dir dist/release-bundles
  ```

### 第二步：先预演（`--dry-run`），获确认后执行 0ms 蓝绿切流
1. 将 `.tar.gz` 与 `.tar.gz.sha256` 传到服务器暂存目录（如 `/tmp/`），**先只读预演**：
   ```bash
   bash /srv/jiangkong/releases/current/deploy/blue-green/deploy-blue-green.sh \
     --dry-run --bundle /tmp/jiangkong-release-<releaseId>.tar.gz
   ```
   预演会核验：外部 `.sha256`、包内 `SHA256SUMS`、可用磁盘 `>= 4 GiB`、当前活跃槽位、同机 `jxc-erp` 路由是否完好、是否存在待执行数据库迁移。
2. AI 向所有者汇报预演摘要（版本号、是否含迁移、回滚点），获明确确认后去掉 `--dry-run` 执行正式切流：
   ```bash
   bash /srv/jiangkong/releases/current/deploy/blue-green/deploy-blue-green.sh \
     --bundle /tmp/jiangkong-release-<releaseId>.tar.gz
   ```
3. **为何能做到“0ms 断连 + 0ms 重复后台任务 + 稳态单进程”？**
   - 第一步先用 `BACKGROUND_WORKERS_ENABLED=false` 启动备用槽 `3001`，等待 `/health/readiness` 返回 `200 OK`（若超时 45 秒自动中止，线上流量丝毫不受影响）；
   - 第二步原子更新 Nginx 上游指向 `3001` 与 `/srv/jiangkong/current-web` 软链，先跑 `nginx -t`（语法不对自动撤销），通过后 `reload` 完成 **0ms 首次切流**；
   - 第三步优雅停止旧 `3000`（旧进程立刻进入 `#660` `503 draining`，处理完在途请求后退出，旧后台任务彻底归零）；
   - 第四步把 `3000` 指向新版本并以 `BACKGROUND_WORKERS_ENABLED=true` 启动（此时 `3001` 全程承接 100% 线上流量），待 `3000` 就绪后再次 **0ms 原子回切**至 `3000` 并平滑停止 `3001`。
   - 最终结果：全程零 502、零重复短信/队列派发、稳态只常驻 `3000` 单进程！

---

## 5. 一键秒级回滚（`rollback-blue-green.sh`）

1. **先只读预演**：
   ```bash
   bash /srv/jiangkong/releases/current/deploy/blue-green/rollback-blue-green.sh --dry-run
   ```
2. **仅应用层异常（本次发布未含 Prisma 迁移）**：获所有者确认后直接执行：
   ```bash
   bash /srv/jiangkong/releases/current/deploy/blue-green/rollback-blue-green.sh
   ```
   脚本会按同样的 0ms 蓝绿接力切回上一只读不可变版本，并全程保护 `jxc-erp`。
3. **本次发布包含 Prisma 数据库迁移时**：
   - 脚本会自动检测 `migrationsApplied=true` 并**拒绝盲目回滚**；
   - **严禁手工删除或篡改 `_prisma_migrations` 表**！
   - 若已确认新旧代码与当前表结构向后兼容（例如仅新增可空列/索引），可显式追加 `--allow-post-migration-rollback` 仅回滚应用代码；
   - 若发生破坏性数据异常，应立即停止写入口，使用部署前 `pg_dump` 安全快照（`/srv/jiangkong-backups/pre-deploy/`）或下节 PITR 按时间点整库恢复。

---

## 6. 5 分钟 RPO WAL 归档、COS 保留策略与 PITR 演练

### 6.1 COS 生命周期保留策略（重要，防 WAL 堆积）
在腾讯云 COS 控制台进入备份桶 `jiangkong-prod-db-backups-1438687719` → **基础配置 → 生命周期**，为 WAL 前缀添加自动清理规则：
- 前缀：`wal/pg16/` → **14 天后自动删除**（足以覆盖近两周任意分钟点恢复，同时把 WAL 占用严控在几百 MB 以内）；
- 前缀：`database-backups/` → 保留现有每日 30 天 / 月备长期策略不变。

### 6.2 连续 WAL 归档故障应急止损（绝不影响每日 03:00 全备）
WAL 归档脚本遵循**失败即返回非零**原则（宁可让 PG16 暂存在本地重试，也绝不悄悄丢段）。若极端情况下 COS 故障导致 `pg_wal/` 磁盘告警：
- **不停库秒级止损**：`sudo -u postgres psql -c "ALTER SYSTEM SET archive_command = '/bin/true'; SELECT pg_reload_conf();"`（先放行 WAL 回收保住主库磁盘，待 COS 恢复后立刻 `ALTER SYSTEM RESET archive_command; SELECT pg_reload_conf();`）。
- **彻底关闭回退**：删除 `/etc/postgresql/16/main/conf.d/98-jiangkong-wal-archive.conf` 并按确认窗口重启 `postgresql`，系统自动退回原有每日 03:00 异机全备模式。

### 6.3 隔离 PITR 恢复演练（零生产触碰、零本地残留）
- 只读检查脚本与演练计划：
  ```bash
  bash deploy/postgresql/wal-archive/pitr-restore-drill.sh --dry-run
  ```
- 本机 Docker 完整隔离演练（拉起一次性 `postgres:16` 容器验证“恢复点前数据存在、恢复点后误操作数据消失”，结束自动销毁容器与临时目录）：
  ```bash
  bash deploy/postgresql/wal-archive/pitr-restore-drill.sh --local-docker
  ```

---

## 7. 腾讯云控制台两项可选低成本加固（需所有者手工确认操作）

1. **轻量服务器免费定期磁盘快照（整机 RTO 压至 ~20 分钟）**：
   - 在腾讯云轻量应用服务器控制台为 `jgzg-prod` 开启免费定期自动快照策略（建议每日凌晨 04:00 执行，避开 02:30/03:00 备份窗口，滚动保留 2～3 份）；结合仓库 `deploy/` IaC 配置，即使整机硬件损坏也能在约 20 分钟内用新机重建。
2. **腾讯云 EdgeOne 静态资源加速（仅卸载 `/assets/*`，严守安全红线）**：
   - 仅缓存 `/assets/*` 路径下的带哈希静态 JS/CSS/字体（配合 Nginx `Cache-Control: public, max-age=31536000, immutable`）；
   - **必须显式配置跳过缓存规则（Bypass Cache）**：`/api/*`、`/jxc/*`、`/jxc/api/*`、`/index.html` 与所有私有文件下载/预览接口**一律不缓存、直连源站**，严禁泄露私有业务数据。
