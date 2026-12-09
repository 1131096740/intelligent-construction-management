# 2026-12-09 生产上线回执：`154fa844f`（379 迁移基线 + 资金全量业务明细账、无合同线下已付补录闭环与会计只读查账）

- **上线日期**：2026-12-09 20:24（+08:00）
- **线上主干提交**：`154fa844f07c657957f6f69e785c910cdaf74d8a`（含 PR `#637` 关闭 `#634`、PR `#641` 关闭 `#635`、PR `#642` E2E 冒烟 mock 补齐、PR `#643` 无固定总价表内合同 V2 送审修复、PR `#644` 合同部培训文稿；`main` CI Run `48299918110`：13/13 全部 **completed / success**）
- **合入变更**（相对上一线上版本 `8985789e1`，数据库迁移基线从 `378` 推进至 `379`）：
  1. **资金账户全量业务明细账升级（`#634` / PR `#637`）**：公共现金与各公司资金卡片新增「查看本账户明细」一键跳转并预筛账户；「流水与核对记录」电脑端升级为类银行对账单明细表格（手机端自动切精简卡片），补齐合同/结算付款实付等全部真实业务明细，红绿区分收支金额并展示每笔变动后余额、一键「查看原单」、表格展开行查资金来源分摊与核对凭据（零抽屉）、收支小计严格剔除期初/更正并支持 CSV 导出。
  2. **无合同线下已付单据补录闭环（`#635` / PR `#641` / 迁移 `#379`）**：
     - 数据库新增纯增量迁移 `#379`（`20261209220000_offline_paid_backfill_records`）：新建 `OfflinePaidBackfillRecord` 与 `OfflinePaidBackfillAllocation` 账表、扩展 `EmployeeProjectLoanEntry.sourceOfflineBackfillId` 与两项 `CHECK` 约束、新增 5 项独立防篡改/守恒/文件绑定触发器函数，并显式授予 `jiangkong_runtime` 与 `jiangkong_backup_reader` 所需权限；
     - 「资金账户」与「费用与报销工作台」挂接双同源全屏补录入口（零抽屉），支持费用报销、无合同日常直接付款、零星材料采购付款、员工暂支备用金（3 种冲抵状态 + 最近核对日后禁止直接抵扣退回现金防呆）；
     - 双轨治理（公共现金在任保管人密码二次确认直生效 + 审计；出纳可补录「已含在当前核对余额内」公共现金历史单据与全部公司账户补录并走财务主管复核/退回/重提且重提实时复核岗位有效）；支持合并凭据开关、付款原因选填自动沿用业务摘要、单次「冲销作废」全链回补余额/原来源池/项目成本/员工暂支；「资金账户」顶部聚合提醒待复核补录单。详见本地 T1 验收回执 [2026-12-09-offline-paid-backfill-t1-receipt.md](2026-12-09-offline-paid-backfill-t1-receipt.md)。
  3. **会计只读资金查账与顺带修复**：向会计（`finance_accountant`）开放「资金账户」、完整业务明细账与项目现金回流的只读权限，前端自动呈现只读查账视图并隐藏资金写操作页签，后端写入口保持 `403`；同步带入无固定总价表内合同 V2 送审修复（PR `#643`）与培训文稿（PR `#644`）。
- **所有者确认**：已向业务所有者用大白话说明两步合并上线范围、迁移 `#379` 纯增量特性、预计停机窗口与回滚点，获明确授权「确认发布上线」。

## 1. 发版前备份、同机隔离演练与原子切流

- **发版前全库与文件备份**：
  - 演练源备份：`20261209-201333`（`db-20261209-201333.sql.gz` 990K + `files-20261209-201333.tar.gz` 78K）
  - 切流前最终备份：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-202406`
    - 数据库备份：`/srv/backups/jiangkong/db-20261209-202406.sql.gz`（990K）
    - 私有文件备份：`/srv/backups/jiangkong/files-20261209-202406.tar.gz`（78K）
- **同机隔离库迁移演练（`378 -> 379`）**：
  - 将 `db-20261209-201333.sql.gz` 还原至临时库 `jiangkong_rehearsal_379`（演练前 `378|378|0`）；
  - 使用 `DATABASE_MIGRATION_URL`（`jiangkong` 属主角色）执行 `prisma migrate deploy` 一次性成功应用 `20261209220000_offline_paid_backfill_records`（演练后 `379|379|0`）；
  - 核验 5 项新增触发器函数属主均为 `jiangkong`，`jiangkong_runtime` 具备 `SELECT/INSERT/UPDATE` 权限，`jiangkong_backup_reader` 仅具 `SELECT` 权限；演练完成后彻底删除 `jiangkong_rehearsal_379`（残留演练库 `0`）。
- **独立发布产物目录**：`/srv/jiangkong/releases/154fa844f07c657957f6f69e785c910cdaf74d8a`（Linux 依赖与 Prisma Client 在服务器本地安装生成，`dist` 由干净 `154fa844f` 源码编译同步，确认 `services/api/node_modules` 与 `@jiangkong/shared-domain` 软链完整）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-154fa844f/{api,web-admin}`（完整保留切换前的 `8985789e1` 运行产物与依赖软链）。
- **原子切换**：`2026-12-09 20:24:07 CST` 停止后端、完成生产库 `378 -> 379` 迁移（`379` 已应用 / `0` 失败）、原子切换前后端目录并启动服务，`2026-12-09 20:24:13 CST` 健康就绪（总切换窗口 **6 秒**），`nginx -t && systemctl reload nginx` 一次通过。

## 2. 上线验收

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `journalctl -u jiangkong-api --since "2026-12-09 20:24:07" -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-B53q8ug2.js` 与 `assets/index-XLYZVpAb.css`，关键新增/升级 chunk（`FundAccountsPage-C8VRxVvP.js`、`OfflinePaidBackfillCreatePage-Nj_Pz4FK.js`、`OfflinePaidBackfillDetailPage-DxpZToLk.js`、`ExpenseClaimWorkbenchPage-4E--4m72.js`）均返回 `HTTP 200`；
  - 10 组新增及核心受控接口（`/api/offline-paid-backfills`、`/api/offline-paid-backfills/options`、`/api/fund-accounts`、`/api/project-cash-returns`、`/api/expense-claims`、`/api/contracts`、`/api/payments`、`/api/me/work-items`、`/api/organization/permission-integrity`、`/api/contract-relationship-ledger`）未鉴权均返回 `401`。
- **生产库权限与主机水位**：
  - 核验线上生产库 `jiangkong` 迁移 `379 / 379 / 0`（最新 `20261209220000_offline_paid_backfill_records`），5 项新增触发器函数属主均为 `jiangkong`，`jiangkong_runtime` 与 `jiangkong_backup_reader` 全部权限断言通过；
  - 主机可用内存 `2.7Gi`（已用 `967Mi / 3.6Gi`）、根分区磁盘占用 `59%`（剩余 `24G / 59G`）。
