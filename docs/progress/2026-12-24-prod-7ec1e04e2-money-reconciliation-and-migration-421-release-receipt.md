# 2026-12-24 生产上线验收回执（`7ec1e04e2` · 全站金额口径对齐、P0/P1 算账修复与迁移 `#421` 收票登记+已签结算质保金扣款）

- **上线时间**：2026-12-24 22:26:25 – 22:27:48 CST（总耗时 `83s`，含上线前全库异机备、迁移 `#421` 与切流验收，一次成功；获业务所有者明确确认后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`86a5000365d01dc3065c0516e4c1066451f6e561` → `7ec1e04e212950b595cfddcb012d4be4c567116c`
- **前置门禁**：PR `#913` CI 14/14 一次全绿；合并进 `main` 后全量 CI `#51598130977`（13/13 全绿，耗时 `7m43s`，含 3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限 SQL 校验、`Quality gates`、4 路 API 全量单测、Web 全量单测、Shared-domain 单测、`Build and smoke gates` 含 Playwright P0 冒烟与 `Release gates`）及 Gitleaks `#51598130969` 双绿通过
- **生产只读预检**：上线前在 `jgzg-prod` 执行 `BEGIN TRANSACTION READ ONLY` 预检全部通过：`applied_migrations = 420`（最新 `20261224010000_procurement_multi_reimburse_and_close_attachments`）、`ContractInvoiceReceipt` 与 `jg_save_signed_settlement_draft_v2` 均无命名冲突、`jiangkong_runtime` 与 `jiangkong_backup_reader` 非超级用户完好、`SignedContractSettlement` `0` 行、`ContractTakeover` `125` 行
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）；实机验证 `sharp` `0.35.5` Linux x64 原生模块加载正常（`SHARP_RUNTIME_OK 0.35.5`）
- **数据库迁移基线**：**`420` → `421`**（应用向后兼容迁移 `#421` `20261224020000_wave2_invoice_receipt_and_signed_settlement_retention`，SHA256 `f9fe00fb0a949eeafcdb0ad645f4037d8a08ce61f6f35ac675d80e77e92792c3`；5 份运行时最小权限授权与核验脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9` / OpenSSL `3.0.22`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261224-7ec1e04e2129.tar.gz`（`124,595,460` 字节，SHA256 `92d3b18705c49d6ba1effcc5a2077a33da1ae45070b5fd75eeb3b792602fe32b`，`17,229` 份文件全部通过 `SHA256SUMS` 校验，剥离 1,211 份 `.d.ts`，含 `366` 份 `.gz` / `366` 份 `.br` 预压缩静态资源；容器内完成离线 `prisma 5.22.0`、`sharp 0.35.5`、`PrismaClient` 与 `AppModule` 加载烟雾；本地构建临时目录、临时容器 `jk-release-build-7ec1e04e2` 与远端 `.deploy-bundles/` 暂存包均已清理零残留），生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**。

## 1. 涵盖的已合并 PR 清单

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#907` | `279d2a42f` | 记录 `86a500036` 生产上线验收回执。 |
| `#908` | `86a561e4b` | 修复 TDesign 筛选与操作栏控件重叠并加固全站筛选布局。 |
| `#909`–`#910` | `a2e4f43df`、`925f24ea2` | 放开合同付款申请 8 岗位并同步字段校验权限与页面动作清单。 |
| `#911` | `1c0be3f72` | 统一采购、付款、报销与资金核验全站企业正式术语文案。 |
| `#912` | `e625048e8` | 财务口径对齐、付款/结算详情页重构与全站审批流程止血（`return_to_previous` 等）。 |
| `#913` | `7ec1e04e2` | **全站金额口径对齐、P0/P1 算账修复与迁移 `#421`（所有者 4 项决策落地）**：① 报表 Tab1 移除重复「应付款总额」卡片并在「应付未付合计」显式标明 `= 累计结算 − 质保金扣留 − 累计已付`；② 迁移 `#421` 新增 `ContractInvoiceReceipt`（不可变触发器 + 最小权限）与 `ContractTakeover.historicalInvoicedCents`，打通合同收票登记/红冲/作废与期初已收票补录并接入 Tab1/Tab3/对账单，修复红字发票正数错加；③ 迁移 `#421` 为 `SignedContractSettlement` 新增向后兼容 7 列与 `jg_save_signed_settlement_draft_v2`（老已确认行零 `UPDATE`），质保金扣留与扣款正式落库并接入经营账、付款上限、资金计划、合同详情、Tab1 与对账单（含历史接管期初质保金）；④ 报表 Tab1 将已转挂暂付款计入合同已付并单列未转挂暂付款余额与未付零星/综合采购，原「零星采购余额」更名为「供应商多付预存余额」并扣减占用额；⑤ 系统修复切串联后 `direct_v2` 零采直付漏写经营成本、迁移 `#420` 合并报销展示与导出、报销公共现金冲销与重放、历史接管期初已付语义与项目下钻、暂付款转挂收款方同源校验、资金计划容量穿透、抵扣冲销错扣公司垫资、Tab2 业主已收款/V2 `cashCeiling`/坏账导出 409、Tab3 公司间垫资/原债更正、Tab4 批次报销双算与空办结虚增、`/资金流水` 余额开窗与实付更正同步、借款明细「原借入/原垫资」恒显 0 及 JS 浮点精度等全站 P0/P1 缺陷。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261224-222720.dump`（`15,330,635` 字节，SHA256 `a78bf97ce6bd71e9e195f8c8dea0d9d439612581b04e61a12623701da86d5bf1`，成都 COS 对象 `database-backups/daily/2026/12/24/jiangkong-20261224-222720.dump`，上传时间 `2026-12-24T14:27:23Z`，本机与异机校验均通过）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.g2nRCzLw/previous-runtime/{api,web-admin}`（上一版 `86a500036`；迁移 `#421` 为向后兼容扩展并保留旧 `v1` 存储函数，必要时可安全回滚应用代码；如需彻底回退数据库状态，则按上线前全库快照整库还原）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`7ec1e04e2`、`86a500036`、`b63762e53`），自动清理更旧的 `d66934e82`

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `200`，新版入口脚本 `/assets/index-COoAAa-2.js` → `200`
  - 响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部状态**：
  - 7 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 2974397`（`2026-12-24 22:27:37 CST` 启动），启动后 `0` 条 warning/error 日志
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5`）
  - 数据库迁移与最小权限在线核验：已应用 **`421`** 项，最新为 `20261224020000_wave2_invoice_receipt_and_signed_settlement_retention`（完成于 `2026-12-24T14:27:24Z`）；`ContractInvoiceReceipt` 严格满足 `jiangkong_runtime` 仅 `SELECT, INSERT, UPDATE`（`DELETE=f`）、`jiangkong_backup_reader` 仅 `SELECT`（`INSERT=f`）、`PUBLIC` 无权限（`SELECT=f`）；`jg_save_signed_settlement_draft_v2` 严格满足 `jiangkong_runtime` `EXECUTE=t`、`PUBLIC` `EXECUTE=f`；`SignedContractSettlement` 7 列与 `ContractTakeover.historicalInvoicedCents` 均在线生效
  - 主机资源与清理：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `40%`（剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地临时构建目录/容器均为 `0` 残留

## 4. 后续事项

- 观察线上真实使用反馈（尤其是财务报表中心 Tab1–Tab4 新口径核对、合同详情页收票登记与期初已收票补录、已签合同结算质保金扣留与扣款落库，以及 PR `#912` 付款/结算详情重构与审批退回上一节点体验）；
- 上份回执见 [2026-12-24-prod-86a500036-procurement-reimburse-draft-acl-release-receipt.md](docs/progress/2026-12-24-prod-86a500036-procurement-reimburse-draft-acl-release-receipt.md)。
