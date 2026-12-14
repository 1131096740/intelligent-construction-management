# 2026-12-14 生产全量上线与网络安全大升级（阶段 1 + 阶段 2A + 锁屏磨砂动效）验收回执

- **上线时间**：2026-12-14 09:06 – 09:43 CST（获业务所有者明确确认「同意全套上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`f44b73fc9`（阶段 0 止血） → `482c56a1f095a4b8e110d1e297691ce57e3dbf31`
- **运行时演进**：Node.js `v20.20.2` → **Node.js `v22.24.0` LTS**（`22.24.0-1nodesource1`）
- **数据库迁移基线**：`392` → **`394`**
  - `#393`：`20261213170000_pg_tamper_guards_and_immutable_logs`
  - `#394`：`20261214010000_s2_a_db_hardening_and_refresh_family`
- **发布方式**：首次使用脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-482c56a1f095.tar.gz`（`108,708,643` 字节，SHA256 `d1cf7bb7613f80b52f0e5e83963dacc38db9cb061c6445b498b98dc7c73c9020`，16,480 文件完整性校验），生产机全程 0 次 `pnpm install`（`2m14s` 一次成功）。

## 1. 涵盖的已合并 PR 清单（全部双门禁绿灯）

| 序号 | 对应工单 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- | --- |
| 1 | `#758`（S1-1） | `#764` | `e38d848f2` | 资金红线、`super_admin` 双向隔离、6 条业务/税务/代付漏洞封堵与 PG 防篡改迁移 `#393` |
| 2 | `#759`（S1-2） | `#765` | `8e90d6f4c` | 密码限流架构级收口、随机初始密码、真锁屏、`navigator.locks` + 实时踢下线、30 天受信设备吊销、高管 2FA 逃生口 |
| 3 | `#760`（S1-4） | `#766` + `#767` | `0c2589231` | 宿主机提权切断、Nginx/PG 生产基线、脱机不可变发布包接管、`deploy/**` CI 与 Gitleaks 全历史扫描 |
| 4 | `#761`（S1-3） | `#768` | `c58200eec` | 单机 3.6GiB 防 OOM/挂死、全仓 114 处 DTO/Query 实类白名单与静态门禁、下载票据与 DLP/写冻结补盲 |
| 5 | `#762`（S1-5） | `#769` | `add72a4ba` | Node.js 20 EOL → Node 22 LTS 全链 10+ 处版本门禁与兼容回归、生产升级操作单 |
| 6 | `#763`（S2-A） | `#770` | `b697171e4` | `PermissionGuard` 拆全局/项目装饰器、RefreshToken 家族重放检测、NestJS 11/Express 5 升级、P2 清零与迁移 `#394` |
| 7 | 锁屏体验 | `#771` | `482c56a1f` | 极简纯净版真锁屏磨砂玻璃动效（清透浅雾 `10px` + `22%` + `400ms` 纯 GPU 60fps）+ `<t-dialog placement="center">` 弹窗正居中 |

> 注：Epic `#757` 已完成并关闭；窗口 6B（`jxc-erp` 迁独立子域、API 专户迁移等）按业务所有者决定暂缓。

## 2. 生产机配置加固实录

1. **Node 22 LTS 升级**：`/usr/bin/node` 原地升级至 `v22.24.0`（`root`、`ubuntu`、`postgres` 均可执行）；同机 `jxc-erp` 使用独立 `/usr/local/node24/bin/node` 零受影响。
2. **独立域密钥补齐**：`/etc/jiangkong/api.env` 新增 3 把彼此独立的 32 字节强随机密钥（`AUTH_TRUSTED_DEVICE_SECRET`、`AUTH_2FA_CHALLENGE_SECRET`、`BUSINESS_ENTRY_CREATE_TARGET_SECRET`），权限保持 `0600 root:root`，API 重启后 0 密钥警告。
3. **PostgreSQL 慢日志脱敏**：`/etc/postgresql/16/main/conf.d/99-jiangkong-tuning.conf` 追加 `log_parameter_max_length = 0` 与 `log_parameter_max_length_on_error = 0`，无感 `reload` 实测生效。
4. **每日只读对账降权离 `root`**：新建系统无登录账号 `jiangkong-reconcile`，独立最小配置 `/etc/jiangkong/reconciliation.env`（`0600 root:root`，仅注入 `DATABASE_URL`，彻底剥离 JWT/COS/写密钥）与 `/etc/jiangkong/reconciliation-alert.env`，更新 `/usr/local/bin/jiangkong-daily-reconciliation` 与 `jiangkong-daily-reconciliation.service`；实机执行一次完整巡检通过：**6/6 个启用经营账项目全部 0 差异（50 条经营事实），5 项全局资金红线 0 异常**。
5. **Nginx 生产基线**：新增 `/etc/nginx/conf.d/jiangkong-rate-limits.conf` 并更新 `/etc/nginx/sites-enabled/jiangkong`（顶层 `client_max_body_size 2m`、上传路径 `110m` + 并发限流、敏感路径大小写不敏感可选尾斜杠 `location ~*` 限流、`X-Request-Id` 覆写、隐藏文件拦截 `/.env` → `403`、`/api/health/readiness` 保留公网可达 + 温和限流、建工路由下沉 `CSP-Report-Only` 含 `'wasm-unsafe-eval'` 与 `blob:` 绝不覆盖 `/jxc/`）；`nginx -t` 通过并无感 `reload`。

## 3. 备份与回滚锚点（实机已核验）

- **全库本地 + 异地 COS 加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261214-093553.dump`（`12M`）+ `.sha256` + `.offsite.json`
- **Node 20 离线秒级回滚包**：`/var/cache/jiangkong-node-rollback/nodejs_20.20.2-1nodesource1_amd64.deb`（`31M`）+ `nodesource.sources.bak-node20`
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.Iq5PX4JO/previous-runtime/{api,web-admin}`（上一版 `f44b73fc9`）
- **环境与宿主机配置备份**：
  - `/etc/jiangkong/api.env.bak-20261214-091059`（`0600 root:root`）
  - `/var/cache/jiangkong-config-backups-20261214/`（含 `99-jiangkong-tuning.conf`、`nginx.conf.bak`、`nginx-sites-enabled-jiangkong.bak`、`jiangkong-daily-reconciliation`、`jiangkong-daily-reconciliation.service`）

## 4. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-BNys9b-D.js`，返回 `Content-Security-Policy-Report-Only`（含 `wasm-unsafe-eval` / `blob:` / `report-uri /csp-report`）与全套安全响应头
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - `GET https://jgzg.site/api/contracts` → `401`
  - `GET https://jgzg.site/.env` → `403`
  - `GET https://jgzg.site/jxc/` → `200`（独立 `X-Frame-Options: SAMEORIGIN` 与独立 `Content-Security-Policy` 未受污染）
- **生产内部状态**：
  - `/usr/bin/node -v` → `v22.24.0`；`jiangkong-api.service` `PID 3391000` 运行正常；`sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `_prisma_migrations` 已完成 `394` 个；`log_parameter_max_length` = `0`、`log_parameter_max_length_on_error` = `0`
  - API 近 10 分钟日志 0 条告警/错误
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用由 `42%` 降至 `36%`（剩余 `37G`）
