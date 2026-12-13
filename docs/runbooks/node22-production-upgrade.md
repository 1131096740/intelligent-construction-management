# 建工智管 · `jgzg-prod` 生产机 Node.js 22 LTS 维护窗升级与回滚操作单

> 对应需求：GitHub Issue `#762`（S1-5：Node.js 20 EOL -> Node.js 22 LTS 升级）
> 适用主机：腾讯云轻量应用服务器 `jgzg-prod`（Ubuntu 24.04 x86_64，2 vCPU / 3.6 GiB RAM）
> 安全铁律：**任何对 `jgzg-prod` 的写入、apt 升级/降级、服务重启、蓝绿切流与回滚操作，必须先向业务所有者用大白话说明改动范围、风险与回滚点，获明确确认后才执行**；本操作单不含任何真实密钥、口令或内网敏感地址。

---

## 1. 维护窗原则与升级架构说明

1. **维护窗时机**：建议在夜间或非业务高峰执行，避开以下既有定时任务窗口（均以主机时区 `Asia/Shanghai` 为准）：
   - `02:30` 本机全量快照；
   - `03:00`（及每月 1 日 `03:30`）`/etc/cron.d/jiangkong-offsite-db-backup` 异机备份与 COS 上传；
   - `04:30` 合同草稿临时保留清理（`jiangkong-draft-retention.timer`）；
   - `05:00` 空白草稿删除回执清理（`jiangkong-pristine-draft-deletion-receipt-purge.timer`）；
   - `07:30` 每日只读对账与健康巡检（`jiangkong-daily-reconciliation.timer`）；
   - 每 15 分钟整刻附近（`jiangkong-db-backup-monitor.timer`）。
2. **禁止在 systemd 服务中使用 `nvm`**：
   - 生产 systemd 单元均启用了 `ProtectSystem=strict`、`ProtectHome=true`、`NoNewPrivileges=true`，且多处硬编码 `ExecStart=/usr/bin/node`。
   - **严禁**将 `/root/.nvm` 或 `/home/ubuntu/.nvm` 下的 Node 22 用于生产服务，必须通过系统包管理器（NodeSource `apt`）将 `/usr/bin/node` 原地升级至 Node 22 LTS（`0755 root:root`，保证 `ubuntu`、`jiangkong-reconcile`、`postgres`、`root` 均可执行）。
3. **原生依赖与 ABI 说明**：
   - 经对脱机裁剪生产依赖实测，后端生产环境仅含两类原生模块：`sharp@0.35.5`（`@img/sharp-linux-x64` / `@img/sharp-libvips-linux-x64`）与 `@prisma/client` / `@prisma/engines`（`libquery_engine-debian-openssl-3.0.x.so.node`）。两者均使用 **N-API（Node-API）** 预编译二进制，跨 Node 20 -> Node 22 ABI 稳定，无需在 3.6 GiB 生产机现场编译 `node-gyp` 或运行 `pnpm install`。
4. **同机共存红线（`jxc-erp`）**：
   - `jgzg-prod` 同机运行 `jxc-erp`（`127.0.0.1:18732`，Nginx 挂载 `/jxc/` 与 `/jxc/api/v1/sso/callback`）。升级系统 `/usr/bin/node` 前必须先核查 `jxc-erp` 进程是否复用 `/usr/bin/node`。

---

## 2. 全量 Node 运行时依赖清单（systemd 单元 / 定时任务 / 脚本）

升级 `/usr/bin/node` 前后，需对照核验以下全部依赖 Node 的组件（仓库真实单元模板位于 [deploy/](../../deploy/) 与 [scripts/ops/systemd/](../../scripts/ops/systemd/)）：

| 组件 / 单元 | 真实路径 / 模板来源 | Node 调用方式 | 运行身份与沙箱约束 | 说明 |
| --- | --- | --- | --- | --- |
| **API 蓝绿双槽单元（若已启用）** | `/etc/systemd/system/jiangkong-api@.service`（[jiangkong-api@.service.example](../../deploy/systemd/jiangkong-api@.service.example)） | `ExecStart=/usr/bin/node /srv/jiangkong/slots/%i/api/dist/main.js` | `User=ubuntu`，`ProtectSystem=strict`，`ProtectHome=true` | 稳态仅 `@3000` 运行（`BACKGROUND_WORKERS_ENABLED=true`）；`@3001` 仅切换窗口启动（`BACKGROUND_WORKERS_ENABLED=false`） |
| **API 传统单槽单元（未切蓝绿时）** | `/etc/systemd/system/jiangkong-api.service` | `ExecStart=/usr/bin/node /srv/jiangkong/apps/api/dist/main.js` | `User=ubuntu` | 现网若仍为单槽形态，见 [solo-maintenance.md](./solo-maintenance.md) |
| **合同草稿临时保留清理** | `/etc/systemd/system/jiangkong-draft-retention.service` + `.timer`（[jiangkong-draft-retention.service](../../scripts/ops/systemd/jiangkong-draft-retention.service)） | `ExecStart=/usr/bin/node /opt/jiangkong/services/api/scripts/execute-contract-draft-retention.cjs --timer-approved-temporary` | `User=ubuntu`，`ProtectSystem=strict`，`ProtectHome=true` | 每日 `04:30` 触发 |
| **空白草稿删除回执清理** | `/etc/systemd/system/jiangkong-pristine-draft-deletion-receipt-purge.service` + `.timer`（[jiangkong-pristine-draft-deletion-receipt-purge.service](../../scripts/ops/systemd/jiangkong-pristine-draft-deletion-receipt-purge.service)） | `ExecStart=/usr/bin/node /opt/jiangkong/services/api/scripts/purge-pristine-draft-deletion-receipts.cjs --timer-approved-receipt-purge` | `User=ubuntu`，`ProtectSystem=strict`，`ProtectHome=true` | 每日 `05:00` 触发 |
| **每日只读对账与巡检** | `/etc/systemd/system/jiangkong-daily-reconciliation.service` + `.timer`（[jiangkong-daily-reconciliation.service](../../scripts/ops/systemd/jiangkong-daily-reconciliation.service)） | `/usr/local/bin/jiangkong-daily-reconciliation --execute`（内部 `NODE_BIN="${NODE_BIN:-node}"` 执行 `daily-operating-reconciliation.js`） | `User=jiangkong-reconcile`，`ProtectSystem=strict`，`ProtectHome=true` | 每日 `07:30` 触发；依赖标准 `PATH` 中的 `node`（`/usr/bin/node`） |
| **5 分钟运行时健康探针** | `jiangkong-healthcheck.service` + `.timer`（[check-runtime-health.sh](../../scripts/ops/check-runtime-health.sh)） | `/usr/local/bin/jiangkong-healthcheck`（内部调用 `node` 组装告警 JSON 与哈希回退） | 默认检查 `SERVICE_NAME`（单槽为 `jiangkong-api`，蓝绿应在 `/etc/jiangkong/healthcheck.env` 设为 `jiangkong-api@3000`） | 蓝绿/单槽服务名须与实态一致 |
| **数据库备份与监控** | `/etc/cron.d/jiangkong-offsite-db-backup` + [run-production-db-backup.sh](../../scripts/ops/run-production-db-backup.sh) + [jiangkong-db-backup-monitor.service](../../scripts/ops/systemd/jiangkong-db-backup-monitor.service) | `db-backup.sh` 调用 `node` 执行 `private-libpq-service.mjs` 与 `cos-backup-transfer.mjs` | `User=root` | 每日 `03:00` 备份、每 15 分钟校验 |
| **PG16 连续 WAL 归档（若已启用）** | `archive_command = '/usr/local/bin/jiangkong-archive-wal.sh "%p" "%f"'`（[archive-wal-to-cos.sh](../../deploy/postgresql/wal-archive/archive-wal-to-cos.sh)） | 内部调用 `node` 运行 [cos-wal-transfer.mjs](../../deploy/postgresql/wal-archive/cos-wal-transfer.mjs) | `User=postgres`（由 PG `archiver` 子进程调用） | 升级时不能破坏 `postgres` 用户对 `/usr/bin/node` 的可执行权限 |
| **可选 M4 定期巡检（若已启用）** | 见 [m4-security-and-drills.md](./m4-security-and-drills.md) | `jiangkong-weekly-boss-digest.service`（`ExecStart=/usr/bin/node ...`）与 `jiangkong-monthly-cos-drill.service` | systemd oneshot | 若已安装，升级后需核对单元配置并可干跑校验 |

---

## 3. 阶段一：只读前置核验（不修改任何生产状态）

获业务所有者只读体检授权后，SSH 登录 `jgzg-prod` 执行以下只读检查并记录基线：

```bash
# 1) 检查系统版本、当前 Node 版本、路径与 apt 来源（记住当前 nodejs 精确版本作为回滚锚点）
cat /etc/os-release | grep -E '^(NAME|VERSION)='
which node
ls -la /usr/bin/node
/usr/bin/node -v
dpkg -s nodejs | grep -E '^(Package|Version|Architecture|Status):'
apt-cache policy nodejs
ls -la /etc/apt/sources.list.d/ /etc/apt/keyrings/ | grep -i node || true

# 2) 识别当前 API 是“蓝绿双槽”还是“传统单槽”，并盘点全部 jiangkong* systemd 单元
systemctl list-units 'jiangkong*' --all --no-pager
systemctl list-unit-files 'jiangkong*' --no-pager
ls -la /etc/nginx/conf.d/jiangkong-upstream-active.conf /etc/systemd/system/jiangkong-api*.service 2>/dev/null || true
systemctl cat jiangkong-api.service 2>/dev/null || true
systemctl cat jiangkong-api@3000.service 2>/dev/null || true
systemctl cat jiangkong-draft-retention.service jiangkong-pristine-draft-deletion-receipt-purge.service jiangkong-daily-reconciliation.service 2>/dev/null || true

# 3) 核查同机共存 jxc-erp 的运行时（确认是否使用 /usr/bin/node）
ss -tlnp | grep 18732 || true
systemctl list-units '*jxc*' --all --no-pager
ps -ef | grep -E '18732|jxc' | grep -v grep || true

# 4) 核查内存、磁盘余量及当日备份状态
free -h
df -h / /srv
sudo /usr/local/bin/jiangkong-healthcheck
sudo journalctl -u jiangkong-db-backup-monitor.service -n 5 --no-pager
```

**前置放行条件**（任一不满足则停止并汇报）：
- 磁盘可用空间充足（建议 `/srv` 与 `/` 使用率 < 75%，至少余留 `>= 4 GiB`）；
- 当日异机数据库备份校验有效（`jiangkong-db-backup-monitor` 正常）；
- 无并发发布的 `/srv/jiangkong/.deploy.lock` 正在持锁，且当前 `jiangkong-healthcheck` 为 `runtime health ok`；
- 已记录当前 Node 20 的精确 `Version`（例如 `20.x.x-1nodesource1`），并已核对同机 `jxc-erp` 运行时依赖。

---

## 4. 阶段二：准备 Node 20 秒级回滚包与 apt 升级至 Node 22 LTS

> **重要**：以下所有命令涉及系统写入或服务变更，**必须先向所有者说明并获明确确认后再执行**。

### 4.1 备份当前 apt 配置并离线留存当前 Node 20 `.deb` 包

NodeSource 将仓库切换为 `node_22.x` 后，apt 索引中通常不再保留旧 `20.x` 版本。升级前先下载当前线上同款 `nodejs` `.deb` 到本地目录，确保回滚时无需依赖外网即可秒级降级：

```bash
# 1) 备份现有 apt NodeSource 配置与当前 systemd 单元摘要
sudo install -d -m 0755 /var/cache/jiangkong-node-rollback
sudo cp -a /etc/apt/sources.list.d/*node* /var/cache/jiangkong-node-rollback/ 2>/dev/null || true

# 2) 记录当前安装的 nodejs 精确版本号并下载留存 .deb（若缓存没有则从当前 20.x 源拉取）
CURRENT_NODE_DEB_VER="$(dpkg-query -W -f='${Version}' nodejs)"
echo "Rollback anchor nodejs version: ${CURRENT_NODE_DEB_VER}" | sudo tee /var/cache/jiangkong-node-rollback/node20-version.txt
(cd /var/cache/jiangkong-node-rollback && sudo apt-get download "nodejs=${CURRENT_NODE_DEB_VER}")
ls -lh /var/cache/jiangkong-node-rollback/
```

### 4.2 将 NodeSource apt 源切换至 Node 22.x 并安装

先只读检查现有 `/etc/apt/sources.list.d/nodesource*` 内容，再将版本分支从 `node_20.x` 更新为 `node_22.x`（以 Ubuntu 24.04 NodeSource `nodistro` 通用 DEB822/list 规范为例，优先只改仓库源行而不盲目运行远端管道脚本）：

```bash
# 查看现有源文件内容（确认是 .sources 还是 .list）
cat /etc/apt/sources.list.d/nodesource.sources 2>/dev/null || cat /etc/apt/sources.list.d/nodesource.list 2>/dev/null

# 方式 A：若存在 nodesource.sources（DEB822 格式）或 nodesource.list，将 node_20.x 替换为 node_22.x
# （若主机此前未使用 NodeSource 官方源，可先核验 GPG 密钥后再写入 /etc/apt/sources.list.d/nodesource.sources）
sudo sed -i.bak-node20 's/node_20\.x/node_22.x/g' /etc/apt/sources.list.d/nodesource.*

# 更新索引并仅检查 candidate 版本（先不装）
sudo apt-get update
apt-cache policy nodejs
```

确认 `Candidate` 为 `22.x.x-1nodesource1`（当前 Node 22 LTS 最新版）后，按下方**阶段三**选择对应的服务重启策略，先停或先保留备用槽后再执行安装。

> 注：如果生产机采用传统单槽模式（`jiangkong-api.service`），请先在确认窗口执行 `sudo systemctl stop jiangkong-api.service`，再执行下方 `apt-get install`；如果采用蓝绿模式，需注意 `apt-get install -y nodejs` 会原地替换 `/usr/bin/node` 文件，**已在内存中运行的老 Node 20 API 进程（`@3000`）不会立即受影响**，随后可直接用新 `/usr/bin/node` 拉起备用槽 `@3001` 做真实健康检查后再 0ms 切流！

```bash
# 安装 Node 22 LTS（替换 /usr/bin/node）
sudo apt-get install -y nodejs

# 立即核对二进制路径、版本与多用户可执行权限
ls -la /usr/bin/node
/usr/bin/node -v
sudo -u ubuntu /usr/bin/node -v
sudo -u jiangkong-reconcile /usr/bin/node -v
sudo -u postgres /usr/bin/node -v
```

### 4.3 切流/重启前只读原生依赖探针（零监听、零连库）

使用刚安装的 `/usr/bin/node`（v22）在现有运行目录执行只读加载检查，确认 `sharp`、`@prisma/client`（`libquery_engine-*.so.node`）、`bcryptjs`、`AppModule` 在 Node 22 下 100% 兼容：

```bash
# 按实际线上 API 目录选择其一：
#   蓝绿模式：API_DIR="/srv/jiangkong/slots/3000/api"
#   单槽模式：API_DIR="/srv/jiangkong/apps/api"
API_DIR="/srv/jiangkong/apps/api"
if [ -L /srv/jiangkong/slots/3000 ]; then
  API_DIR="/srv/jiangkong/slots/3000/api"
fi

sudo -u ubuntu /usr/bin/node - "$API_DIR" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

(async () => {
  const apiDir = process.argv[2];
  assert.match(process.version, /^v22\./);
  const r = createRequire(path.join(apiDir, "package.json"));

  // 1. sharp N-API roundtrip
  const sharp = r("sharp");
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png().toBuffer();
  const meta = await sharp(png).metadata();
  assert.equal(meta.width, 1);
  assert.equal(meta.height, 1);
  assert.equal(meta.format, "png");

  // 2. @prisma/client & native Linux query engine
  const prismaMod = r("@prisma/client");
  assert.equal(typeof prismaMod.PrismaClient, "function");
  const prismaEntry = r.resolve("@prisma/client");
  const generated = createRequire(prismaEntry).resolve(".prisma/client/default");
  const engines = fs.readdirSync(path.dirname(generated)).filter(n => /query_engine.*\.so\.node$/.test(n));
  assert(engines.length > 0, "native Linux query engine missing");

  // 3. bcryptjs & compiled AppModule
  const bcryptjs = r("bcryptjs");
  const h = bcryptjs.hashSync("probe", 4);
  assert.equal(bcryptjs.compareSync("probe", h), true);
  const appMod = r(path.join(apiDir, "dist/app.module.js"));
  assert.equal(typeof appMod.AppModule, "function");

  console.log(JSON.stringify({ ok: true, node: process.version, apiDir, engines, sharpVersion: sharp.versions?.sharp }));
})();
NODE
```

> 若以上探针报错，立即中止切流/启动，直接跳至第 6 节执行 Node 20 秒级回滚。

---

## 5. 阶段三：服务重启、蓝绿切流与全业务链路验证

### 5.1 路径 A：已启用蓝绿双槽体系（`jiangkong-api@.service` + `deploy-blue-green.sh`）

1. **优先方式（配合新 release bundle）**：直接经确认后执行蓝绿发版脚本（参考 [blue-green-and-pitr.md](./blue-green-and-pitr.md)）：
   ```bash
   # 先只读预演，确认后去掉 --dry-run
   bash /srv/jiangkong/releases/current/deploy/blue-green/deploy-blue-green.sh \
     --dry-run --bundle /tmp/jiangkong-release-<releaseId>.tar.gz
   ```
   蓝绿脚本会自动先用 Node 22 启动备用槽 `@3001`（`BACKGROUND_WORKERS_ENABLED=false`），校验 `/health/readiness == 200` 后原子切流、优雅停止旧 `@3000`（原内存中的 Node 20 进程），再以 `BACKGROUND_WORKERS_ENABLED=true` 用 Node 22 启动 `@3000` 并 0ms 回切，最终停掉 `@3001` 恢复稳态单进程。
2. **仅重启运行时（不换发布包，纯原地切换至 Node 22）**：
   ```bash
   # 1) 确认当前活跃槽（默认 3000），准备备用槽 3001 指向同一 release 目录且关闭后台 worker
   ACTIVE_TARGET="$(readlink -f /srv/jiangkong/slots/3000)"
   sudo ln -sfn "$ACTIVE_TARGET" /srv/jiangkong/slots/3001
   printf 'PORT=3001\nBACKGROUND_WORKERS_ENABLED=false\n' | sudo tee /etc/jiangkong/slot-3001.env >/dev/null
   sudo chmod 0640 /etc/jiangkong/slot-3001.env

   # 2) 用 Node 22 拉起备用槽 @3001 并验收就绪（此时 @3000 仍在正常提供服务）
   sudo systemctl start jiangkong-api@3001.service
   for i in $(seq 1 45); do
     code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:3001/health/readiness || true)"
     [ "$code" = "200" ] && { echo "standby 3001 ready"; break; }
     sleep 1
   done
   curl -fsS http://127.0.0.1:3001/health/readiness

   # 3) 0ms 切流至 @3001（保护 jxc-erp 红线：先确认 sites-available 含 127.0.0.1:18732 与 /jxc/）
   grep -Fq '127.0.0.1:18732' /etc/nginx/sites-available/jiangkong
   grep -Fq '/jxc/' /etc/nginx/sites-available/jiangkong
   grep -Fq '/jxc/api/v1/sso/callback' /etc/nginx/sites-available/jiangkong
   sudo cp -a /etc/nginx/conf.d/jiangkong-upstream-active.conf /tmp/upstream-active.bak
   sudo tee /etc/nginx/conf.d/jiangkong-upstream-active.conf >/dev/null <<'EOF'
# Managed for Node 22 maintenance cutover
upstream jiangkong_api_active {
    server 127.0.0.1:3001 max_fails=2 fail_timeout=5s;
    keepalive 16;
    keepalive_timeout 3s;
    keepalive_requests 1000;
}
EOF
   sudo nginx -t && sudo systemctl reload nginx

   # 4) 优雅停止旧 @3000，确保后台 worker 归零后再以 Node 22 重启 @3000
   sudo systemctl stop jiangkong-api@3000.service
   printf 'PORT=3000\nBACKGROUND_WORKERS_ENABLED=true\n' | sudo tee /etc/jiangkong/slot-3000.env >/dev/null
   sudo chmod 0640 /etc/jiangkong/slot-3000.env
   sudo systemctl start jiangkong-api@3000.service
   for i in $(seq 1 45); do
     code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:3000/health/readiness || true)"
     [ "$code" = "200" ] && { echo "primary 3000 ready"; break; }
     sleep 1
   done

   # 5) 0ms 回切至 @3000 并停止 @3001，恢复稳态单进程（守住 3.6 GiB 内存上限）
   sudo tee /etc/nginx/conf.d/jiangkong-upstream-active.conf >/dev/null <<'EOF'
upstream jiangkong_api_active {
    server 127.0.0.1:3000 max_fails=2 fail_timeout=5s;
    keepalive 16;
    keepalive_timeout 3s;
    keepalive_requests 1000;
}
EOF
   sudo nginx -t && sudo systemctl reload nginx
   sudo systemctl stop jiangkong-api@3001.service
   sudo rm -f /tmp/upstream-active.bak
   ```

### 5.2 路径 B：传统单槽体系（`jiangkong-api.service`）

（已在阶段二安装前停止 `jiangkong-api.service` 并跑完 4.3 探针）：

```bash
sudo systemctl start jiangkong-api.service
for i in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:3000/health/readiness || true)"
  [ "$code" = "200" ] && { echo "jiangkong-api ready"; break; }
  sleep 2
done
```

### 5.3 同机 `jxc-erp` 与全部后台定时单元复核

1. 若阶段一确认 `jxc-erp` 依赖 `/usr/bin/node`，按 `jxc-erp` 服务单元重启并核验 `127.0.0.1:18732` 与 `https://jgzg.site/jxc/` 响应正常。
2. 执行全部 systemd / 定时器安全只读验收（均在 `ProtectSystem=strict` + `ProtectHome=true` 真实沙箱下验收 `/usr/bin/node` v22）：

```bash
# 1) 核心服务与定时器状态
systemctl is-active jiangkong-api@3000 nginx postgresql || systemctl is-active jiangkong-api nginx postgresql
systemctl is-active jiangkong-healthcheck.timer jiangkong-db-backup-monitor.timer jiangkong-daily-reconciliation.timer certbot.timer

# 2) 运行时健康探针（含告警构造 node 调用）
sudo /usr/local/bin/jiangkong-healthcheck

# 3) 每日只读对账巡检干跑（复刻 jiangkong-reconcile 沙箱身份、UMask=0077、不外发告警）
# 注意 WorkingDirectory 按实际架构取 /srv/jiangkong/apps/api 或 /srv/jiangkong/slots/3000/api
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
  -p ProtectHome=true \
  -p ReadOnlyPaths=/srv/jiangkong \
  -p ReadWritePaths="/var/lib/jiangkong/status /var/lib/jiangkong/reconciliation-watchdog" \
  -p UMask=0077 \
  /usr/bin/bash /usr/local/bin/jiangkong-daily-reconciliation --dry-run

# 4) 草稿清理与回执清理脚本仅核查 --help / 语法与权限（不触发写入）
sudo -u ubuntu /usr/bin/node --check /opt/jiangkong/services/api/scripts/execute-contract-draft-retention.cjs
sudo -u ubuntu /usr/bin/node --check /opt/jiangkong/services/api/scripts/purge-pristine-draft-deletion-receipts.cjs

# 5) 若启用了 PG16 连续 WAL 归档，校验 archive_command 与 cos-wal-transfer.mjs 语法（只读 --help / --check）
sudo -u postgres /usr/bin/node --check /usr/local/lib/jiangkong-wal-archive/cos-wal-transfer.mjs 2>/dev/null || true
```

---

## 6. 回滚方案（秒级切回 Node 20）

> 触发条件：Node 22 下探针失败、API 无法通过 `/health/readiness`、业务接口/PDF/Excel 异常、`jxc-erp` 异常或对账/备份脚本报错。
> 原则：Node 20 <-> Node 22 升级不触及任何 Prisma 迁移或表结构，**严禁修改 `_prisma_migrations`**。

### 6.1 场景 1：蓝绿模式尚未切流（仅备用槽 `@3001` 验证失败）

线上主槽 `@3000` 仍在以原内存中的 Node 20 进程零中断服务：

```bash
# 立即停掉失败的备用槽 @3001
sudo systemctl stop jiangkong-api@3001.service
```

随后按 6.2 降级 `nodejs` 包回原 20.x 版本，确保次日定时任务与后续重启恢复 Node 20。

### 6.2 场景 2：已切流或单槽重启后需要回退至 Node 20

1. **还原 `nodejs` 包至阶段一留存的 Node 20 `.deb`**：
   ```bash
   # 优先使用本地缓存的精确原版 .deb 离线秒级降级
   ls -lh /var/cache/jiangkong-node-rollback/nodejs_*.deb
   sudo apt-get install -y --allow-downgrades /var/cache/jiangkong-node-rollback/nodejs_*.deb

   # 同步还原 NodeSource apt 源配置，防止后续 apt upgrade 误升回 22
   if [ -f /etc/apt/sources.list.d/nodesource.sources.bak-node20 ]; then
     sudo mv /etc/apt/sources.list.d/nodesource.sources.bak-node20 /etc/apt/sources.list.d/nodesource.sources
   elif [ -f /etc/apt/sources.list.d/nodesource.list.bak-node20 ]; then
     sudo mv /etc/apt/sources.list.d/nodesource.list.bak-node20 /etc/apt/sources.list.d/nodesource.list
   fi
   sudo apt-get update
   /usr/bin/node -v   # 必须确认已回退至 v20.x.x
   ```
2. **重启 API 与关联服务**：
   - 蓝绿模式：先停 `@3001`（若由它承接流量，先在 `@3000` 用 Node 20 拉起就绪并切回 Nginx 上游至 `127.0.0.1:3000`，再停 `@3001`；若需同步回退代码包，执行 `bash /srv/jiangkong/releases/current/deploy/blue-green/rollback-blue-green.sh`）。
   - 单槽模式：`sudo systemctl restart jiangkong-api.service`。
   - 若 `jxc-erp` 也依赖 `/usr/bin/node`，同步重启并校验 `https://jgzg.site/jxc/`。
3. **回滚后验收**：确认 `sudo /usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，外网 `/api/health/readiness` 返回 `200`。

---

## 7. 升级后最终验证清单（全项打勾方可收尾）

- [ ] **运行时版本**：`/usr/bin/node -v` 输出 `v22.x.x`，`ubuntu` / `jiangkong-reconcile` / `postgres` 均可直接调用 `/usr/bin/node -v`。
- [ ] **核心服务全绿**：API 服务（`jiangkong-api@3000` 或 `jiangkong-api`）、`nginx`、`postgresql`、`jxc-erp` 均为 `active`；若为蓝绿模式，`jiangkong-api@3001` 已停止且稳态仅保留 1 个 API 常驻进程。
- [ ] **健康探针与系统健康接口**：
  - `sudo /usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；
  - `curl -fsS http://127.0.0.1:3000/health` 与 `/health/readiness` 均返回 `200`；
  - 外网金丝雀：`curl -I https://jgzg.site/` 返回 `200`，`https://jgzg.site/api/health/readiness` 返回 `200`，未鉴权 `https://jgzg.site/api/contracts` 返回 `401`，`https://jgzg.site/jxc/` 返回正常；
  - 登录系统管理后台进入 `/系统配置 → 系统健康`，确认 API 运行环境显示的 `nodeVersion` 已更新为 `v22.x.x`。
- [ ] **关键业务功能抽检**（只读或维护测试单）：列表分页、详情查看、合同/付款 PDF 生成或预览（Playwright Chromium / docx4j）、Excel 流式导出、附件上传/签名预览（`sharp`）。
- [ ] **日志与资源余量**：
  ```bash
  sudo journalctl -u 'jiangkong-api*' --since "10 minutes ago" -p warning --no-pager
  free -h
  df -h / /srv
  ```
  确认近 10 分钟 API 无新增 warning/error 日志、内存无异常飙升。
- [ ] **次日守护跟踪**：确认升级后首个 `03:00` 异机备份、`04:30`/`05:00` 清理定时器、`07:30` 每日对账巡检均零报错。
- [ ] **进度登记**：验收全部通过后，按维护规范更新 [PROGRESS.md](../../PROGRESS.md) 并留存升级回执于 `docs/progress/`。
