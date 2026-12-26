# 2026-12-26 生产上线验收回执（`b998a7bc2` · 全站 Wave 0–4A 排版与权威岗位词典、降依赖原生重构与迁移 `#422`–`#424`）

- **上线时间**：2026-12-26 23:46:53 – 23:48:16 CST（总耗时 `83s`，含上线前全库本机+异机加密备、迁移 `#422`–`#424`、5 份最小权限校验与切流金丝雀验收，一次成功；获业务所有者在知晓停服窗口与 `#424` 回滚边界后明确拍板确认 **`A`** 执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`7ec1e04e212950b595cfddcb012d4be4c567116c` → `b998a7bc2eba3568da841ac3177f820b6b261468`
- **前置门禁**：PR `#956` 合入 `main` 后全量 `CI` Run `#51967926672`（13/13 一次全绿，含 3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限校验、全量 API/Web/Shared-domain 单测、Playwright P0 冒烟与 Release 门禁）及 `Gitleaks` Run `#51967926477` 双绿通过
- **生产只读预检**：上线前在 `jgzg-prod` 执行 100% 严格 `BEGIN TRANSACTION READ ONLY` 预检，提前暴露并经 PR `#956` 在发版前彻底根治两项实机风险：① 生产库 `pg_default_acl` 默认授予 `jiangkong_runtime` `arwd`，在迁移 `#423` 中补齐 `REVOKE DELETE, TRUNCATE` 避免上线中断；② 实机确认 `jgzg-prod` 已自带 `fonts-noto-cjk` 与 `fonts-noto-cjk-extra` 真粗体与真宋体，通过将 `DEFAULT_CJK_FONT_STACK` / `PDF_FOOTER_SYSTEM_FONT_STACK` 中 `"Noto Sans CJK SC"` 调至 `"Noto Sans SC"` 之前直接激活真粗体与真宋体，实现零宿主机额外拷字与 `0 MB` 发布包增重
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）；实机验证 `sharp` `0.35.5` Linux x64 原生模块加载正常（`SHARP_RUNTIME_OK 0.35.5 linux x64`）；宿主机离线 Chromium（`/home/ubuntu/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`，288M）完好未触碰，移除 `playwright-core` 后的新零依赖原生 CDP 客户端无缝命中
- **数据库迁移基线**：**`421` → `424`**（连续应用 3 份迁移并完成 5 份运行时最小权限授权与核验脚本，全部一次通过）：
  - `#422` `20261225010000_auth_security_markers_and_sms_delivery_status`（SHA256 `edd9a54ce536f07a055433468cb1773ee5c03eb3cc0f2f30d3b6ff9b16bd8e7c`，完成于 `2026-12-26T15:47:53.962708Z`）
  - `#423` `20261225020000_explicit_status_machines_for_auditlog_backed_models`（SHA256 `e18c65de27acef25bb11bb0ffd7e767b01ee7014ce746f12d2cfb927ab189ccd`，完成于 `2026-12-26T15:47:54.032951Z`）
  - `#424` `20261225030000_project_owner_contract_trigger_and_takeover_guard`（SHA256 `3dd9e39265aa39245c83ada1f981b237b262892cb7fd48e4cdbef6b6dd96256f`，完成于 `2026-12-26T15:47:54.050299Z`）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9` / OpenSSL `3.0.22`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261226-b998a7bc2eba.tar.gz`（`114,946,975` 字节，较上版减重 `9.6 MB`，SHA256 `16007d635f1f427bb32fa68ad7845003e902dfebc8c522d192dfcad1e39e34db`，`15,784` 份文件全部通过 `SHA256SUMS` 校验，剥离 1,219 份 `.d.ts`，含 `370` 份 `.gz` / `370` 份 `.br` 预压缩静态资源；容器内完成离线 `prisma 5.22.0`、`sharp 0.35.5`、`PrismaClient` 与 `AppModule` 烟雾，核验 Web 自托管字体 `inter-latin-digits-var-B2P2UFkn-r2.woff2`、`api/assets/fonts/` 4 份字体、`424` 份迁移与全部最小权限 SQL 完整；一次性构建容器 `jk-release-build-b998a7bc2`、本地暂存目录与远端 `/srv/jiangkong/.deploy-bundles/` 均已清理零残留），生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**。

## 1. 涵盖的已合并 PR 清单（`7ec1e04e2` 之后 34 次提交，PR `#914`–`#956`）

| PR 范围 | 代表合并 SHA | 核心交付 |
| --- | --- | --- |
| `#914` | `bee3e8e83` | 记录 `7ec1e04e2` 生产上线验收回执。 |
| `#921`–`#928` | `a32f86e94`、`540d70932`、`4d718b559`、`94aa9eb38` 等 | 全站 30 路巡检整改（消除红框提示、统一 22 岗词典、去开发黑话）、第一批隐式状态机止血、连续审批全站升级与审批链路 P0/P1 修复、对上合同隔离防线统一、资金计划串口与付款工作台历史已付清置灰及全站发布清单对齐。 |
| `#925`、`#930`、`#931`、`#932`、`#936`、`#938` | `1a108ff98`、`e6f5ab353`、`847fb9289`、`ed5ac13fa`、`f1f0850ad` | **第一/二梯队依赖瘦身与原生化重构**：移除 11 个直接依赖与 164 个锁文件包；以零依赖原生 CDP 客户端替代 `playwright-core`；以纯 TS OTF/CFF 矢量覆盖层 + 离线 Chromium 彻底移除 `pdfkit`；自研旗舰级 Vue 3 + TDesign 原生多维业务表格替代 `@revolist/vue3-datagrid`；完成三轮实测 P0/P1 修复（中文 IME/粘贴/撤回、PDF 旋转页签名水印、Safari 二维码扫码）与 PFQ CI 稳定性加固。 |
| `#933`–`#934` | `e5c920fd6`、`cbe91c7eb` | 全站手机端弹窗遮挡根治、高频体验修复、宽表移动化、防遮挡门禁及页面动作清单同步。 |
| `#929`、`#937`、`#939`、`#940` | `adffd573f`、`f3c16aeed`、`680a38d93`、`3baabcbfe` | **显式状态机治理与迁移 `#422`–`#424`**：① 迁移 `#422` 物理隔离 `AuthSecurityMarker` 与限流表并引入 `SmsChallenge.deliveryStatus` 显式投递状态；② 迁移 `#423` 将 `FundMovement`、`CompanyHistoryExpenseBatch`、`PublicCashHandover`、`ProjectCloseDecisionSubmission` 4 表收敛为持久化显式状态机；③ 迁移 `#424` 修复 `activateProjectOperatingLedger()` 对上业主合同状态条件、补齐 `Project_takeover_completed_date_check` 并推进封缄上行归档闭包校验指纹，同步完成六态复核显式状态机收敛与死代码清理；④ 跨端共享状态机合同、历史词汇读兼容与前端草稿/恢复收敛。 |
| `#941`–`#942`、`#944`–`#955` | `0ed5d3c95`、`300975a8f`、`862dfbdd4`、`4d1160e36`、`1deb64da3`、`8331df5e9`、`7d4497c88`、`7fe00e6fa`、`ea2ac69e1`、`1fd919391`、`08baa6760`、`db6cf5d6b`、`fc1e4595b`、`c3e0419aa` | **Wave 0–4A 全部 14 个全站排版、金额输入收敛与权威岗位词典 PR**：Wave 0 打印水印/算账日期/移动端止血及合同正文 PDF ToUnicode CMap 归一化；Wave 1A/1B 自托管 33 KB 轻量西文数字字体（`inter-latin-digits-var.woff2`）、光学排版底座、8 条自动化排版门禁与通用组件数字对齐；Wave 2A–2F 与 Wave 3A–3B 全站统一权威岗位词典、财务报表降噪与 BigInt 无损化、内部银行/对账单精修、统一录入引擎改造、全站可编辑金额框全量收敛至 `JgMoneyInput`、移动端 4 套业务卡片收敛至 `JgMobileRecordCard`；Wave 4A1/4A2 轻量开源 PDF 字体底座（4 份字体资产）、共享 V3 凭证样式、A4 审批分页防断框、合同正文 HTML PDF 精修、编辑器对齐、Excel 跨平台字体与新附件 DOCX 字体声明。 |
| `#956` | `b998a7bc2` | **上线前真库预检修复**：在迁移 `#423` 为 `PublicCashHandover` 与 `ProjectCloseDecisionSubmission` 补齐 `REVOKE DELETE, TRUNCATE`（兼容生产库 `pg_default_acl` 默认 `arwd`）；并将后端 PDF 无衬线字体栈中 `"Noto Sans CJK SC"` 置于 `"Noto Sans SC"` 之前，直接激活 `jgzg-prod` 系统已自带的真粗体与真宋体（免宿主机额外拷字）。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261226-234750.dump`（`15,495,115` 字节，SHA256 `ebdaec57a3bca8db4286db98415aaea4efdf4042e77df3d11f50e5f0521d2a02`，成都 COS 对象 `database-backups/daily/2026/12/26/jiangkong-20261226-234750.dump`，校验对象 `jiangkong-20261226-234750.dump.sha256`，上传时间 `2026-12-26T15:47:52Z`，本机与异机校验均通过）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.sBaf0GhI/previous-runtime/{api,web-admin}`（上一版 `7ec1e04e2`）
- **回滚边界说明（重要）**：迁移 `#424` 已同步推进数据库封缄上行归档闭包校验函数 SHA-256 白名单指纹；旧版 `7ec1e04e2` 应用代码的校验白名单不含 `#424` 新指纹，因此若需彻底回退至 `7ec1e04e2`，**不得仅回滚应用目录，须同步使用上方上线前全库备份 `jiangkong-20261226-234750.dump` 执行整库还原**。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`b998a7bc2`、`7ec1e04e2`、`86a500036`），自动清理更旧的 `b63762e53`

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `200`，新版入口脚本 `/assets/index-CAV9VhXS.js` → `200`
  - **新自托管 Web 字体实测**：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`，`content-type: font/woff2`，`content-length: 33816`，`cache-control: public, max-age=31536000, immutable`
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`（含 `font-src 'self' data:`）
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 3707700`（`2026-12-26 23:48:06 CST` 启动），上线启动后 `0` 条 warning/error 日志
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 linux x64`）；`/home/ubuntu/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`（288M）完好无损
  - **字体与 PDF 资产**：`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体文件完好（`inter-latin-digits-var.woff2` 33,816B、`jg-serif-latin-regular.woff2` 16,732B、`jg-serif-latin-bold.woff2` 15,860B、`NotoSansSC-Regular.otf` 8,331,336B）；`/usr/local/share/fonts/jiangkong/` 零额外增删；宿主机 `fc-match` 精确命中：
    - `fc-match "Noto Sans CJK SC:weight=bold"` → `NotoSansCJK-Bold.ttc: "Noto Sans CJK SC" "Bold"`
    - `fc-match "Noto Serif CJK SC"` → `NotoSerifCJK-Regular.ttc: "Noto Serif CJK SC" "Regular"`
    - `fc-match "Noto Serif CJK SC:weight=bold"` → `NotoSerifCJK-Bold.ttc: "Noto Serif CJK SC" "Bold"`
- **PostgreSQL 严格只读事务（`BEGIN TRANSACTION READ ONLY`）在线核验**：
  - `_prisma_migrations` 精确为 **`424`** 项，最新为 `20261225030000_project_owner_contract_trigger_and_takeover_guard`
  - `AuthSecurityMarker` 表在线生效（已幂等回填 `6` 行既有未过期安全标记），`jiangkong_runtime` 仅 `SELECT, INSERT, UPDATE`（`DELETE=f, TRUNCATE=f`），`jiangkong_backup_reader` 仅 `SELECT`（`INSERT=f`），`PUBLIC` 无权限（`SELECT=f`）
  - `SmsChallenge.deliveryStatus` 列在线生效（存量 `6/6` 行全部为 `'delivered'`）
  - `PublicCashHandover` 与 `ProjectCloseDecisionSubmission` 对 `jiangkong_runtime` 严格满足 `SELECT=t, INSERT=t, UPDATE=f, DELETE=f, TRUNCATE=f`（`jiangkong_backup_reader` 仅 `SELECT`，`PUBLIC` 无权限）；`FundMovement` 与 `CompanyHistoryExpenseBatch`（存量 `4/4` 行回填为 `'activated'`）显式状态机生效；5 份最小权限授权与核验脚本全部通过
  - `Project_takeover_completed_date_check` 硬约束与更新后的 `activateProjectOperatingLedger()` / 封缄上行归档闭包校验链在线生效
- **主机资源与收尾清理**：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `40%`（剩余 `35G`）；本地临时构建目录、一次性 Docker 构建容器 `jk-release-build-b998a7bc2`（卷数不变 `0` 泄漏）与远端 `/srv/jiangkong/.deploy-bundles/` 暂存包全部清空零残留。

## 4. 后续事项

- 观察线上真实使用反馈（尤其是 Web 自托管数字/金额排版与全站 `JgMoneyInput` 输入手感、审批单/对账单/凭证单/合同正文 PDF 的真粗体与真宋体导出效果、以及自研原生多维业务表格与手机端弹窗适配）；
- 适时抽查每日 07:30 对账巡检中已有的 2 条非资金待办通知死信（`outbox_dead_letters = 2`）；
- 上份回执见 [2026-12-24-prod-7ec1e04e2-money-reconciliation-and-migration-421-release-receipt.md](docs/progress/2026-12-24-prod-7ec1e04e2-money-reconciliation-and-migration-421-release-receipt.md)。
