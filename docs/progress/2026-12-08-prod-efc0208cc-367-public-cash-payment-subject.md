# 2026-12-08 生产上线 `efc0208cc`（367 迁移基线 + 公共现金付款主体与项目成本归属 + 员工暂支备用金）

- **线上版本**：`efc0208cc5f4a29890ca1ca186462432a0a12e64`（`main`，合并 PR `#580`，同步落地 `#570`/`#578`/`#579`/`#582`/`#583`/`#585`）。
- **核心上线内容**：
  1. **现金账户纳入付款主体 + 项目成本直接归属本项目（PR `#580`，第 367 号迁移 `20261208180000_public_cash_payment_subject_and_project_cost`）**：
     - 费用报销、综合采购付款、零星材料付款的「拟付款主体」统一放开为「三家我方公司 + 公共现金（现金账户） + 待付款时确定」，审批单与详情页直接按所选展示；
     - 选定项目后成本默认直接「归属本项目」，不再强制填「使用单位 / 成本承担公司」；仅非项目日常费用要求明确承担公司或公共现金；
     - 已审批待付款单据（如 `BX-20261208-004`）支持按权限留痕调整为公共现金付款与归属本项目，同步更新项目/公司经营账缓存水位并清零原公司分账虚挂成本；
     - 现金账户付款执行继续严格限定为在任公共现金保管人（在职综合部主管）。
  2. **同步落地的 `main` 已验收增量**：
     - `#578` 恢复员工暂支备用金并联审批、现金/公司双渠道放款与资金账户联动（第 366 号迁移 `20261208173000_restore_employee_loan_advance`）；
     - `#570`（`#559`）合同预付款轻量支持与 30% 提醒；`#579`/`#582`/`#583`/`#585` 后端退役服务清理与通知轮询基类统一。
- **验证证据**：
  - PR `#580` 与 `main` 全量 CI（Run `48063163626`，`efc0208cc`）：**13/13 全绿**（含质量门、前后端全部单测、构建冒烟、3 组真实 PostgreSQL 16 核心门禁与 Release gates）。
  - 同机隔离演练：使用上线前刚生成的备份 `db-20261208-205413.sql.gz` 还原至临时库 `jiangkong_rehearsal_367`，通过 `/etc/jiangkong/db-migration.env` 成功演练 `365 -> 367`（0 失败 / 0 回滚），核验 `jiangkong_runtime` 与 `jiangkong_backup_reader` 权限均为 `true`，演练结束后自动销毁临时库。
- **生产数据库迁移**：`_prisma_migrations` 升级至 **367 条**（终端迁移 `20261208180000_public_cash_payment_subject_and_project_cost`，0 未完成 / 0 回滚）。
- **备份与回滚点**：
  - 发布前全库与文件快照：`20261208-205413`（`db-20261208-205413.sql.gz` 883K + `files-20261208-205413.tar.gz` 78K）。
  - 旧前后端运行目录快照：`/srv/jiangkong/apps/.rollback-20261208-pre-efc0208cc/{api,web-admin}`（完整保留上一版 `3699f075d` 与其独立 `node_modules` 软链）。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`；6 秒就绪，`/health` 返回 `{"status":"ok","service":"jiangkong-api"}`，`Nest application successfully started` 零警告（`journalctl -u jiangkong-api -p warning` 为 `0` 条）。
  - `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`https://jgzg.site/` 返回 `HTTP 200`；`https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` 返回 `HTTP/2 200` + `content-type: application/javascript`。
  - 5 组核心受控接口（`/api/fund-accounts`、`/api/expense-claims`、`/api/me/work-items`、`/api/contracts`、`/api/approval-forms`）未鉴权均返回 `HTTP 401`。
  - 只读核验 `BX-20261208-004` 状态仍为 `approved_pending_payment`（¥5,481.0000，已付 0），可随时在界面调整为公共现金并实付；磁盘占用 `53%`（剩余 `27G`），可用内存 `2.7Gi`，无遗留演练库。
- **未覆盖边界**：本次验收为同机隔离演练与发布后只读冒烟；整机故障与跨机接管仍属已知残余风险。
