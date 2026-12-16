# 2026-12-16 生产全量上线（我方公司自营总包全链路 + 业主结算收款一步登记 + 实付更正退款 + 全站大白话化）验收回执

- **上线时间**：2026-12-17 00:09 – 00:10 CST（UTC 2026-12-16 16:09 – 16:10，获业务所有者明确确认「确认。发布上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`06aaae56bb2ea7ed3c276965693dd2596cc5b3bd` → `5c50a10196719f53e36a4734d23afedf2f3a79bc`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：**`402` → `406`**（新增 4 条向后兼容迁移一次应用成功，`_prisma_migrations` 生效 `406` / 异常失败 `0`，`5` 份运行时最小权限脚本及权限验证全部通过）：
  - `20261216163000_affiliate_contract_fact_pending_void`
  - `20261216180000_owner_settlement_payment_1step_and_history`
  - `20261216190000_payment_execution_correction_rejection`
  - `20261216200000_self_operated_general_contractor`
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9`）容器执行仓库同源打包脚本 `scripts/release/package-release-bundle.mjs`，生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261216-5c50a1019671.tar.gz`（`119,777,454` 字节，SHA256 `e95ad6df6226f1df329da8a91f49c3b04ecfc5818b34bb04ff3e468d44789504`，`16,826` 份文件全部通过 `SHA256SUMS` 校验与离线 Prisma CLI / 运行时冒烟，上传并核验后已即刻以 `docker rm --force --volumes` 清理临时容器与本地暂存且 0 残留），生产机全程 0 次 `pnpm install`，10 份阶段/快照/安装清单核验 `0` 差异，1 分 23 秒一次成功。

## 1. 涵盖的已合并 PR 清单（自 `06aaae56b` 起，`main` 终态全量 CI `#49835201933` 与 Gitleaks `#49835201911` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#842` / `#843` / `#844` | `fe3ef134f` / `fd3999517` / `5c50a1019` | **我方公司自营总包项目模式（PR 1–3）**：新增 `Project.contractingMode` 与数据库级自营总包防火墙及历史项目精准回填（迁移 `#406`）；实现自营总包业主直收资金联动、业主主合同与总账闭环；完成全站精简界面、跨工作台适配与活规格文档同步 |
| 2 | `#841` | `7751e3425` | **已入账实付更正/退款与历史合同接管已付更正**：补齐实付执行后的更正/退款链路与历史合同接管已付更正能力（迁移 `#405`） |
| 3 | `#840` | `48bb49939` | **「业主结算与收款」一步登记与经营控制对照页**：支持业主结算与收款一步登记及历史口径兼容（迁移 `#404`） |
| 4 | `#837` / `#838` / `#839` | `7db8e3e7b` / `5e1203d2f` / `77b2f02d6` | **对上收款全链路与历史经营接管修复**：打通对上历史接管/V2 合同及结算到施工企业转我方收款全链路；修复待办直达、历史经营接管双专业确认/编辑交互并支持待确认表外合同事实追加留痕作废（迁移 `#403`）；同步页面动作清单行号 |
| 5 | `#836` | `e6143eb0d` | **全站台账大白话化与交互优化**：全站台账去英文与大白话化、原生一体横滚及统一「当前待办人」真实姓名展示 |
| 6 | `#835` | `135a997ac` | 上一版（`06aaae56b`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261217-001030.dump`（`13M`，发版脚本已自动核验本地 dump、`.sha256` 与 `.offsite.json` 异机落盘回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.yEefRyvZ/previous-runtime/{api,web-admin}`（上一版 `06aaae56b`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`5c50a1019`、`06aaae56b`、`6e0720324`），自动清理更旧的 `9a4c7ea68`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-DqqWWZvQ.js`（`200`），`Content-Security-Policy-Report-Only`、`Strict-Transport-Security` 与 `X-Frame-Options: DENY` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`GET /api/spot-procurements`、`GET /api/expense-claims`、`GET /api/outbound-loans`、`GET /api/bank-fees` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 140170`（2026-12-17 00:10:46 CST 启动，Node `v22.24.0`），重启后 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
- **只读数据库模式回填核验（`BEGIN TRANSACTION READ ONLY`）**：
  - 线上全部 7 个项目中，6 个既有外部施工企业项目（`JGXM-001`–`JGXM-006`）均准确回填为 `external_construction_enterprise`
  - `JGXM-007`（`水务局运维项目`）当前为 `unconfigured`（`aff_cnt=0` / `contract_cnt=0` / `fact_cnt=0`），未误标外部模式，所有者上线后可直接选择我方公司（云南署舜）绑定自营总包
