# 2026-12-18 生产全量上线（施工企业转我方极简重构 + CI Chromium 冷启动配置修复）验收回执

- **上线时间**：2026-12-18 19:11 – 19:12 CST（UTC 2026-12-18 11:11 – 11:12，获业务所有者明确确认后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`11a227941a2b9760758c6e313c7ba3a7355987c3` → `2b98ad2b20468142683bed16e785d60e71329d8e`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：**保持 `412`**（本版无新增数据库迁移，`prisma migrate deploy` 报告 `No pending migrations to apply.`，`_prisma_migrations` 有效生效 `412` / 未解决异常失败 `0`，5 份运行时最小权限脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261218-2b98ad2b2046.tar.gz`（`120,763,221` 字节，SHA256 `13c3778cbf016e32b86b95c45d0824190768929140eaba635ed0fcc981cf0a67`，`16,963` 份文件全部通过 `SHA256SUMS` 校验；上传核验后本地临时大文件与远端 `.deploy-bundles/` 暂存已清理、容器 `--rm` 零残留），生产机全程 0 次 `pnpm install`，API/Web 安装清单核验 `0` 差异，1 分 12 秒一次成功。

## 1. 涵盖的已合并 PR 清单（自 `11a227941` 起，`main` 终态全量 CI `#50279316041` 与 Gitleaks `#50279316202` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#857` | `2b98ad2b2` | **CI Chromium 冷启动与渲染超时配置修复**：允许通过受限环境变量配置共享 Chromium 冷启动及 PDF 渲染超时参数，提升 CI 稳定性 |
| 2 | `#856` | `505a25682` | **施工企业转我方极简重构（零数据库迁移）**：去掉发票必填限制、自动识别最新结算口径并允许无结算预收入账；同步重构前端抽屉/弹窗与资金联动面板、回款纠偏及台账/谱系校验 |
| 3 | `#855` | `a768c0526` | 上一版（`11a227941`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261218-191203.dump`（`14M`，已自动核验 `.sha256` 与 `.offsite.json` 异机落盘回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.MVfEHqCr/previous-runtime/{api,web-admin}`（上一版 `11a227941`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`2b98ad2b2`、`11a227941`、`9b1a19894`），自动清理更旧的 `5c50a1019`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-CkKJQ5la.js`（`200`），`Strict-Transport-Security`、`X-Frame-Options: DENY` 与 `Content-Security-Policy-Report-Only` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`/api/project-fund-plans`、`/api/project-fund-plans/create-capability`、`/api/finance-reports/counterparties`、`/api/fund-account-internal-bank` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 779340`（2026-12-18 19:12:15 CST 启动，Node `v22.24.0`），重启后 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
