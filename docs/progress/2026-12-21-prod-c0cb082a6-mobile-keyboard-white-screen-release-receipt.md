# 2026-12-21 生产上线验收回执（`c0cb082a6` · 修复手机端审批填写原因弹软键盘白屏及弹窗/聚焦缺陷）

- **上线时间**：2026-12-21 14:56:20 – 14:57:46 CST（总耗时 `86s`，一次成功；获业务所有者明确确认「确认上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`0866be26b3295a046c022ddd2d53bb7fd27d8bd2` → `c0cb082a623abfc900928d87776615f4d9e84734`
- **前置门禁**：`main` 全量 CI `#50743946178`（含 3 组 PostgreSQL 16 核心门禁、全量 4 组 API 单测、Web 全量单测、Shared-domain 单测、全站发布清单与 P0 浏览器烟雾）、Gitleaks `#50743946352` 与 Weekly Production Dependency Audit `#50744510249` 三绿
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）；实机验证 `sharp` `0.35.5` Linux x64 原生模块加载正常（`SHARP_RUNTIME_OK 0.35.5`）
- **数据库迁移基线**：**保持 `412` 项有效迁移**（零新增数据库迁移，`prisma migrate deploy` 报告 `412 migrations found in prisma/migrations` / `No pending migrations to apply.`；5 份运行时最小权限脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261221-c0cb082a623a.tar.gz`（`122,094,350` 字节，`116M`，SHA256 `29c1bfbf1c71af6ad219be72a67291b986ae701d730ac78dc33565739944f3dc`，`17,000` 份文件全部通过 `SHA256SUMS` 校验；构建容器、本地临时目录与远端 `.deploy-bundles/` 暂存包均已清理），生产机全程 `0` 次 `pnpm install`，全部暂存/快照/安装清单核验 **`0` 差异**。

## 1. 涵盖的已合并 PR 清单（`#881`）

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#881` | `c0cb082a6` | 修复 P0 手机端审批填写原因弹软键盘全屏白屏（修正 `JgMobileStickyActionBar.vue` 与 `BatchSelectionActionBar.vue` `<style scoped>` 中 `:global(html[data-keyboard="open"])` 后接子选择器被 `@vue/compiler-sfc` 误编译为裸 `html[data-keyboard=open]{display:none}` 的根因）；为 `SensitiveActionDialog.vue` 补充 `attach="body"` 避免移动端全屏操作页内确认弹窗被遮挡；将 `PaymentDetailPage.vue`、`ContractDetailPage.vue` 手机快捷栏聚焦改为 `textarea.focus({ preventScroll: true })`；新增全站 `scoped-global-selector.regression.test.ts` 与 `SensitiveActionDialog` 回归单测。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261221-145719.dump`（`14M`，SHA256 `aa20f4fdbeb5198e45f4ec69493b8ec61dfa58b944e7f58d0773228564acc67d`，本机与成都 COS 异机备份均已核验通过）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.LFxMwMRg/previous-runtime/{api,web-admin}`（上一版 `0866be26b`；零新增数据库迁移，回滚零数据兼容风险）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`c0cb082a6`、`0866be26b`、`082491c21`），自动清理更旧的 `2d5c0ae8e`

## 3. 上线后实机验收证据

- **外网 HTTPS 金丝雀与线上 CSS 实测**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版入口脚本 `/assets/index-DeMEcvRz.js`（`200`），`Strict-Transport-Security`、`X-Frame-Options: DENY` 与 `Content-Security-Policy-Report-Only` 响应头完好
  - `GET https://jgzg.site/assets/JgMobileStickyActionBar-BqAU-0O7-r2.css` → 仅含 `html[data-keyboard=open] .jg-mobile-sticky-bar[data-v-6074f0a8],html[data-keyboard=open] .jg-mobile-sticky-bar__spacer[data-v-6074f0a8]{display:none}`（零裸 `html[data-keyboard=open]` 规则）
  - `GET https://jgzg.site/assets/BatchSelectionActionBar-Dp5DXBWQ-r2.css` → 仅含 `html[data-keyboard=open] .jg-batch-selection-bar[data-v-8042377e]{bottom:var(--jg-space-xs)}`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权防线：`GET /api/contracts`、`/api/finance-reports/counterparties`、`/api/fund-account-internal-bank` 均返回 `401`；`GET /.env` 返回 `403`；同机 `GET https://jgzg.site/jxc/` 返回 `200`
- **生产内部状态**：
  - 7 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 1784381`（`2026-12-21 14:57:34 CST` 启动），重启后 `0` 条 warning/error 日志
  - 后端图像压缩依赖 `sharp` `0.35.5` 在 `/srv/jiangkong/apps/api` 加载验收通过
  - 主机资源：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）

## 4. 后续事项

- 新开窗口用 `/grill-me` 专项打磨《工程款对账单》整体排版；
- 继续跟进财务历史账收口（Batch 1B / Batch 2）；上份回执见 [2026-12-21-prod-0866be26b-v2.6-stability-release-receipt.md](2026-12-21-prod-0866be26b-v2.6-stability-release-receipt.md)。
