# 2026-12-09 T1 验证回执：无合同线下已审批已付款单据补录（Issue #635 / Migration #379）

- **关联需求与分支**：
  - GitHub Issue `#635`（前置依赖 `#634` / PR `#637`）
  - 开发分支：`feat/635-offline-paid-voucher-backfill`（隔离工作树 `/Users/leoyang/Projects/建工智管-wt-635-offline-backfill`）
  - 变更分档：**T1（资金与不可逆）**
- **变更范围**：
  1. **数据库迁移 `#379`**（`services/api/prisma/migrations/20261209220000_offline_paid_backfill_records/migration.sql`）：
     - 新建 `OfflinePaidBackfillRecord` 与 `OfflinePaidBackfillAllocation` 账表；
     - 扩展 `EmployeeProjectLoanEntry.sourceOfflineBackfillId` 及 `EmployeeProjectLoanEntry_source_check`（允许员工暂支放款关联线下补录单，后续线上报销自动冲抵剩余欠款）；
     - 扩展 `FundAccountBalanceRegistration_transfer_kind_check` 增加 `offline_backfill_payment` / `offline_backfill_reversal`；
     - 新增独立防篡改与守恒触发器（禁止删除记录、已生效记录仅允许单次转入 `reversed`、资金账户前置锁定与余额守恒、凭据文件物理绑定保护，不改动任何已封存触发器/哈希函数）；
     - 显式授予 `jiangkong_runtime`（SELECT/INSERT/UPDATE，无 DELETE）与 `jiangkong_backup_reader`（仅 SELECT）；
     - 同步推进 5 份迁移基线与动态门禁清单至 `379`（`1dfd1ec637dd144ba8f15801d53c731f59b34498d742c699cd409e181bf3ff22`）。
  2. **后端业务与集成**：
     - 新增 `OfflinePaidBackfillController` / `OfflinePaidBackfillService` / `offline-paid-backfill.dto.ts`（覆盖费用报销、无合同日常直接付款、零星材料采购付款、员工暂支备用金 4 类无合同单据；双轨治理：公共现金在任保管人密码二次确认直接生效 + 审计，出纳可录入「已含在当前核对余额内」公共现金历史单据与全部公司账户补录并走财务主管复核/退回/重提且重提实时复核岗位有效；付款原因选填不填自动沿用业务摘要；合并单据开关；最近余额核对日同日放行与之前防呆锁；最近余额核对之后扣余额的员工暂支禁止直接抵扣退回现金；单次冲销作废回补余额、原来源池、成本与暂支）；
     - 同步向会计（`finance_accountant`）开放「资金账户」及项目现金回流的只读查账权限（`GET /fund-accounts*`、`GET /project-cash-returns`），严格锁死全部写入口与操作页签（`POST /fund-accounts/openings` 等保持 403）；
     - 接入 `FundAccountHistoryDetails`（期初后扣减、冲销回补及已含期初历史补录均还原为可读明细并一键跳转 `/线下已付补录/:id`）；
     - 接入 `OperatingProjectionService` 读侧投影及 `ProjectionSnapshotCache` 水位线（仅将已生效的费用类金额与员工暂支已发票冲抵部分计入项目成本，不重算、不残留缓存）；
     - 接入 `FileService` 4 组补录凭据文件的私有下载权限隔离。
  3. **前端全屏页面与双入口**：
     - 新增全屏页 `OfflinePaidBackfillCreatePage.vue` 与 `OfflinePaidBackfillDetailPage.vue`（均使用 `JgActionPageShell`，零抽屉），全部写操作均先校验服务端新鲜能力；
     - 在「资金账户」账户卡片与「费用与报销工作台」顶部工具栏挂接同源全屏补录入口，在「资金账户」顶部待复核提醒区同屏聚合展示待财务主管复核的线下补录单；会计进入自动呈现只读查账视图并隐藏资金写操作页签；在「费用与报销工作台」以 `线下补录` 标签同源呈现、联动筛选并明确导出口径；
     - 在资金明细账新增「线下已付补录（含冲销）」筛选分类并刷新全部 10 项全站发布清单。
- **本地单测、类型、UI 与发布清单核验**：
  - 后端 `typecheck`、`lint`、`build`：**通过**；
  - 后端 Jest（资金账户 + 经营投影 + 文件绑定守卫 34 suites / 455 tests，含 `finance_accountant` 真实 HTTP 只读/写拦截边界及员工暂支防呆/原因选填/重提岗校等单测）：**455/455 全部通过**；
  - `shared-domain` Vitest（39 files / 305 tests）：**305/305 通过**；
  - 前端 `vue-tsc --noEmit`、`eslint`、`check:ui`、`vite build`：**全部通过**；
  - 前端 Vitest（资金/费用报销/路由 21 files / 134 tests）：**134/134 通过**；
  - 迁移基线与编排门禁（`pnpm check:migration-baseline` + `pnpm test:ci-orchestration`）：**clean / 266/266 通过**；
  - 发布清单与业务语言（`pnpm check:business-language` + `pnpm inspect:release-manifests --skip-build`）：**10/10 ready（878 路由 / 776 封装 / 446 页面动作 / 0 阻塞 / POL-21 15/15 / POL-23 ready）**。
- **真实隔离 PostgreSQL 16 T1 验收（一次性容器 + 非超级用户受限角色）**：
  - 环境：`postgres:16`（`sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a`），按 `docs/runbooks/local-development-docker-cleanup.md` 仅绑定 `127.0.0.1` 回放迁移 `#1–#379`（终点 `20261209220000_offline_paid_backfill_records`），真实 NestJS 应用以受限非超级用户角色 `jg_task01_runtime` 执行，总耗时 22.3s；
  - **真库实测直接捕获并修复了 2 处真实生产隐患**：
    1. `ProjectionSnapshotCache` 水位线补齐 `OfflinePaidBackfillRecord`（避免确认/冲销补录后项目成本在缓存 TTL 内短暂滞后）；
    2. 公共现金保管人直接生效「员工暂支备用金」时，在同一 Serializable 事务内先创建暂支放款流水再一次性流转至 `confirmed`（满足 `jg_offline_backfill_record_immutable` 触发器，绝不放松不可变保护）。
  - **7 项真库验收场景全部通过**：
    1. **迁移 `#379` 生产角色授权**：`jiangkong_runtime` 对新表拥有 `SELECT/INSERT/UPDATE` 且无 `DELETE`，`jiangkong_backup_reader` 仅 `SELECT`；
    2. **公共现金保管人期初同日直接生效（`BL-20261208-001`）**：`paidOn === asOfDate (2026-12-08)` 合并凭据 + 密码确认直接生效，余额从 `10738.2600` 原子扣减至 `9538.2600`，项目成本增加 `120000` 分，写审计日志，明细账正确映射并可一键跳转原单；
    3. **出纳权限边界与公共现金期初前历史复核闭环（`BL-20261205-001`）**：出纳越权选择扣公共现金余额被 403 拦截；录入已含期初历史单据走「待复核 → 财务主管退回 → 出纳重提 → 财务主管确认生效」，余额保持 `9538.2600` 不重复扣减，项目成本实时刷新至 `188000` 分，明细账「已含期初」开关可见；
    4. **公司账户补录复核扣减（`BL-20261208-002`）**：出纳提交 → 财务主管确认生效，公司余额从 `50000.0000` 扣减至 `45000.0000`；
    5. **员工暂支部分冲抵、退回现金防呆、原因选填、占用保护与冲销作废（`BL-20261209-001`）**：校验最近余额核对之后扣余额的员工暂支直接填报「已退回现金」被 400 拦截；省略 `reason` 时自动沿用业务摘要；借支 ¥3,000（已发票冲抵 ¥1,800、剩 ¥1,200 挂入真实 `EmployeeProjectLoanAccount`），项目成本仅计入 ¥1,800（累计 `868000` 分）；模拟后续报销预留 500 元后冲销被 409 拦截；释放预留后冲销成功，现金回补至 `9538.2600`、暂支清零、项目成本回退至 `688000` 分、明细账产生 `+3000.0000` 红字回补流水；
    6. **私有凭据文件 ACL 与会计只读资金查账**：`finance_accountant` 具备私有凭据下载能力且可只读查询「资金账户」及完整明细账（全部写能力标志均为 `false`），普通 `employee` 被 403 拒绝；
    7. **数据库底层防篡改触发器**：`DELETE` 被 `23514`（`offline paid backfill records cannot be deleted`）拦截；早于最近余额核对日期选择扣减余额被拦截。
  - **资源清理**：`cleanupVerified: true`（容器 `8eb56de0a8d1...` 与匿名卷 `b2df9e625338...` 均已通过 `docker rm --force --volumes` 删除并核验消失，零残留容器）。
- **未覆盖边界**：
  - 正式合同/结算付款仍严格走合同与结算付款链路，不在本次无合同补录范围内；
  - 云端 GitHub CI 全量流水线与生产发布同机演练待合并 `#634`（PR `#637`）并推起 `#635` PR 后按流程执行。
