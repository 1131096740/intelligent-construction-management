# 2026-12-28 生产上线验收回执（`24331568b` · 全站移动端自审确认弹窗与安卓微信键盘修复、P0 隐式状态机与财务归档失效收敛、`JgPartyPair` 紧凑模式长标签防重叠）

- **上线时间**：2026-12-28 17:45:18 – 17:46:31 CST（总耗时 `73s`，含上线前全库本机 + 成都 COS 异机加密备、0 迁移基线核验、5 份最小权限校验、10 份零差异清单校验与外网 HTTPS 金丝雀验收，一次成功；经业务所有者于 2026-12-28 17:41 CST 明确确认将涵盖 PR `#981`–`#985` 的主干版本正式发布上线）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`4c2ab3f8f6155a8d5956a346818aa8e9911974c7` → `24331568baf5c4b4db225d8c7ed67c93d139d931`
- **前置门禁**：
  - 最终候选 `main` `24331568b` 全量 `CI` Run `#52262838145` **13/13 一次全绿**（含 `Detect changes`、`Quality gates`、`Build and smoke gates` 下的清单核验与 Playwright P0 浏览器冒烟、3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限 SQL 核验、Web/Shared-domain 与 4 路全量 API 单测、`Release gates`）及 `Secret Scan (Gitleaks)` Run `#52262838169`（`34s`）双绿通过；
  - `Build Release Bundle` Run `#52264407003`（`ubuntu-latest` / `linux/x64`，`3m11s`）官方脱机构建并完成离线 `prisma`、`sharp`、`PrismaClient`、`AppModule` 运行冒烟与 `SHA256SUMS` 全量校验。
- **数据库迁移基线**：**严格保持 `424` 零变更**（`git diff 4c2ab3f8f..24331568b -- services/api/prisma/` 为空，上线时 `424 migrations found / No pending migrations to apply`，5 份运行角色最小权限脚本与核验脚本全绿），因此本次发布属于 **100% 双向可逆（Two-way）零迁移升级**。
- **防泄密水印守恒**：`apps/web-admin/src/app/design-tokens.css` 与 `apps/web-admin/src/styles/print.css` 在 `4c2ab3f8f..24331568b` 区间零改动，全站及打印防泄密水印 **100% 原样保留**。
- **发布方式**：通过 GitHub Actions 官方工作流 `Build Release Bundle`（Run `#52264407003`）在 `ubuntu-latest`（`Node v22.24.0` / `pnpm 9.15.9` / `linux/x64`）脱机构建不可变发布包 `jiangkong-release-20261228T091801Z-24331568baf5.tar.gz`（`115,463,628` 字节，SHA256 `9a584fb1aa8436262af2bd165baa538250452e85caea55e960a013f7fdf79ae1`，`15,826` 份校验文件，剥离 `1,222` 份 `.d.ts`，含 `383` 份 `.gz` / `383` 份 `.br` 预压缩静态资源与 4 份 API 字体资产）；上传至 `jgzg-prod:/srv/jiangkong/.deploy-bundles/` 并复核 `sha256sum -c` 后，由 `/srv/jiangkong/releases/24331568baf5c4b4db225d8c7ed67c93d139d931/scripts/ops/deploy-production-server.sh --bundle` 在 `/srv/jiangkong/.deploy.lock` 排他锁下一次完成切换；生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**；上线验收完毕后已清空远端 `/srv/jiangkong/.deploy-bundles/` 与本地暂存包，零残留。

## 1. 涵盖的已合并 PR 清单（`4c2ab3f8f` 之后 5 次提交，PR `#981`–`#985`）

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#981` | `ad763442d` | 归档 `4c2ab3f8f` 生产上线验收回执并更新 `PROGRESS.md`。 |
| `#982` | `906149c47` | **全站移动端自审确认弹窗、安卓微信软键盘修复与审批状态机清零**：修复安卓微信 `resizes-content` 软键盘检测缺陷；全站行内审批引入统一自审确认弹窗、审批通过前置校验（Toast + 滚动定位 + 字段标红）、快捷审批意见与共享 IME 守卫；优化报销/采购/付款计划/合同/外签合同/付款/借款/项目费用等详情页移动端滚动、底部悬浮栏自动避让、追加资料默认折叠、跨单 `@loaded` 同步防串单与前端存档措辞；收紧 UI 门禁棘轮基线。 |
| `#983` | `f78d6dbde` | 恢复 `#982` 后的 2 处 AST 能力证明锚点（`ExternalContractDetailPage.vue`、`ProjectExpenseApprovalDetailPage.vue`）并同步 `web-api-wrappers.json` 与 `web-page-actions.json` 发布清单至 0 漂移 0 阻塞。 |
| `#984` | `5a37e4b83` | **收敛 P0 隐式状态机、过时财务归档自动失效与资料库/资金工作台精度**：为 `PaymentDetailReadModel` 显式暴露关联方代付/核定额调整标志与精准 `executionSteps`；付款退款/冲正及报销冲销时以纯 `UPDATE`（零 `DELETE`，兼容 `jiangkong_runtime` 最小权限）自动作废过时 `payment_finance_archive` 与 `__superseded` 归档记录并剔除项目打包 ZIP 中的已冲销凭证；资料库列表剔除零星采购审批单 PDF 与无权下载死提示；拉齐资金工作台合同/零星应付余额与撤销余额过滤；委托退回选项纳入 `in_progress` 审批轮次。 |
| `#985` | `24331568b` | **修复 `JgPartyPair` 紧凑模式长标签与名称重叠**：将 `.jg-party-pair--compact` 改为 CSS Grid 自适应对齐（`grid-template-columns: minmax(3.2em, max-content) minmax(0, 1fr)` + `.jg-party-pair__row { display: contents; }`），移除硬编码 `width: 3.2em` / `flex: 0 0 3.2em`，彻底根治手机端 `付款/承担方`、`收款/报销人`、`转出公司`、`付款公司` 等 4–6 字标签压字问题并补齐回归单测。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261228-174607.dump`（`15,665,319` 字节，SHA256 `16352d1d94c42b599deee40db2e4f5fb12803851202c11a49abbf1444886a1b8`，同目录含 `.sha256` 与 `.offsite.json`，已于 `2026-12-28T09:46:09Z` 上传至成都私有桶 `jiangkong-prod-db-backups-1438687719`，对象键 `database-backups/daily/2026/12/28/jiangkong-20261228-174607.dump`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.NM7MKnku/previous-runtime/{api,web-admin}`（上一版 `4c2ab3f8f`）
- **回滚边界说明（双向秒级可逆）**：本次上线**零数据库迁移（保持 `424`）**，如遇任何应用层异常，仅需停止 `jiangkong-api`、将 `/srv/jiangkong/.deploy-evidence.NM7MKnku/previous-runtime/{api,web-admin}` 原子切回并重启即可无损秒级回退至 `4c2ab3f8f`，无需还原数据库。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`24331568b`、`4c2ab3f8f`、`b998a7bc2`），自动清理更旧的 `7ec1e04e2`。

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，新版入口脚本 `/assets/index-DY48-raS.js` → `HTTP/2 200`（主样式 `/assets/index-jeAu352Q-r2.css`）
  - 自托管 Web 字体：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`（`font/woff2`、`33816` 字节、`public, max-age=31536000, immutable`）
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 137310`（`2026-12-28 17:46:20 CST` 启动），启动后 `journalctl -u jiangkong-api -p warning` 为 `-- No entries --`（`0` 告警）
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 linux x64`）；离线 Playwright Chromium 完好（`chromium-1248` `403M` + `chromium_headless_shell-1248` `273M` + `ffmpeg-1013` `5.1M`，合计 `681M`）；`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体（`inter-latin-digits-var.woff2`、`jg-serif-latin-bold.woff2`、`jg-serif-latin-regular.woff2`、`NotoSansSC-Regular.otf`）完好，宿主机 `fc-match` 精确命中 `NotoSansCJK-Bold.ttc` 与 `NotoSerifCJK-{Regular,Bold}.ttc`
- **PostgreSQL 只读核验**：`_prisma_migrations` 精确为 **`424`**（`20261225030000_project_owner_contract_trigger_and_takeover_guard`）
- **主机资源与收尾清理**：`uptime` 连续运行 `179 days`（负载 `1.48, 0.65, 0.24`），可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `40%`（剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地暂存发布包目录全部清理零残留。

## 4. 后续事项

- 在安卓微信与 iOS 真机重点复测手机端行内自审确认弹窗、软键盘弹出/收起与底部悬浮栏避让、报销/采购/合同/付款审批流以及 `JgPartyPair` 紧凑卡片长标签（`付款/承担方`、`收款/报销人`、`转出公司` 等）排版效果，并观察冲正/退款后的财务归档自动失效与资金工作台口径；
- 上份回执见 [2026-12-28-prod-4c2ab3f8f-whole-site-ux-accounting-and-two-round-audit-release-receipt.md](docs/progress/2026-12-28-prod-4c2ab3f8f-whole-site-ux-accounting-and-two-round-audit-release-receipt.md)。
