# 2026-12-11 生产全量上线验收回执（`a81b41d71` · 迁移 389 → 390 · 全口径结算台账与期初口径闭环）

## 1. 发布概况

- **发布时间**：2026-12-11 14:24 CST（已获所有者明确确认「确认上线」）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：官方全量发布（`scripts/ops/deploy-production-server.sh`，`DEPLOY_SCOPE=full`，构建阶段设置 `NODE_OPTIONS="--max-old-space-size=3072"`）
- **线上版本 SHA**：`a81b41d714bea75e50bfd75de7490c8694621613`（由前一线上基线 `18fa04104` 升版，合入 PR `#737`）
- **数据库迁移基线**：由 **389**（`20261211130000_expense_claim_payment_batches`）平滑升至 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`，仅更新只读 SQL 函数 `public.jg_historical_signed_settlement_source_v1` 并保持 `REVOKE ALL FROM PUBLIC`，无表结构改动）
- **发版前 CI 证据**：`main` 全量 CI Run `48723578274` 13/13 全部门禁通过；PR `#737` 14/14 全部门禁通过；T1 验证回执见 [2026-12-11-full-settlement-ledger-and-opening-fixes-t1-receipt.md](2026-12-11-full-settlement-ledger-and-opening-fixes-t1-receipt.md)。

## 2. 本次上线业务范围

1. **「结算台账」（`/结算台账`）升级为全口径 4 类独立小计台账（方案 A）**：纳入历史接管期初结算、已签结算、表外/对上补录结算、业主结算与旧系统结算；表内下游、表外下游、对上应收、业主收入 4 卡独立小计、绝不混加（导出 Excel 亦不跨关系求和）；历史期初编号格式化为 `<合同编号> · 历史期初` 并支持直达原单；统一全口径读岗位并修复移动端筛选栏布局与导出筛选隔离。
2. **「结算工作台」（`/结算工作台`）入口理顺**：修正标题与无效返回按钮，顶部常驻「已签结算登记」主入口。
3. **「付款台账」（`/付款管理`）只读展示极简历史接管期初已付**：为非对上、未作废历史接管合同合成清晰展示行并打标「历史接管期初」、支持跳转原单，明确仅作展示与应付核销、不重复扣减当前可用资金。
4. **修复 3 个真实资金/口径 Bug**：
   - 迁移 `#390` + 应用层纵深防御：修复 `#682` 方案 A 对上简易历史合同在「已签结算登记」被误判为表内下游合同；
   - 往来对账单（`CounterpartyStatementService`）：修复历史接管期初结算双算、`NONE` 级预付款防重及 `contract_staff` 误报 403；
   - 合同详情「资金与结算 Tab」（`ContractReadService`）：补全历史期初结算、期初已付与已签结算明细，并修正「保守可申请余额」漏加期初与已签结算及未扣减未抵扣历史预付/未退还质保金的问题。

## 3. 隔离演练、备份与回滚点

- **隔离临时库演练**：以今日 13:08 生产全库备份 `jiangkong-20261211-130850.dump` 拉起临时库 `jiangkong_rehearsal_a81b41d7`，完整演练升级至 **390**、全部 5 份最小权限脚本与 `verify-operating-ledger-runtime-role.sh`（26 秒一次全绿），并实测真实对上合同 `YNHF(海口产业园)[雄程】-材-2026-003` 正确归类为 `upward`，演练后自动销毁临时库。
- **上线前全库异机备份**：`/srv/jiangkong-backups/db/jiangkong-20261211-142358.dump`（已核验 `.sha256` 与成都 COS `.offsite.json` 回执）。
- **应用运行目录回滚快照**：`/srv/jiangkong/.deploy-evidence.1SKgAyAk/previous-runtime/{api,web-admin}`（文件清单比对 `0` 差异）。

## 4. 线上验收结果

| 验收项 | 实测结果 |
| --- | --- |
| 6 项核心服务与定时守护 | `jiangkong-api` / `nginx` / `postgresql` / `jiangkong-healthcheck.timer` / `jiangkong-db-backup-monitor.timer` / `certbot.timer` 全部 `active` |
| 运维健康探针 | `sudo /usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok` |
| 数据库迁移与业务函数核验 | `_prisma_migrations` 已达 **390**（`20261211140000_simple_upward_historical_signed_settlement_source`）；真实对上合同 `YNHF(海口产业园)[雄程】-材-2026-003` 实测返回 `upward`（`云南惠丰工程建设有限公司 → 云南雄程商贸有限公司`）；线上已有 12 笔历史接管期初生效结算（合计 `¥6,655,591.18`） |
| 前端入口与缓存头 | `https://jgzg.site/` 命中 `/assets/index-DDH16gb_.js`（`200`）；缺失资源 `404` 不携带 `Cache-Control: immutable` |
| API 健康与鉴权边界 | `/api/health` 返回 `ok`，`/api/health/readiness` 返回 `ready (database: ok)`，未鉴权 `/api/contracts` 返回 `401` |
| 运行资源与告警日志 | 重启后 `jiangkong-api` 警告日志 **0 条**；可用内存 `2.8Gi`，根分区占用 `38%`（剩余 `36G`） |
