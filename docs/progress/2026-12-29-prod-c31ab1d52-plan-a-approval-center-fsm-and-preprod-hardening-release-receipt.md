# 2026-12-29 生产上线验收回执（`c31ab1d52` · 方案 A 审批中心四在途视图与全链路状态机治理、急付单账户核验与作废、代码瘦身 PR-S1 及发布前全链路安全加固）

- **上线时间**：2026-12-29 02:37:47 – 02:38:57 CST（总耗时 `70s`，含上线前全库本机 + 成都 COS 异机加密备、0 迁移基线核验、5 份最小权限校验、10 份零差异清单校验与外网 HTTPS 金丝雀验收，一次成功；经业务所有者于 2026-12-29 00:59 CST 明确确认将涵盖 PR `#986`–`#993` 的主干版本正式发布上线）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`24331568baf5c4b4db225d8c7ed67c93d139d931` → `c31ab1d52942221a8e130b3c5ecf5fd405e0570e`
- **前置门禁**：
  - 最终候选 `main` `c31ab1d52` 全量 `CI` Run `#52356271465` **13/13 一次全绿**（含 `Detect changes`、`Quality gates`、`Build and smoke gates` 下的清单核验与 Playwright P0 浏览器冒烟、3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限 SQL 核验、Web/Shared-domain 与 4 路全量 API 单测、`Release gates`）及 `Secret Scan (Gitleaks)` Run `#52356271664`（`42s`）双绿通过；
  - `Build Release Bundle` Run `#52358073515`（`ubuntu-latest` / `linux/x64`，`3m32s`）官方脱机构建并完成离线 `prisma`、`sharp`、`PrismaClient`、`AppModule` 运行冒烟与 `SHA256SUMS` 全量校验。
- **数据库迁移基线**：**严格保持 `424` 零变更**（`git diff 24331568b..c31ab1d52 -- services/api/prisma/` 为空，上线时 `424 migrations found / No pending migrations to apply`，5 份运行角色最小权限脚本与核验脚本全绿），因此本次发布属于 **100% 双向可逆（Two-way）零迁移升级**。
- **防泄密水印守恒**：`apps/web-admin/src/app/design-tokens.css` 与 `apps/web-admin/src/styles/print.css` 在 `24331568b..c31ab1d52` 区间零改动，全站及打印防泄密水印 **100% 原样保留**。
- **发布方式**：通过 GitHub Actions 官方工作流 `Build Release Bundle`（Run `#52358073515`）在 `ubuntu-latest`（`Node v22.24.0` / `pnpm 9.15.9` / `linux/x64`）脱机构建不可变发布包 `jiangkong-release-20261228T182811Z-c31ab1d52942.tar.gz`（`115,571,675` 字节，SHA256 `dc6a139b08afe7ef9d507b757a5e4111c66a5ed03e07f01b2a10962e35595bf7`，`15,826` 份校验文件，剥离 `1,224` 份 `.d.ts`，含 `382` 份 `.gz` / `382` 份 `.br` 预压缩静态资源与 4 份 API 字体资产）；本地核验 `shasum -a 256 -c` 后上传至 `jgzg-prod:/srv/jiangkong/.deploy-bundles/` 并复核 `sha256sum -c`，随后由 `/srv/jiangkong/releases/c31ab1d52942221a8e130b3c5ecf5fd405e0570e/scripts/ops/deploy-production-server.sh --bundle` 在 `/srv/jiangkong/.deploy.lock` 排他锁下一次完成切换；生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**；上线验收完毕后已清空远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-c31ab1d52`，零残留。

## 1. 涵盖的已合并 PR 清单（`24331568b` 之后 8 次提交，PR `#986`–`#993`）

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#986` | `1995b0d1c` | 归档 `24331568b` 生产上线验收回执并更新 `PROGRESS.md`。 |
| `#987` | `31dd6fa50` | **PR 1 — P0 状态机止血、串联退回通知修复与 18 类进度映射补齐**：收敛合同/结算/付款/报销/采购等核心审批状态机边界，修复串联退回上一节点通知链路，补全 18 类业务审批进度映射。 |
| `#988` | `060c9a0ac` | **修复 PR `#987` 审后 P0 PG16 触发器与 P2/P3 缺陷**：修复审后暴露的 PostgreSQL 16 触发器兼容性与审批/通知/结算边界回归。 |
| `#989` | `614c845bc` | **PR 2 — 方案 A 审批中心四在途视图与 16 张业务台账排队提示**：上线审批中心「待我审批 / 即将到我 / 我发起的 / 我已参与」四在途视图、即将到我与后续节点催办、审批归档能力升级及 16 张业务台账排队提示。 |
| `#991` | `f6a3f16a1` | **PR 3 — 状态机与待办退回队列收口、权限治理与体验闭环**：收敛审批状态机与待办退回队列，治理文件/PDF/委托访问权限，完善 Outbox 退回短信与串联证据回滚机制及前端交互闭环。 |
| `#990` | `b578cc0aa` | **急付单资金账户核验修复与已批未付作废**：修复已登记资金账户实付急付单误报项目资金不足的问题，并支持对已批准未付款的临时合同急付单执行作废。 |
| `#992` | `2045518e6` | **代码瘦身 PR-S1**：清理已退役 API 封装、17 个未引用前端文件、原型假常量及 3 个未用后端测试辅助文件，降低维护噪音。 |
| `#993` | `c31ab1d52` | **发布前全链路安全与稳定性加固（Plan 1）**：补强全链路接口权限、审批进度可见性、状态机边界、文档留存打印规范与审批归档一致性。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261229-023834.dump`（`15,676,513` 字节，SHA256 `679d6dd0c9ab7599c39a4f90105654aedf11b28e66f8ce8012b99dc16aada165`，同目录含 `.sha256` 与 `.offsite.json`，已于 `2026-12-28T18:38:37Z` 上传至成都私有桶 `jiangkong-prod-db-backups-1438687719`，对象键 `database-backups/daily/2026/12/29/jiangkong-20261229-023834.dump`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.Ed7FT6PN/previous-runtime/{api,web-admin}`（上一版 `24331568b`）
- **回滚边界说明（双向秒级可逆）**：本次上线**零数据库迁移（保持 `424`）**，如遇任何应用层异常，仅需停止 `jiangkong-api`、将 `/srv/jiangkong/.deploy-evidence.Ed7FT6PN/previous-runtime/{api,web-admin}` 原子切回并重启即可无损秒级回退至 `24331568b`，无需还原数据库。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`c31ab1d52`、`24331568b`、`4c2ab3f8f`），自动清理更旧的 `b998a7bc2`。

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，新版入口脚本 `/assets/index-B-L4cd9e.js` → `HTTP/2 200`（`366713` 字节），主样式 `/assets/index-jeAu352Q-r2.css` → `HTTP/2 200`（`88205` 字节）
  - 自托管 Web 字体：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`（`font/woff2`、`33816` 字节、`public, max-age=31536000, immutable`）
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/api/approval-progress` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 276179`（`2026-12-29 02:38:46 CST` 启动），启动后 `journalctl -u jiangkong-api -p warning --since "2026-12-29 02:37:47"` 为 `-- No entries --`（`0` 告警）
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 linux x64`）；离线 Playwright Chromium 完好（`chromium-1248` `403M` + `chromium_headless_shell-1248` `273M` + `ffmpeg-1013` `5.1M`，合计 `681M`）；`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体（`inter-latin-digits-var.woff2`、`jg-serif-latin-bold.woff2`、`jg-serif-latin-regular.woff2`、`NotoSansSC-Regular.otf`）完好，宿主机 `fc-match` 精确命中 `NotoSansCJK-Bold.ttc` 与 `NotoSerifCJK-{Regular,Bold}.ttc`
- **PostgreSQL 只读核验**：`_prisma_migrations` 有效迁移基线精确为 **`424`**（最新 `20261225030000_project_owner_contract_trigger_and_takeover_guard`）
- **主机资源与收尾清理**：`uptime` 连续运行 `180 days`（负载 `1.06, 0.47, 0.18`），可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `40%`（剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地 `/tmp/jgzg-release-c31ab1d52` 全部清理零残留。

## 4. 后续事项

- 在桌面端及手机端重点核验方案 A 审批中心四在途视图（「即将到我」与后续节点催办、退回队列、审批归档）、16 张业务台账排队提示、已登记资金账户急付单实付及已批未付急付单作废、以及 Plan 1 权限/留存打印加固效果；
- 上份回执见 [2026-12-28-prod-24331568b-mobile-self-review-p0-fsm-and-party-pair-release-receipt.md](docs/progress/2026-12-28-prod-24331568b-mobile-self-review-p0-fsm-and-party-pair-release-receipt.md)。
