# 2026-12-18 生产全量上线（财务与资金体系三期连贯改造：P0 算账修平 + 项目内部银行与公共现金免勾选 + 老板四大决策总表）验收回执

- **上线时间**：2026-12-18 12:40 – 12:42 CST（UTC 2026-12-18 04:40 – 04:42，获业务所有者明确确认「确认上线」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`5c50a10196719f53e36a4734d23afedf2f3a79bc` → `9b1a1989434bb62f6bff12c5cf14d1005b16f419`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更，主机 `/usr/bin/soffice` 已就绪）
- **数据库迁移基线**：**`406` → `410`**（新增 4 条向后兼容迁移一次应用成功，`_prisma_migrations` 有效生效 `410` / 未解决异常失败 `0`，`5` 份运行时最小权限脚本及权限验证全部通过）：
  - `20261218010000_phase1_ledger_balance_hardening`（`#407`）
  - `20261218020000_phase2_auto_pool_cross_project`（`#408`）
  - `20261218030000_phase2_legacy_debt_offset_and_pool_receipt`（`#409`）
  - `20261218040000_phase3_principal_return_and_expense_reversal`（`#410`）
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9`）容器执行 `scripts/release/package-release-bundle.mjs`，生成脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261218-9b1a1989434b.tar.gz`（`120,485,138` 字节，SHA256 `51d4d7e705d87d1313666cf69d6c16671d961c050db50cb0c9b3de0cf171e850`，`16,913` 份文件全部通过 `SHA256SUMS` 校验；上传核验后本地临时产物与远端 `/tmp/` 暂存已清理、容器 `--rm` 零残留），生产机全程 0 次 `pnpm install`，10 份阶段/快照/安装清单核验 `0` 差异，1 分 20 秒一次成功。

## 1. 涵盖的已合并 PR 清单（自 `5c50a1019` 起，`main` 终态全量 CI `#50154205495` 与 Gitleaks `#50154205576` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#848` | `9b1a19894` | **第三期（老板四大财务决策总表、财务导航瘦身与冲销闭环，迁移 `#410`）**：新增 `/财务报表中心`（供应商全局对账总账、多项目一屏经营盈亏与现金流对比、三家公司主体分账与法人间 3×3 往来矩阵、公司日常管理与财务费用总表，均含 `.xlsx` 导出）；财务侧 10 入口收拢为 5 大清晰主域并将旧资金移动工作台降为只读历史归档；补齐正式本金归还与常规报销实付密码确认冲销闭环 |
| 2 | `#847` | `ea06e894b` | **第二期（集团资金池内部银行、公共现金自动扣减与老项目三通道，迁移 `#408`/`#409`）**：全站出款落地公共现金合并余额免手工勾选与自动分配来源批次、同账户跨项目放行（严守跨法人公司代付往来红线）；新增 `/资金账户/内部银行总表`（含自动冲抵与 `.xlsx` 导出）；新增历史/已生效合同「冲抵系统外老项目旧欠核销」（财务主管复核生效）、「系统外老项目回款 / 公司统筹资金入账」与「多项目混池现金回流（不绑单一项目）」 |
| 3 | `#846` | `64e7ff4b6` | **第一期（财务与资金核心 P0/P1 缺陷闭环修复，迁移 `#407`）**：修平资金明细账与 `.xlsx` 导出期初合同实付重复扣减及混合抵扣全额扣减；修复合同退款/更正篡改 `asOfDate` 与误动期初实付实时余额；补齐合同实付动态三态防错与待补合同暂付款接入资金账户；《工程款对账单》补齐实付更正；打通跨公司借款抵扣欠条 5 处读取归还、借入冲销防穿底双向互抵及退款更正联动垫资代付；修平经营总账 5 处算账失真、解除 200 行批次上限死锁与 $O(N^2)$ 性能瓶颈 |
| 4 | `#845` | `23a12970b` | 上一版（`5c50a1019`）生产上线回执与 `PROGRESS.md` 更新 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261218-124134.dump`（`14M`，已自动核验 `.sha256` 与 `.offsite.json` 异机落盘回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.KHoJdJFy/previous-runtime/{api,web-admin}`（上一版 `5c50a1019`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`9b1a19894`、`5c50a1019`、`06aaae56b`），自动清理更旧的 `6e0720324`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-DFcagwJ6.js`（`200`），`Strict-Transport-Security`、`X-Frame-Options: DENY` 与 `Content-Security-Policy-Report-Only` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权接口防线：`GET /api/contracts`、`/api/spot-procurements`、`/api/expense-claims`、`/api/outbound-loans`、`/api/bank-fees`、`/api/fund-account-internal-bank`、`/api/finance-reports/counterparties`、`/api/company-pool-receipts`、`/api/contract-legacy-debt-offsets` 均返回 `401`；`GET /.env` 返回 `403`
  - 同机 `GET https://jgzg.site/jxc/` → `200`
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 678374`（2026-12-18 12:41:48 CST 启动，Node `v22.24.0`），重启后 `0` 条告警/错误日志
  - 主机资源：可用内存 `2.6Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）
