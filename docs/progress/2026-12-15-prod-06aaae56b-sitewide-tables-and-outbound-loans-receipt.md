# 2026-12-15 生产全量上线（全站 28 目录清单表格统一重构 + 对外出借全链路 + 外部借款人暂支冲抵与审批修复）验收回执

- **上线时间**：2026-12-15 23:21 – 23:23 CST（获业务所有者明确确认「确认发布」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`6e0720324e8cf5ba1fee4b1f30b6bbb5656af35a` → `06aaae56bb2ea7ed3c276965693dd2596cc5b3bd`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：**`398` → `402`**（新增 4 条向后兼容迁移一次应用成功，`5` 份运行时最小权限脚本全部复核通过）：
  - `20261215150000_outbound_loan_core_and_repayment`
  - `20261215180000_expense_claim_external_applicant_phone_optional`
  - `20261215180000_outbound_loan_linkages_and_bilateral_offset`
  - `20261215190000_petty_cash_external_borrower`
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0`）容器执行仓库同源打包脚本 `scripts/release/package-release-bundle.mjs`，生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261215-06aaae56bb2e.tar.gz`（`120,360,852` 字节，SHA256 `1133d336fc40d9f95bee09d480efdc40ce28d88c802060d58701b8f897c65a91`，`16,787` 份文件全部通过 `SHA256SUMS` 校验，临时容器与本地暂存已即刻清理），生产机全程 0 次 `pnpm install`，10 份阶段/快照/安装清单核验 `0` 差异，1 分 42 秒一次成功。

## 1. 涵盖的已合并 PR 清单（自 `6e0720324` 起，`main` 终态全量 CI `#49566625126` 与 Gitleaks `#49566625191` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#826` / `#833` / `#834` | `201eb0756` / `5d80fa8cb` / `06aaae56b` | **全站 28 个业务与治理目录清单表格 3 批重构**：搭建统一 `<JgLedgerTable>` 底座（短列不折行、全名不省略、事由 3 行可展开、标准/全部展开切换、鼠标拖表头调宽、弹窗式列设置与恢复默认）；首页待办 12 列重构（收款人/相对方 + 经办人含代填副行 + 事由 + 合同分类 + 提交时间附停留，待办正序/已发起倒序）；审批中心全 4 Tab（含「我参与的」）表格化并打通原单直达；核心 8 大台账与资金/清分/争议/项目/资料库/委托/搜索/审计/主数据模板全量收口，同步修复 4 个线上真 Bug |
| 2 | `#819` / `#821` / `#828` / `#831` / `#832` | `b7b09b690` – `3e9138a4f` | **对外出借完整业务链（第 1–4 批）**：对外出借核心表与收款滚动台账、合同实付抵扣、坏账核销、双向互抵、统一借款总台账、全屏工作台与全链路 E2E 验收（含迁移 `#399`、`#401`） |
| 3 | `#824` / `#830` | `3c64163fe` / `73393aa20` | **外部人员报销与暂支备用金冲抵**：允许外部报销人免填手机号、规范明细日期与 400 校验透出，暂支备用金与线下已付补录支持非系统内借款人及报销自动冲抵（含迁移 `#400`、`#402`） |
| 4 | `#820` / `#822` / `#823` / `#825` / `#827` / `#829` | `9288d8d08` – `c5fc8d87b` | **零弹窗内联审批与全站修复**：统一零弹窗内联审批、报销新建一步传附件、内联 PDF 预览与零采付款附件授权、费用审批单 V7 PDF 与报销人/经办人/收款方口径、表外合同主体与通用 A5 经办人/归档单、历史经营接管附件展示、角色影响预览动态权限范围 |
| 5 | `#818` | `1d146d2fc` | 上一版（`6e0720324`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261215-232238.dump`（发版脚本自动校验本地 dump、`.sha256` 与异机落盘回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.RrRO8U3c/previous-runtime/{api,web-admin}`（上一版 `6e0720324`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`06aaae56b`、`6e0720324`、`9a4c7ea68`），自动清理更旧的 `e7a648ec6`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-Dyxpsy4X.js`（`200`），`Content-Security-Policy-Report-Only`、`Strict-Transport-Security` 与 `X-Frame-Options: DENY` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`GET /api/spot-procurements`、`GET /api/expense-claims`、`GET /api/outbound-loans`、`GET /api/bank-fees` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 3964985`（2026-12-15 23:22:55 CST 启动，Node `v22.24.0`），重启后 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
