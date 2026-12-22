# 2026-12-22 生产上线验收回执（`d66934e82` · 全站「其他合同/直接付款合同」统一收口、施工企业生效日调早与审批单 PDF 权限加固）

- **上线时间**：2026-12-22 17:49:09 – 17:50:57 CST（总耗时 `108s`，含上传与备份迁移，一次成功；获业务所有者明确确认「确认上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`fa46bbfc23aea060d1573c743ca24a72948c2d75` → `d66934e8222220b3ab79575b790faaad9df1684d`
- **前置门禁**：`main` 全量 CI `#51021311399`（含 3 组 PostgreSQL 16 核心门禁、`jiangkong_runtime` 最小权限 SQL 校验、4 组 API 全量单测、Web 全量单测、Shared-domain 单测、全站发布清单与 P0 浏览器烟雾）及 Gitleaks `#51021311147` 双绿通过
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）；实机验证 `sharp` `0.35.5` Linux x64 原生模块加载正常（`SHARP_RUNTIME_OK 0.35.5`）
- **数据库迁移基线**：**`413` → `415`**（应用 2 项向后兼容迁移：`20261222010000_allow_backdating_construction_enterprise_effective_from` / PR `#892` 与 `20261222170000_other_contract_unification` / PR `#893`；5 份运行时最小权限脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9` / OpenSSL `3.0.22`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261222-d66934e82222.tar.gz`（`122,783,361` 字节，SHA256 `7f99a44715e209cb9a82c80271481cfce7a0accda46869ea7bff88af90f62333`，`17,199` 份文件全部通过 `SHA256SUMS` 校验；本地构建临时目录与远端 `.deploy-bundles/` 暂存包均已清理），生产机全程 `0` 次 `pnpm install`，全部安装清单核验 **`0` 差异**。

## 1. 涵盖的已合并 PR 清单

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#890` | `7e875eecf` | 记录 `fa46bbfc2` 生产上线验收回执。 |
| `#891` | `e32894594` | **审批单 PDF 与权限安全加固**：封堵审批单 PDF 越权绕过路径、敏感单据读权升级至 10 岗口径、补齐全站 PDF 预览诊断。 |
| `#892` | `627f8caaf` | **施工企业生效日向前调早（迁移 `#414`）**：支持在项目已绑定外部施工企业后向前调早生效日，解决早于原生效日的历史合同/业务补录卡点。 |
| `#893` | `d66934e82` | **全站「其他合同」与「直接付款合同」统一收口（迁移 `#415`）**：表内（新签、历史接管）与表外（新签用印、已签补录、历史接管）统一为 6 类业务合同选项（含「其他合同」走结算、「直接付款合同」不结算直付），对上统一为前 5 类（禁直付）并补齐对上已签补录 `contractType`；全面打通「其他合同」已签结算、累计结算付款、合同预付款、历史接管历史已结算及 `other_project_cost` 归类，并在数据库与后端双层封堵直付合同误进结算与其他合同误走完工确认双计成本；坚持零历史业务行改写与 `settlementMode` 优先平滑兼容。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261222-175029.dump`（SHA256 `622d7cd2bbb37484110c92738cc78578148a3b1f7bf5e4c7f1952970acd32c38`，本机与成都 COS 异机备份均已核验通过）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.EfW3emn2/previous-runtime/{api,web-admin}`（上一版 `fa46bbfc2`；迁移 `#414`/`#415` 均为向后兼容扩展，回滚应用代码安全兼容；如新版已产生新类型单据需彻底回退数据库，则按上线前全库快照整库还原）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`d66934e82`、`fa46bbfc2`、`c0cb082a6`），自动清理更旧的 `0866be26b`

## 3. 上线后实机验收证据

- **外网 HTTPS 金丝雀**：
  - `GET https://jgzg.site/` → `200`，新版入口脚本 `/assets/index-C-tFC1O7.js` → `200`
  - 响应头完好：`Strict-Transport-Security`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权防线：`/api/contracts`、`/api/finance-reports/counterparties`、`/api/fund-account-internal-bank` 均 `401`；`/.env` → `403`；同机 `/jxc/` → `200`
- **生产内部状态**：
  - 7 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 2186813`（`2026-12-22 17:50:46 CST` 启动），重启后 `0` 条 warning/error 日志
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5`）
  - 数据库迁移核验：已应用 **`415`** 项，最新为 `20261222170000_other_contract_unification`
  - 主机资源：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）

## 4. 后续事项

- 观察线上真实使用反馈（尤其是表内/表外/对上「其他合同」与「直接付款合同」新签、补录、历史接管、已签结算与累计结算付款，以及施工企业生效日调早与审批单 PDF 预览）；
- 继续推进《工程款对账单》整体排版优化及财务历史账收口（Batch 1B / Batch 2）；上份回执见 [2026-12-21-prod-fa46bbfc2-v2.6-wave-ad-release-receipt.md](2026-12-21-prod-fa46bbfc2-v2.6-wave-ad-release-receipt.md)。
