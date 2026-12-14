# 2026-12-14 生产全量上线（资金域三大核心能力 + 统一待办/公司互转 V2）验收回执

- **上线时间**：2026-12-14 23:09 – 23:11 CST（获业务所有者明确确认「确认上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`e7a648ec62d142b873cd363a095b41f3296849aa` → `9a4c7ea6822929209ba799534f4c75dc00934ae1`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）
- **数据库迁移基线**：由 **`394`** 升级至 **`398`**（本次一次性平滑应用 `#395`–`#398` 共 4 份迁移，5 份运行时最小权限脚本全部复核通过）
  1. `20261214020000_upward_remittance_fund_account_linkage`（`#395`）
  2. `20261214150000_principal_repayment_backfill_and_rolling_ledger`（`#396`）
  3. `20261214170000_company_transfer_v2_fund_linkage`（`#397`）
  4. `20261214180000_company_bank_fee_accounting`（`#398`）
- **发布方式**：使用 GitHub Actions 脱机构建的不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-9a4c7ea68229.tar.gz`（Run `#49313699210`，`117,882,539` 字节，SHA256 `e778bbaba5c9fe8c390e4bdf6576c1118c519a138082cd351ab91c44b12e03e0`），全量 10 份阶段/快照/安装清单元数据核验 `0` 差异，生产机全程 0 次 `pnpm install`（`69s` 一次成功）。

## 1. 涵盖的已合并 PR 清单（自 `e7a648ec6` 起，`main` 终态全量 CI `#49307135004` 与 Gitleaks `#49307135011` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#794` / `#795` / `#799` / `#800` | `1e9ca2051` / `2409278f8` / `779863fd2` / `a8d3c86ce` | **Epic `#779`（`#780`–`#782`）**：迁移 `#395` 对上合同收款（转我方）取消 `pending_confirm` 改为一步直生效并同事务联动公司对公户余额与项目可用资金批次；原单直接更正（`OPS-09`）支持同公司净差额/换公司双锁回退再入账/跨余额核对预警与财务主管显式仅改业务账护栏；会计收口全量只读并补齐综合部主管付下游能力；资金明细账全面升级为后端 `exceljs` 标准 Excel（`.xlsx`）导出底座 |
| 2 | `#797` / `#802` / `#804` | `4a9ae1d12` / `6e46bf50d` / `cb2d77d93` | **Epic `#783`（`#784`–`#786`）**：迁移 `#396` 垫资/借款全额录借入 + 出资方跨项目滚动抵扣引擎（含超还留挂与顺延重算）、已归还本金全屏补录工作页（支持系统账户三态防错、非系统外部历史渠道与原出资方指定第三方代收）、待归还本金按出资方汇总视图、明细账/Excel 映射与首页/资金页待办聚合 |
| 3 | `#805` / `#806` / `#807` | `830cd2e2d` / `24f5ff86b` / `9a4c7ea68` | **Epic `#787`（`#788`–`#790`）**：迁移 `#398` 公司对公户「银行手续费与独立银行扣费」记账能力（严格封死公共现金、归属公司日常财务费用不摊入项目成本）、5 条对公出款链路（合同实付、统一资金办理含批量/借支/零采、公转现与公司互转 V2、本金归还、线下已付补录）随单手续费集成、独立登记全屏页、来源批次自动扣减与折叠微调、明细账单独成行与 Excel 导出 |
| 4 | `#798` / `#796` / `#801` / `#803` | `c520d91f3` / `f5de0bcd5` / `2ee874051` / `42c5654be` | 同期合入的统一待办红点/全量把关审批/高频短信提醒/费用 6 标签拆分（`#798`）、迁移 `#397` 公司间互转 V2 联动资金账户与全站 6 类实付权限及待办收口（`#796`）、Gitleaks 推送扫描限定 `HEAD` 修复（`#801`）与 `.gitleaksignore` 同步（`#803`） |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261214-231025.dump`（由发版脚本自动校验本地 dump、`.sha256` 与异机落盘回执 `.offsite.json`）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.6y7n7aVP/previous-runtime/{api,web-admin}`（上一版 `e7a648ec6`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`9a4c7ea68`、`e7a648ec6`、`9c6e6f7f7`），自动清理更旧的 `2a6f44dd6`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-Di23L1wI.js`（`200`），`Content-Security-Policy-Report-Only`、`Strict-Transport-Security` 与 `X-Frame-Options: DENY` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`GET /api/bank-fees`、`GET /api/principal-repayment-backfills`、`GET /api/fund-account-ledger/export.xlsx` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 3601046`（2026-12-14 23:10:39 CST 启动，Node `v22.24.0`），重启后近 5 分钟 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
