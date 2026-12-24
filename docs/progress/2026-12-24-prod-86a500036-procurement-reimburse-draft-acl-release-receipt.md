# 2026-12-24 生产上线验收回执（`86a500036` · 报销暂存死锁根治、迁移 `#420` 拍板 C 多选混用闭环、采购办结可选附件与全站草稿隐私收口）

- **上线时间**：2026-12-24 14:57:50 – 14:59:49 CST（总耗时 `119s`，含脱机包上传、上线前全库异机备、迁移 `#420` 与切流验收，一次成功；获业务所有者明确确认后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`b63762e53d71100a0a885a85716b04b618f172b2` → `86a5000365d01dc3065c0516e4c1066451f6e561`
- **前置门禁**：PR `#906` CI `#51527058679`（13/13）与 Gitleaks `#51527058668`（14/14 全绿）；合并进 `main` 后全量 CI `#51528676241`（13/13 全绿，含 3 组 PostgreSQL 16 核心门禁、`jiangkong_runtime` 最小权限 SQL 校验、`Quality gates`、4 组 API 全量单测、Web 全量单测、Shared-domain 单测、`Build and smoke gates` 与 `Release gates`）及 Gitleaks `#51528676098` 双绿通过
- **生产只读预检**：上线前在 `jgzg-prod` 执行 `BEGIN TRANSACTION READ ONLY` 预检全部通过：`applied_migrations = 419`、`ExpenseClaimProcurementLink` 同报销单重复活跃综合采购链接 `0` 行、重复活跃零星采购链接 `0` 行、超 20 单活跃链接报销单 `0` 行；两张新增办结附件表无命名冲突；3 项待更新触发器函数与非超级用户 `jiangkong_runtime` / `jiangkong_backup_reader` 均存在且完好
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）；实机验证 `sharp` `0.35.5` Linux x64 原生模块加载正常（`SHARP_RUNTIME_OK 0.35.5`）
- **数据库迁移基线**：**`419` → `420`**（应用向后兼容迁移 `#420` `20261224010000_procurement_multi_reimburse_and_close_attachments`，SHA256 `a779dddbc3fa2f3c0dec8c052db7cb001c3f483e03a3430b1328c0c27cad4da3`；5 份运行时最小权限授权与核验脚本全部通过）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9` / OpenSSL `3.0.x`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261224-86a5000365d0.tar.gz`（`124,409,973` 字节，SHA256 `14cfc8f78b7fcc7723addc875d99185a61c0fe4f60d67dd13c007dba7bf03bd2`，`17,228` 份文件全部通过 `SHA256SUMS` 校验，剥离 1,206 份 `.d.ts`，含 `369` 份 `.gz` / `369` 份 `.br` 预压缩静态资源；容器内完成离线 `prisma --version`、`sharp 0.35.5`、`PrismaClient` 与 `AppModule` 加载烟雾；本地构建临时目录、临时容器与远端 `.deploy-bundles/` 暂存包均已清理零残留），生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**。

## 1. 涵盖的已合并 PR 清单

| PR | 合并 SHA | 核心交付 |
| --- | --- | --- |
| `#905` | `cdd1c65b7` | 记录 `b63762e53` 生产上线验收回执。 |
| `#906` | `86a500036` | **报销暂存死锁根治、迁移 `#420` 多选混用闭环、采购办结可选附件与全站草稿隐私收口**：① `local-business-form.ts` 与 `ExpenseClaimCreatePage.vue` 按启动参数隔离 `scene` key 并同步墓碑 revision，彻底根治本机暂存死锁与 5xx 永久置灰，补齐双标签页冲突接管出口，修正工作台混入他人线下补录单与「先借备用金」`type=loan` 跳转参数；② 迁移 `#420` 放开旧单报销独占索引并更新 3 项数据库触发器，完成同单混用多笔直付+多笔报销及多选合并报销（单单 ≤20 张、去重、不混选综采零采）的 DB/服务闭环；③ 综合采购与零星采购统一「办结」单一终态（去除旧“归档”概念与 v2 风控「采购资料待归档」误报，列表统一绿色 `success`），办结支持 0–10 份可选私密附件上传与票据下载；④ 全站业务草稿收口为默认仅创建人/经办人可见并移除 `super_admin` 业务草稿豁免（保留普通合同/简易已签结算 `contract_director` 督办可见、综合部代填报销草稿提交前仅经办人可见/提交后实际报销人可见，以及 `FundMovement` POL-13C 财务写入岗三人分离跨人提交边界）；同步更新活文档、归零保护清单与全站发布清单。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261224-145923.dump`（`15,273,994` 字节，SHA256 `02387b3630788d7974e9fc425cfd10b805fd1300800b940b0a55fe9c98ffa14e`，成都 COS 对象 `database-backups/daily/2026/12/24/jiangkong-20261224-145923.dump`，上传时间 `2026-12-24T06:59:26Z`，本机与异机校验均通过）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.Ti3VxG4R/previous-runtime/{api,web-admin}`（上一版 `b63762e53`；迁移 `#420` 为向后兼容扩展，必要时可安全回滚应用代码；如需彻底回退数据库状态，则按上线前全库快照整库还原）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`86a500036`、`b63762e53`、`d66934e82`），自动清理更旧的 `fa46bbfc2`

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `200`，新版入口脚本 `/assets/index-CrwwZTDl.js` → `200`
  - 响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部状态**：
  - 7 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 2862391`（`2026-12-24 14:59:38 CST` 启动），启动后 `0` 条 warning/error 日志
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5`）
  - 数据库迁移与最小权限在线核验：已应用 **`420`** 项，最新为 `20261224010000_procurement_multi_reimburse_and_close_attachments`（完成于 `2026-12-24T06:59:28Z`）；`GeneralProcurementCloseAttachment` 与 `SpotProcurementCloseAttachment` 均严格满足 `jiangkong_runtime` 仅 `SELECT, INSERT`（`UPDATE=f, DELETE=f`）、`jiangkong_backup_reader` 仅 `SELECT`（`INSERT=f`）、`PUBLIC` 无权限（`SELECT=f`）；`ExpenseClaimProcurementLink` 新局部唯一索引（`ExpenseClaimProcurementLink_claim_active_gp_uniq` / `ExpenseClaimProcurementLink_claim_active_sp_uniq`）与 3 项触发器均已在线生效
  - 主机资源与清理：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `40%`（剩余 `35G`）；远端 `/srv/jiangkong/.deploy-bundles/` 与本地临时构建目录/容器均为 `0` 残留

## 4. 后续事项

- 观察线上真实使用反馈（尤其是多选采购合并报销、同张采购单混用多笔直付+多笔报销、采购办结上传 0–10 份可选附件与下载、以及全站草稿隐私隔离与代填报销边界）；
- 上份回执见 [2026-12-24-prod-b63762e53-draft-edit-withdraw-and-serial-release-receipt.md](docs/progress/2026-12-24-prod-b63762e53-draft-edit-withdraw-and-serial-release-receipt.md)。
