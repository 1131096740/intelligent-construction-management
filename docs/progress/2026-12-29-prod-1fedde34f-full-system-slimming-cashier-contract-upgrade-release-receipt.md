# 2026-12-29 生产上线验收回执（`1fedde34f` · 全系统 12 期代码瘦身 PR-S2~S13、出纳高频工作流升级、合同审后三步协同体验拉齐及三轮发布前深度加固）

- **上线时间**：2026-12-29 21:44:07 – 21:45:26 CST（总耗时 `79s`，含上线前全库本机 + 成都 COS 异机加密备、Prisma 增量迁移 `424 -> 426`、5 份运行角色最小权限赋权与核验、10 份零差异清单核验及外网 HTTPS 金丝雀验收，一次成功；经业务所有者明确授权将涵盖 PR `#994`–`#1011` 的主干版本 `1fedde34f` 正式发布上线）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`c31ab1d52942221a8e130b3c5ecf5fd405e0570e` → `1fedde34fc8cafc2b0f46f73530d6110728589cd`
- **前置门禁**：
  - 最终候选 `main` `1fedde34f` 全量 `CI` Run `#52527912783` **13/13 一次全绿**（含 `Detect changes`、`Quality gates`、`Build and smoke gates` 下的清单核验与 Playwright P0 浏览器冒烟、3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限 SQL 核验、Web/Shared-domain 与 4 路全量 API 单测、`Release gates`）及 `Secret Scan (Gitleaks)` Run `#52527912768`（`44s`）双绿通过；
  - `Build Release Bundle` Run `#52530459908`（`ubuntu-latest` / `linux/x64`，`3m5s`）官方脱机构建并完成离线 `prisma`、`sharp`、`PrismaClient`、`AppModule` 运行冒烟与 `SHA256SUMS` 全量校验。
- **数据库迁移基线**：由 `424` 向前增量演进至 **`426`**（单次上线按序原子应用 2 份向后兼容增量迁移，零破坏性 DDL：`#425` `20261229010000_cashier_transfer_batch_merge_void_and_priority` 与 `#426` `20261229020000_contract_v2_archive_images_and_staff_scope`；5 份运行角色最小权限赋权脚本与 `verify-operating-ledger-runtime-role.sh` 核验全绿）。
- **防泄密水印守恒**：`apps/web-admin/src/app/design-tokens.css` 与 `apps/web-admin/src/styles/print.css` 在 `c31ab1d52..1fedde34f` 区间零改动，全站及打印防泄密水印 **100% 原样保留**。
- **发布方式**：通过 GitHub Actions 官方工作流 `Build Release Bundle`（Run `#52530459908`）在 `ubuntu-latest`（`Node v22.24.0` / `pnpm 9.15.9` / `linux/x64`）脱机构建不可变发布包 `jiangkong-release-20261229T132713Z-1fedde34fc8c.tar.gz`（`113,844,162` 字节，较上版 `115,571,675` 字节瘦身 `1.73 MB`，SHA256 `427b02852894efc7fa7138b31312d710e1579fc6d3ef124ed991cadb8b790be8`，`15,205` 份校验文件，API 剥离 `1,013` 份 `.d.ts`，含 `337` 份 `.gz` / `337` 份 `.br` 预压缩静态资源与 4 份 API 字体资产）；本地核验 `shasum -a 256 -c` 后上传至 `jgzg-prod:/srv/jiangkong/.deploy-bundles/` 并复核 `sha256sum -c`，随后由 `/srv/jiangkong/releases/1fedde34fc8cafc2b0f46f73530d6110728589cd/scripts/ops/deploy-production-server.sh --bundle` 在 `/srv/jiangkong/.deploy.lock` 排他锁下一次完成切换；生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**；上线验收完毕后已清空远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-1fedde34f`，零残留。

## 1. 涵盖的已合并 PR 清单（`c31ab1d52` 之后 18 次提交，PR `#994`–`#1011`）

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#995` | `f488415d6` | 归档 `c31ab1d52` 生产上线验收回执并更新 `PROGRESS.md`。 |
| `#994` | `3e04e8edc` | **代码瘦身 PR-S2**：退役孤立报销审核路由、7 个合同模板孤立页面与 4 个废弃统一录入 HTTP 路由。 |
| `#996` | `5ce256d15` | **代码瘦身 PR-S3**：退役 `fund-movement` 与全局 `invoice-ledger` 模块。 |
| `#997` | `0f7d02c5a` | **代码瘦身 PR-S4**：退役 `actual-purchase` 模块与 `OtherProjectPaymentController`。 |
| `#998` | `172d54ba0` | **代码瘦身 PR-S5**：退役旧 `project-expense` 模块与对应前端页面。 |
| `#999` | `ba2bdb794` | **代码瘦身 PR-S6**：下线项目关闭利润（2.5）、零星采购收货与供应商余额（1.6）及结算/零采孤立面板（H-B4）。 |
| `#1000` | `430a6aa8b` | **代码瘦身 PR-S7**：移除已退役的多节点结算引擎、结算模板工作台与旧结算草稿模块。 |
| `#1001` | `570c5cfc0` | **代码瘦身 PR-S8**：退役旧完整合同接管分支并迁移活跃税票事实与历史开票接口。 |
| `#1002` | `a1b1292cd` | **代码瘦身 PR-S9**：清理 1.10 残留、H-B2 4 个写入面板、H-D6 死项目路由、H-7.2 侧边栏合并与 H-7.4 结算异常配额。 |
| `#1003` | `0d2090838` | **代码瘦身 PR-S10**：退役必要支出预留（2.3）、项目资金争议（2.4）及旧多场景/历史财务经营接管（2.6/1.9）。 |
| `#1004` | `917e5888f` | **代码瘦身 PR-S11**：退役资金执行案例与应付结算案例模块。 |
| `#1005` | `c02e24866` | **代码瘦身 PR-S12**：下线清分工作台与清分对账模块（2.1）。 |
| `#1006` | `5922d2f3c` | **代码瘦身 PR-S13**：收敛旧项目资金池至实名资金账户（3.1）并下线融资额度与 `project-funding` 模块。 |
| `#1008` | `4c4af7b07` | **发布前第 1 轮体检修复（Pre-Prod R1）**：修复瘦身引发的 404 路由、PG16 验收脚本与死路由残留。 |
| `#1009` | `b37ffa960` | **出纳三项高频工作流升级（迁移 `#425`）**：公司互转 V2 同范围按项目合并批次、7 类应付模型支持作废未付余额短结（short-close）与已批未付整单作废、首页/资金工作台待付款优先级（`urgent` / `normal` / `deferred`）服务端排序。 |
| `#1010` | `ded7fdc3a` | **发布前第 2 轮体检修复（Pre-Prod R2）**：修复瘦身后暴露的生产级缺陷与 PG16 动态验收回归。 |
| `#1007` | `ed9f3aea9` | **合同审后三步协同升级（迁移 `#426`）**：盖章/上传双签件/归档确认协同上传与全站体验拉齐；V2 归档证据扩展支持 PDF/JPEG/PNG/WEBP 图片与 0..20 份审前对手方扫描件；已签补充协议放开公司/项目级 `contract_staff` 权限范围。 |
| `#1011` | `1fedde34f` | **发布前第 3 轮 T1 深度加固（Pre-Prod R3）**：加固数据库行锁层级与 `55P03`/`40P01` 并发冲突处理、补齐批次 `Project.isActive` 校验及短结外借余额精确核算。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261229-214458.dump`（`15,830,059` 字节，SHA256 `64853dfbac9dada0cf126bafcc9809d71a3078be252d4f3b1075144d145a4d24`，同目录含 `.sha256` 与 `.offsite.json`，已于 `2026-12-29T13:45:01Z` 上传至成都私有桶 `jiangkong-prod-db-backups-1438687719`，对象键 `database-backups/daily/2026/12/29/jiangkong-20261229-214458.dump`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.hSGcTgFO/previous-runtime/{api,web-admin}`（上一版 `c31ab1d52`）
- **回滚边界说明（含迁移 `424 -> 426`）**：本次新增的 `#425` 与 `#426` 均为单事务向后兼容增量迁移（无破坏性删表/删列）：
  - 若仅需应用层回退且无依赖新表/新状态的不可逆业务写入，经所有者确认后可停止 `jiangkong-api`、将 `/srv/jiangkong/.deploy-evidence.hSGcTgFO/previous-runtime/{api,web-admin}` 原子切回并重启；
  - 若涉及数据异常或需完整回到迁移前基线 `424`，须先停止写入口，使用上述上线前全库备份 `/srv/jiangkong-backups/db/jiangkong-20261229-214458.dump`（本机或成都 COS）或 PG16 连续 WAL 归档执行 PITR 恢复，严禁手工篡改 `_prisma_migrations`。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`1fedde34f`、`c31ab1d52`、`24331568b`），自动清理更旧的 `4c2ab3f8f`。

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，新版入口脚本 `/assets/index-BBTLL-EO.js` → `HTTP/2 200`（`332,361` 字节，较上版 `366,713` 字节减小 `34.4 KB`），主样式 `/assets/index-jeAu352Q-r2.css` → `HTTP/2 200`（`88,205` 字节）
  - 自托管 Web 字体：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`（`font/woff2`、`33,816` 字节、`public, max-age=31536000, immutable`）
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/api/approval-progress` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 561424`（`2026-12-29 21:45:16 CST` 启动），启动后 `journalctl -u jiangkong-api -p warning --since "2026-12-29 21:44:07"` 为 `-- No entries --`（`0` 告警）
  - 运行时 `Node v22.24.0`，`sharp 0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 linux x64`）；离线 Playwright Chromium 完好（`/home/ubuntu/.cache/ms-playwright` 合计 `681M`）；`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体（`inter-latin-digits-var.woff2`、`jg-serif-latin-bold.woff2`、`jg-serif-latin-regular.woff2`、`NotoSansSC-Regular.otf`）完好，宿主机 `fc-match` 精确命中 `NotoSansCJK-Bold.ttc`、`NotoSerifCJK-Regular.ttc` 与 `NotoSerifCJK-Bold.ttc`
- **PostgreSQL 只读核验**：`_prisma_migrations` 有效已完成迁移精确为 **`426`**，`unfinished_failed = 0`（历史上 `2026-12-10` 回滚过的 1 条旧记录已于当日成功重放完成）；最新两项 `#425` `20261229010000_cashier_transfer_batch_merge_void_and_priority`（`2026-12-29 13:45:03.456784+00`）与 `#426` `20261229020000_contract_v2_archive_images_and_staff_scope`（`2026-12-29 13:45:03.481373+00`）均成功生效
- **主机资源与收尾清理**：`uptime` 连续运行 `180 days, 22:02`（负载 `0.43, 0.29, 0.12`），可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `40%`（`23G / 59G`，剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-1fedde34f` 全部清理零残留。

## 4. 后续事项

- 在桌面端及手机端重点核验全系统瘦身后的核心业务导航与路由、出纳三项新工作流（互转按项目合并批次、作废未付余额/整单作废、待付款优先级排序）以及合同审后三步（盖章/双签件图片上传/归档确认协同及已签补充协议专员权限）实操效果；
- 上份回执见 [2026-12-29-prod-c31ab1d52-plan-a-approval-center-fsm-and-preprod-hardening-release-receipt.md](docs/progress/2026-12-29-prod-c31ab1d52-plan-a-approval-center-fsm-and-preprod-hardening-release-receipt.md)。
