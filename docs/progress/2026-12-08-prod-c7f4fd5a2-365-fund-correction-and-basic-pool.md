# 2026-12-08 生产上线 `c7f4fd5a2`（365 迁移基线 + 余额核对更正修复 + 本公司基本户统筹付款）

- **线上版本**：`c7f4fd5a24c55d88e55f469f67d8e01953be657d`（`main`，合并 PR `#550`）。
- **核心上线内容**：
  1. **彻底修复「余额核对更正」报 `资金更正审批轮次授权不可用`（T1）**：
     - 修正 `fund-balance-correction-round-mode.ts` 对线上 362+ 迁移标准运行环境（`jiangkong_runtime` 保留通用 `ApprovalInstance` 写入权限）的判定，恢复「提交余额核对更正 → 财务主管复核确认/退回/撤回」全流程；保留受控隔离模式与防篡改校验，未改动任何数据库运行账号权限。
  2. **支持本公司基本户滚存/统筹余额直付本公司项目费用、零星费用与零星采购（T1，第 365 号迁移）**：
     - 新增纯增量函数迁移 `20261208143000_same_company_basic_pool_operational_payment`，在 `jg_registered_operational_payment_conservation()` 中放行本公司（`actualPayerCompanyId = originalDebtorCompanyId`）扣减本账户内未绑定其他项目的 `pending`（基本户混存/待核对）与 `company_daily`（公司日常）余额；
     - 同步更新后端 `registered-operational-payment.ts` 与前端共享筛选助手 `registered-operational-funding.ts`（接入 `ExpenseClaimDetailPage.vue`、`SpotProcurementPaymentDetailPage.vue`），并在 `FundAccountsPage.vue` 增加「出资方 / 真实出资方名称 / 项目归属」通俗提示；
     - 红线不变：依然严禁把明确归属「A 项目」的专款挪用于「B 项目」，跨公司代付仍维持原有严控与往来记账。
- **验证证据**：
  - PR `#550` GitHub CI：**13/13 全绿**（含质量门禁、全站 830 路由/动作/入口清单 0 阻塞、3 组真实 PostgreSQL 16 核心门禁与全部前后端单测）。
  - 本地真实隔离 PostgreSQL 16 回归：模拟线上 `jiangkong_runtime` 非超级用户实测通过——`legacy` / `controlled` 模式判定、余额更正申请→复核确认全流程、同公司 `pending`/`company_daily` 扣款通过数据库守恒触发器、同公司挪用其他项目专款与跨公司使用未核验余额均被拦截；临时容器与匿名卷 0 泄漏清理。
  - 同机隔离演练：使用上线前刚生成的备份 `db-20261208-150922.sql.gz` 还原至临时库 `jiangkong_rehearsal_365`，通过 `/etc/jiangkong/db-migration.env` 成功演练 `364 -> 365`（0 失败 / 0 回滚）并核验 `jg_registered_operational_payment_conservation()` 生效后自动销毁临时库。
- **生产数据库迁移**：`_prisma_migrations` 升级至 **365 条**（终端迁移 `20261208143000_same_company_basic_pool_operational_payment`，0 失败 / 0 回滚）。
- **备份与回滚点**：
  - 发布前全库与文件快照：`20261208-150922`（`db-20261208-150922.sql.gz` 837K + `files-20261208-150922.tar.gz` 78K）。
  - 旧前后端运行目录快照：`/srv/jiangkong/apps/.rollback-20261208-pre-c7f4fd5a2/`（含上一版本 `be19e0e5f` 完整前后端目录，与 365 增量函数兼容，可随时秒级回退）。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`；5 秒内健康就绪，`/health` 返回 `{"status":"ok","service":"jiangkong-api"}`，`Nest application successfully started` 零警告。
  - 线上只读直测 `fundBalanceCorrectionRoundMode`（以 `jiangkong_runtime` 运行）返回 `LIVE_RUNTIME_ROUND_MODE=legacy`。
  - `https://jgzg.site/` 返回 `HTTP 200`；5 组核心受控接口（`/api/fund-accounts`、`/api/expense-claims`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `HTTP 401`。
  - 发布后磁盘占用 `52%`（剩余 `28G`），可用内存 `2.7Gi`，无遗留演练临时库。
- **未覆盖边界**：本次验收为同机隔离演练与发布后只读冒烟；整机故障与跨机接管仍属已知残余风险。
