# 2026-12-09 生产上线回执：`8985789e1`（378 迁移基线 + 合同工作台三入口统一、对上历史接管、全入口无固定总价与全口径合同台账）

- **上线日期**：2026-12-09 18:35（+08:00）
- **线上主干提交**：`8985789e15c04d0bb43c7337c436cccdd87df7c7`（业务 PR `#638` 关闭 `#626`、`#627`、`#628`、`#629` + 发布清单同步 PR `#639`，`main` CI Run `48281322414`：12/12 全部 **completed / success**）
- **合入变更**（相对上一线上版本 `16aeff3b0`，数据库迁移基线维持 `378` 不变，无新增迁移与依赖变化）：
  1. **对上历史合同接管打通（`#626`）**：历史合同接管支持「表内 / 表外 / 对上」三类完整接管，对上接管自动生成 `DS-YYYY-NNN` 合同编号、通过 `GET /contract-takeovers/simple/project-parties` 读取挂靠项目双主体、支持历史已结/已收基数并以 `receivable_increase`（`exclude_internal`）入账，绝不误建下游往来单位或成本/对外付款记录。
  2. **全入口统一支持「无固定总价」（`#627`）**：新签合同与历史合同接管全入口支持「无固定总价」模式（允许无固定总额、选填单价清单或空清单），明确预付款硬上限 `advanceLimitYuan` 约束（未设上限时拦截预付款申请，设上限后在提交、审批、实付执行和读取侧全链路校验），汇总风险提示补齐 `uncappedDownstreamContractCount`，全站统一口径为「无固定总价」。
  3. **独立「已签合同补录」专页与合同工作台三入口统一（`#628`）**：新增独立全页 `/合同工作台/已签补录`（`SignedContractRecordPage.vue`），内含表外补录、对上补录、业主主合同补录 3 个独立页签；合同专员（`contract_staff`）获授读取项目挂靠业务事实权限（`operating-funds-overview` 仍严格保持 403）及补录专页导航可见性；合同工作台顶部统一为对称的 3 个主下拉入口（新签送审 / 已签补录 / 历史接管，并在补录下拉中用分隔线清晰区隔「对上合同」与「业主主合同」），左侧合同岗精简为 5 项清晰导航，四处标题、按钮、来源徽标完全同源统一。
  4. **全口径「合同台账」升级（`#629`）**：`/合同台账` 升级为涵盖全部 4 类生效合同（表内、表外、对上、业主主合同）的统一台账，4 张分项统计卡严格物理隔离绝不混加，支持按分类/入账来源/关键词/日期区间/排序筛选，并同步升级 `GET /contract-relationship-ledger/export` Excel 导出（含合同分类、入账来源、无固定总价列及审计日志）与普通员工安全摘要视图。详见本地 T1 验收回执 [2026-12-09-contract-workbench-unification-and-uncapped-t1-receipt.md](2026-12-09-contract-workbench-unification-and-uncapped-t1-receipt.md)。
- **所有者确认**：已向业务所有者以通俗中文汇报阶段一 4 项改造范围、零迁移风险与回滚点，获明确授权「1同意」（合入主分支并正式上线生产）。

## 1. 发版前备份与原子切流

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-180342`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-180342.sql.gz`（990K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-180342.tar.gz`（78K）
- **独立发布产物目录**：`/srv/jiangkong/releases/8985789e15c04d0bb43c7337c436cccdd87df7c7`（Linux 依赖与 Prisma Client 在服务器本地安装生成，`dist` 由干净源码编译同步，确认 `services/api/node_modules` 与 `@jiangkong/shared-domain` 软链完整）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-8985789e1/{api,web-admin}`（完整保留切换前的 `16aeff3b0` 运行产物与依赖软链）。
- **原子切换**：`2026-12-09 18:35:17 CST` 停止后端、原子替换前后端目录并启动 `jiangkong-api`，`5 秒` 内 `GET http://127.0.0.1:3000/health` 返回 `200`，`nginx -t && systemctl reload nginx` 一次通过（无数据库结构变更）。

## 2. 上线验收

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `journalctl -u jiangkong-api --since "2026-12-09 18:35:17" -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-B_4jtoiD.js` 与 `assets/index-XLYZVpAb.css`，独立补录页 chunk `assets/SignedContractRecordPage-NLjQ9Mmk.js` 返回 `HTTP 200`；
  - 12 组新增及核心受控接口（`/api/contract-takeovers/simple/project-parties`、`/api/contract-takeovers/simple`、`/api/contract-relationship-ledger`、`/api/contract-relationship-ledger/export`、`/api/projects/owner-contracts/ledger`、`/api/external-contract-applications`、`/api/projects/probe/affiliate-business-facts`、`/api/contracts`、`/api/payments`、`/api/me/work-items`、`/api/organization/permission-integrity`、`/api/expense-claims`）未鉴权均返回 `401`。
- **生产库基线与主机水位**：
  - 线上生产库 `jiangkong` 维持 `378` 条迁移基线（最新 `20261209210000_expense_direct_payment_and_beijing_date`）；
  - 主机可用内存 `2.7Gi`（已用 `990Mi / 3.6Gi`）、根分区磁盘占用 `58%`（剩余 `24G / 59G`）。
