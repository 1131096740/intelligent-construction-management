# 2026-12-30 生产上线验收回执（`9b6eeabd1` · 方案 B 合同/付款/结算三链收口、全站拖拽直传与真通知铃铛、全盘三轮红队深度加固）

- **上线时间**：2026-12-30 10:10:20 – 10:11:32 CST（总耗时 `72s`，含上线前全库本机 + 成都 COS 异机加密备、零迁移 `426` 基线核验、5 份运行角色最小权限赋权与核验、10 份零差异清单核验及外网 HTTPS 金丝雀验收，一次成功；经业务所有者明确授权将涵盖 PR `#1013`–`#1026` 的主干版本 `9b6eeabd1` 正式发布上线）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`1fedde34fc8cafc2b0f46f73530d6110728589cd` → `9b6eeabd17377bb2eacedff908be406087dc517b`
- **前置门禁**：
  - 最终候选 `main` `9b6eeabd1` 全量 `CI` Run `#52657350590` **13/13 一次全绿**（含 `Detect changes`、`Quality gates`、`Build and smoke gates` 下的清单核验与 Playwright P0 浏览器冒烟、3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限 SQL 核验、Web/Shared-domain 与 4 路全量 API 单测、`Release gates`）及 `Secret Scan (Gitleaks)` Run `#52657350703` 双绿通过；
  - `Build Release Bundle` Run `#52658691818`（`ubuntu-latest` / `linux/x64`，`2m35s`）官方脱机构建并完成离线 `prisma`、`sharp`、`PrismaClient`、`AppModule` 运行冒烟与 `SHA256SUMS` 全量校验。
- **数据库迁移基线**：**严格保持 `426` 零变更**（`1fedde34f..9b6eeabd1` 区间 `services/api/prisma/migrations/` 零改动，上线时 `426 migrations found / No pending migrations to apply`，5 份运行角色最小权限赋权脚本与 `verify-operating-ledger-runtime-role.sh` 核验全绿），本次发布属于 **100% 双向可逆（Two-way）零迁移升级**。
- **防泄密水印守恒**：`apps/web-admin/src/app/design-tokens.css` 与 `apps/web-admin/src/styles/print.css` 在 `1fedde34f..9b6eeabd1` 区间零改动，且 PR `#1017` 封堵了全站预览水印穿透漏洞，全站及打印防泄密水印 **100% 原样保留并加固**。
- **发布方式**：通过 GitHub Actions 官方工作流 `Build Release Bundle`（Run `#52658691818`）在 `ubuntu-latest`（`Node v22.24.0` / `pnpm 9.15.9` / `linux/x64`）脱机构建不可变发布包 `jiangkong-release-20261230T015752Z-9b6eeabd1737.tar.gz`（`114,129,407` 字节，SHA256 `de4f43398a9b7baad1258c67606189a8f2e2bcdb9cccd1aab0232c1528b70ecf`，`15,257` 份校验文件，API 剥离 `1,021` 份 `.d.ts`，含 `340` 份 `.gz` / `340` 份 `.br` 预压缩静态资源与 4 份 API 字体资产）；本地核验 `shasum -a 256 -c` 后上传至 `jgzg-prod:/srv/jiangkong/.deploy-bundles/` 并复核 `sha256sum -c`，随后由 `/srv/jiangkong/releases/9b6eeabd17377bb2eacedff908be406087dc517b/scripts/ops/deploy-production-server.sh --bundle` 在 `/srv/jiangkong/.deploy.lock` 排他锁下一次完成切换；生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**；上线验收完毕后已清空远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-9b6eeabd1`，零残留。

## 1. 涵盖的已合并 PR 清单（`1fedde34f` 之后 15 次提交，含 `#1012` 上版回执与 `#1013`–`#1026` 共 14 个功能与加固 PR）

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#1012` | `4051b6296` | 归档 `1fedde34f` 生产上线验收回执并更新 `PROGRESS.md`。 |
| `#1013` | `ffd7946de` | **PR 1 — 首页与核心页去重及全站 403/漏参修复**：首页去重改为顶部动作胶囊，收口零星采购与付款去重，修复全站 403 与漏参问题。 |
| `#1014` | `ef5ce253d` | **PR 2 — 全站单据级深链前后端闭环**：贯通待办/工作项单据级深链跳转并修复 `temporaryCode` 404 问题。 |
| `#1015` | `ae4cdc9e6` | **PR 3 — 全站统一拖拽直传预览底座**：零迁移落地统一拖拽直传、安全清理与预览修复底座，并完成首批 21 处上传入口迁移。 |
| `#1016` | `6b7900705` | **PR 4 — 核心三链与急付 24 处上传统一升级**：合同/结算/付款/急付 24 处核心上传迁移至直传预览组件，去除下拉重选并支持实付凭证站内预览。 |
| `#1017` | `68ee90b6b` | **PR 5 — 全站剩余 33 处上传统一收口与水印防穿透**：完成全站最后 33 处上传迁移、封堵水印穿透漏洞、补齐 2 处表格自动预检并退役旧 `DurableFilePicker`。 |
| `#1019` | `7ce1c2e18` | **PR 6A — 三大高频页面瘦身去重**：合同工作台、付款台账与资金账户三大页面瘦身去重并同步全量单测与 E2E。 |
| `#1018` | `7f0385a79` | **方案 B 第 1 期（合同链）**：合同工作台单表收口（`GET /contracts/workbench-unified`）、合同台账升级、专项核对页与合同域高危 Bug 修复。 |
| `#1020` | `5f2414c3e` | **PR 6B — 财务报表权限单点收口与全站 10 页去重**：财务报表权限单点收口、项目经营移除跨项目总览并完成全站 10 页细节去重。 |
| `#1021` | `6d2eb1b01` | **方案 B 第 2 期（付款链）**：付款工作台单表收口（`GET /payments/workbench-unified`）、合同付款台账升级与付款资金域高危 Bug 修复。 |
| `#1022` | `e25508688` | **PR 7 — 右上角消息铃铛真通知化**：零迁移新增 `GET /me/notifications` 与 4 类真实业务提醒，替换占位通知铃铛。 |
| `#1023` | `64e759cab` | **全盘红队复查修复（Audit R1）**：清零全盘红队第 1 轮复查发现的 2 项 P0 缺陷与 14 项 P1 边界隐患。 |
| `#1024` | `4a1294457` | **方案 B 第 3 期（结算链）**：结算工作台单表收口（`GET /settlements/workbench-unified`）、结算台账 14 岗纯查账升级、结算域高危排雷与报销线下补录独立分页。 |
| `#1025` | `671344761` | **上线前第 1 轮红队自检修复（Pre-Prod R1）**：清零上线前第 1 轮红队发现的全部后端、前端、E2E、PG16 真库门禁与活文档缺陷。 |
| `#1026` | `9b6eeabd1` | **上线前第 2 轮红队自检修复（Pre-Prod R2）**：修复上线前第 2 轮红队发现的 4 项 P1 权限与隐私缺陷及 6 项 P2 体验与边界细节。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261230-101106.dump`（`15,910,878` 字节，SHA256 `c5249e344644309faeaea57c423dca2296d3d2981860b65ec8e0a6f5440d213f`，同目录含 `.sha256` 与 `.offsite.json`，已于 `2026-12-30T02:11:09Z` 上传至成都私有桶 `jiangkong-prod-db-backups-1438687719`，对象键 `database-backups/daily/2026/12/30/jiangkong-20261230-101106.dump`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.dPSJtDV3/previous-runtime/{api,web-admin}`（上一版 `1fedde34f`）
- **回滚边界说明（双向秒级可逆）**：本次上线**零数据库迁移（严格保持 `426`）**，如遇任何应用层异常，经所有者确认后仅需停止 `jiangkong-api`、将 `/srv/jiangkong/.deploy-evidence.dPSJtDV3/previous-runtime/{api,web-admin}` 原子切回并重启即可无损秒级回退至 `1fedde34f`，无需还原数据库；若需整库按时间点恢复，可使用上述上线前备份或 PG16 连续 WAL 归档，严禁手工篡改 `_prisma_migrations`。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`9b6eeabd1`、`1fedde34f`、`c31ab1d52`），自动清理更旧的 `24331568b`。

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，新版入口脚本 `/assets/index-Bqm4r9OT.js` → `HTTP/2 200`（`303,112` 字节，较上版 `332,361` 字节进一步减小 `29.2 KB`），主样式 `/assets/index-DfmUQUam-r2.css` → `HTTP/2 200`（`88,716` 字节）
  - 自托管 Web 字体：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`（`font/woff2`、`33,816` 字节、`public, max-age=31536000, immutable`）
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线全部通过：`/api/contracts` → `401`、`/api/contracts/workbench-unified` → `401`、`/api/payments/workbench-unified` → `401`、`/api/settlements/workbench-unified` → `401`、`/api/me/notifications` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/api/approval-progress` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 746622`（`2026-12-30 10:11:22 CST` 启动），启动后 `journalctl -u jiangkong-api -p warning --since "2026-12-30 10:10:20"` 为 `-- No entries --`（`0` 告警）
  - 运行时 `Node v22.24.0`，`sharp 0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 function linux x64`）；离线 Playwright Chromium 完好（`/home/ubuntu/.cache/ms-playwright` 合计 `681M`）；`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体（`inter-latin-digits-var.woff2`、`jg-serif-latin-bold.woff2`、`jg-serif-latin-regular.woff2`、`NotoSansSC-Regular.otf`）完好，宿主机 `fc-match` 精确命中 `NotoSansCJK-Bold.ttc`、`NotoSerifCJK-Regular.ttc` 与 `NotoSerifCJK-Bold.ttc`
- **PostgreSQL 只读核验**：`_prisma_migrations` 有效已完成迁移精确为 **`426`**，`unfinished_failed = 0`；最新两项仍为 `#425` `20261229010000_cashier_transfer_batch_merge_void_and_priority` 与 `#426` `20261229020000_contract_v2_archive_images_and_staff_scope`（零新增 DDL）
- **主机资源与收尾清理**：`uptime` 连续运行 `181 days, 10:28`（负载 `0.43, 0.28, 0.12`），可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `40%`（`23G / 59G`，剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-9b6eeabd1` 全部清理零残留。

## 4. 后续事项

- 在桌面端及手机端重点实操核验方案 B 合同/付款/结算三大统一工作台与查账台账、全站统一拖拽直传与水印防穿透预览、右上角真通知铃铛（4 类真实提醒）以及首页动作胶囊与单据深链体验；
- 上份回执见 [2026-12-29-prod-1fedde34f-full-system-slimming-cashier-contract-upgrade-release-receipt.md](docs/progress/2026-12-29-prod-1fedde34f-full-system-slimming-cashier-contract-upgrade-release-receipt.md)。
