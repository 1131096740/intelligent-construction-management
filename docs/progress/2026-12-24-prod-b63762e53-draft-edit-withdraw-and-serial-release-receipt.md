# 2026-12-24 生产上线验收回执（`b63762e53` · 全站草稿编辑与首位同意前撤回回草稿、17 类串联审批与退回上一节点、对账单公文排版与全站缺陷收口）

- **上线时间**：2026-12-24 03:53:36 – 03:55:30 CST（总耗时 `114s`，含上传、备份、4 份迁移与切流校验，一次成功；获业务所有者明确授权持续推进至上线）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`d66934e8222220b3ab79575b790faaad9df1684d` → `b63762e53d71100a0a885a85716b04b618f172b2`
- **前置门禁**：`main` 全量 CI `#51416896692`（13/13 全绿，含 3 组 PostgreSQL 16 核心门禁、`jiangkong_runtime` 最小权限 SQL 校验、`Quality gates`、4 组 API 全量单测、Web 全量单测、Shared-domain 单测、`Build and smoke gates` 与 `Release gates`）及 Gitleaks `#51416896675` 双绿通过
- **生产只读预检**：上线前在 `jgzg-prod` 执行 `BEGIN TRANSACTION READ ONLY` 全量校验 **72/72 项全绿、0 行冲突**（涵盖 `#416`–`#419` 全部 64 项新增/更新 `CHECK` 约束共扫描 620 行存量业务数据 0 违规、3 项唯一索引 0 重复、`#416` `ContractTakeover` `pending_finance` 在途数据 `0/0`、以及 `#417`/`#418`/`#419` 全部 4 处 `pg_get_functiondef` 函数补丁锚点 4/4 精确匹配）
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）；实机验证 `sharp` `0.35.5` Linux x64 原生模块加载正常（`SHARP_RUNTIME_OK 0.35.5`）
- **数据库迁移基线**：**`415` → `419`**（应用 4 项向后兼容迁移：`#416` `20261223000000_contract_takeover_cashier_finance_split`、`#417` `20261223010000_serial_approval_triggers_alignment`、`#418` `20261223020000_wave2_draft_edit_and_withdraw_alignment`、`#419` `20261223030000_wave3_dual_track_and_independent_withdraw_draft`；5 份运行时最小权限授权与核验脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9` / OpenSSL `3.0.22`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261224-b63762e53d71.tar.gz`（`124,351,983` 字节，SHA256 `397decf497e156f871e0dd4f9c76da367f040c2e5866e563ef661f91896c9256`，`17,225` 份文件全部通过 `SHA256SUMS` 校验，剥离 1,205 份 `.d.ts`，含 `369` 份 `.gz` / `369` 份 `.br` 预压缩静态资源；容器内完成离线 `prisma --version`、`sharp 0.35.5`、`PrismaClient` 与 `AppModule` 加载烟雾；本地构建临时目录、临时容器与远端 `.deploy-bundles/` 暂存包均已清理），生产机全程 `0` 次 `pnpm install`，全部阶段与安装清单核验 **`0` 差异**。

## 1. 涵盖的已合并 PR 清单

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#894` | `02657bc94` | 记录 `d66934e82` 生产上线验收回执。 |
| `#895` | `0af92e991` | **《工程款对账单》重构**：全面重构对外公文排版、勾稽明细口径与所见即所得打印预览。 |
| `#896` | `cbf90dfd7` | **多维表格实时汇总修复**：多维表格输入即时汇总金额并消除直接提交竞态。 |
| `#897` | `cb9731105` | 同步多维表格修复后的全站页面动作行号清单。 |
| `#898` | `f2b6c215c` | **采购付款防重与归档修复**：排除采购草稿/无效付款复算、新增直付幂等防重并修复付款归档排序约束。 |
| `#899` | `6b8a45761` | **移动端布局全面修复**：修复移动端页面挤压与容器查询兼容兜底。 |
| `#900` | `54e1d099b` | **合同提审与全站报错收口**：修复新签合同免扫描件提审 400/409、表外归档选填报错、零星采购版本变更 400 及全站 API 报错黑盒收口。 |
| `#901` | `dbad35425` | **预览兼容与内存保护**：切换 `pdf.js` 兼容版与零拷贝直传，并将 Office 预览缓存改为有界内存 LRU。 |
| `#902` | `1abd58b76` | **全站 17 类串联审批与历史接管 4 步串联（迁移 `#416`、`#417`）**：统一 17 类审批为项目经理首位串联流并支持非首节点 `return_to_previous` 退回上一节点；历史合同接管拆分为出纳填报 → 财务总监复核 → 合约总监终审；侧栏待办红点按业务去重。 |
| `#903` | `7f38ba483` | **Wave 1–2 全站草稿全字段可编辑与首位同意前统一撤回（迁移 `#418`）**：所有主审批域支持草稿全字段二次编辑与首位审批人同意前随时撤回回草稿，保持既有已审/资金不可篡改红线。 |
| `#904` | `b63762e53` | **Wave 3 全站剩余 33 类复核/接力/双轨/台账收官（迁移 `#419`）**：全站剩余 33 类复核/接力/双轨/台账撤回回草稿、8 类资金暂存草稿支持与双向互抵编辑改对方，完成全站草稿编辑与撤回体系闭环。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261224-035506.dump`（`15,010,240` 字节，SHA256 `ed2cbb7410d7c16f4d1aa2ed3042234e713da20953180e97a13a70b0012591b2`，成都 COS 对象 `database-backups/daily/2026/12/24/jiangkong-20261224-035506.dump`，上传时间 `2026-12-23T19:55:09Z`，本机与异机校验均通过）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.0lZfdpgB/previous-runtime/{api,web-admin}`（上一版 `d66934e82`；迁移 `#416`–`#419` 均为向后兼容扩展且保留旧状态值兼容，必要时可安全回滚应用代码；如需彻底回退数据库状态，则按上线前全库快照整库还原）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`b63762e53`、`d66934e82`、`fa46bbfc2`），自动清理更旧的 `c0cb082a6`

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `200`，新版入口脚本 `/assets/index-DZ8RfL1n.js` → `200`
  - 响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/approval-progress` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部状态**：
  - 7 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 2694796`（`2026-12-24 03:55:19 CST` 启动），重启后 `0` 条 warning/error 日志
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5`）
  - 数据库迁移核验：已应用 **`419`** 项，最新为 `20261223030000_wave3_dual_track_and_independent_withdraw_draft`（`#416`–`#419` 均于 `2026-12-23T19:55:10Z` 成功应用）
  - 主机资源与清理：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地临时构建目录/容器均为 0 残留

## 4. 后续事项

- 观察线上真实使用反馈（尤其是全站草稿全字段可编辑、首位审批人同意前撤回回草稿、17 类串联审批与非首节点退回上一节点、历史合同接管 4 步串联及《工程款对账单》打印预览）；
- 上份回执见 [2026-12-22-prod-d66934e82-other-contract-and-acl-release-receipt.md](docs/progress/2026-12-22-prod-d66934e82-other-contract-and-acl-release-receipt.md)。
