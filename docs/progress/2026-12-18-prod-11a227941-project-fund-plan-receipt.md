# 2026-12-18 生产全量上线（《项目资金计划表》阶段 0 + 阶段 1 核心闭环 MVP + 表外/对上合同 Excel 清单附件与金额输入修复）验收回执

- **上线时间**：2026-12-18 17:17 – 17:19 CST（UTC 2026-12-18 09:17 – 09:19，获业务所有者明确确认「确认上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`9b1a1989434bb62f6bff12c5cf14d1005b16f419` → `11a227941a2b9760758c6e313c7ba3a7355987c3`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：**`410` → `412`**（新增 2 条向后兼容迁移一次应用成功，`_prisma_migrations` 有效生效 `412` / 未解决异常失败 `0`，5 份运行时最小权限脚本全部通过）：
  - `20261218050000_allow_direct_and_affiliate_payment_remainder_withdrawal`（`#411`）
  - `20261218060000_project_fund_plan_core`（`#412`）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9`）容器执行 `scripts/release/package-release-bundle.mjs` 生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261218-11a227941a2b.tar.gz`（`120,757,179` 字节，SHA256 `6c5b24e1bd96fd13ed7b81e61239dd12fa850b3a5091d2ce2502a74bdad286f2`，`16,963` 份文件全部通过 `SHA256SUMS` 校验；上传核验后本地临时产物与远端 `.deploy-bundles/` 暂存已清理、容器 `--rm` 零残留），生产机全程 0 次 `pnpm install`，API/Web 安装清单核验 `0` 差异，1 分 20 秒一次成功。

## 1. 涵盖的已合并 PR 清单（自 `9b1a19894` 起，`main` 终态全量 CI `#50259163330` 与 Gitleaks `#50259163493` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#854` | `11a227941` | **《项目资金计划表》阶段 0 前置修复 + 阶段 1 核心闭环 MVP（迁移 `#411`/`#412`）**：修复表外已签结算排序取错最早一期缺陷，放开表内合同直付（`contract_due`）与全部表外（`affiliate`）一次性撤回未付余额（含待确认外部实付数据库硬拦）；新增单项目《项目资金计划表》（表内/表外同表分区不混算、严禁出纳建表、按角色三级余额脱敏与双口径测算、动态合并 5–7 岗并联审批每人签 1 次、确定性升序锁防超付、原生升级 4 个 Task16/分摊实付守卫函数、脱敏 A4 多页汇总审批单 PDF、批后表内直通出纳/公共现金实付、375px 手机 Tier A 审阅页与出纳端来源穿透标签） |
| 2 | `#852`/`#853` | `16cf270a4` | 同步 `web-page-actions.json` 全站清单行号 |
| 3 | `#851` | `922110b0e` | 修复回填编辑金额输入框去掉千分位逗号并兼容标准千分位输入 |
| 4 | `#850` | `e1eaf3d7a` | 新签表外/对上合同支持上传 Excel 清单与单价表附件 |
| 5 | `#849` | `86d620c12` | 上一版（`9b1a19894`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261218-171830.dump`（`14M`，已自动核验 `.sha256` 与 `.offsite.json` 异机落盘回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.rHjlDSTx/previous-runtime/{api,web-admin}`（上一版 `9b1a19894`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`11a227941`、`9b1a19894`、`5c50a1019`），自动清理更旧的 `06aaae56b`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-DBiMeezZ.js`（`200`），`Strict-Transport-Security`、`X-Frame-Options: DENY` 与 `Content-Security-Policy-Report-Only` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`/api/project-fund-plans`、`/api/project-fund-plans/create-capability`、`/api/finance-reports/counterparties`、`/api/fund-account-internal-bank` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 749970`（2026-12-18 17:18:43 CST 启动，Node `v22.24.0`），重启后 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `40%`（剩余 `35G`）
