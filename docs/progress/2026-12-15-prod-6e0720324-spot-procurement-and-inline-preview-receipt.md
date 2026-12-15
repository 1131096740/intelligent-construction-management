# 2026-12-15 生产全量上线（零星采购直付/手机端输入修复 + 暂付款/工作台优化 + 全站附件内联预览）验收回执

- **上线时间**：2026-12-15 14:52 – 14:53 CST（获业务所有者明确确认「确认发布」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`9a4c7ea6822929209ba799534f4c75dc00934ae1` → `6e0720324e8cf5ba1fee4b1f30b6bbb5656af35a`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：维持 **`398`**（本次 `0` 条新增迁移，`prisma migrate deploy` 确认 `No pending migrations to apply`，5 份运行时最小权限脚本全部复核通过）
- **发布方式**：因 GitHub Actions 产物存储节点（`productionresultssa4.blob.core.windows.net`）当日限速（Run `#49479840996` 已成功但拉取仅 ~16 KB/s），改在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0`）容器执行仓库同源打包脚本 `scripts/release/package-release-bundle.mjs`，生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261215-6e0720324e8c.tar.gz`（`117,924,988` 字节，SHA256 `a1a432caae38a13561c3a655260e51e80a8092de3d2bcf9c8c4556abac6b89de`，`16,602` 份文件全部通过 `SHA256SUMS` 校验，临时容器已即刻清理），生产机全程 0 次 `pnpm install`，`75s` 一次成功，10 份阶段/快照/安装清单核验 `0` 差异。

## 1. 涵盖的已合并 PR 清单（自 `9a4c7ea68` 起，`main` 终态全量 CI `#49475431309` 与 Gitleaks `#49475431317` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#812` | `6e0720324` | 修复零星材料采购审批后提交直付申请报 HTTP 400“提交内容格式不正确”（后端 DTO 补 `@IsOptional()` + 前端省略空字段）；修复 `ExpenseClaimLineEditor` 手机端卡片 `@change` 事件绑定导致手机端无法输入金额的问题；详情页 `direct_v2` 草稿编辑改用直付弹窗、保留银行账号快照并透出后端校验明细 |
| 2 | `#811` | `5f5eb1619` | 修复待补合同暂付款列表横向溢出导致发起按钮被隐藏的问题，并优化付款工作台合同下拉选择排序、搜索与空态提示 |
| 3 | `#809` / `#810` | `f05e8b8f7` / `412d539a4` | 全站审批与详情页附件升级支持页内内联展开预览（含 Word/Excel 后端 LibreOffice 转 PDF 缓存），并恢复私有文件下载能力处理器与发布清单同步 |
| 4 | `#808` | `0848e2df8` | 上一版（`9a4c7ea68`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261215-145307.dump`（发版脚本自动校验本地 dump、`.sha256` 与异机落盘回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.AUeGjkEn/previous-runtime/{api,web-admin}`（上一版 `9a4c7ea68`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`6e0720324`、`9a4c7ea68`、`e7a648ec6`），自动清理更旧的 `9c6e6f7f7`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-hOXbsom1.js`（`200`），`Content-Security-Policy-Report-Only`、`Strict-Transport-Security` 与 `X-Frame-Options: DENY` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`GET /api/spot-procurements`、`GET /api/expense-claims`、`GET /api/bank-fees` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 3837315`（2026-12-15 14:53:21 CST 启动，Node `v22.24.0`），重启后 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
