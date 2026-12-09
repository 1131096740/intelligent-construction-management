# 2026-12-09 生产上线回执：`16aeff3b0`（378 迁移基线 + 采购直连付款清理、费用与报销整合及 7 项漏洞修复）

- **上线日期**：2026-12-09 17:19（+08:00）
- **线上主干提交**：`16aeff3b0423c45fbffb193b0fd9c53857308070`（第一批 PR `#624` + 第二批 PR `#633` 合并后 `main` CI Run `48268002958`：13/13 全部 **completed / success**）
- **合入变更**（相对上一线上版本 `2cf0d1af6`，数据库迁移基线从 `376` 推进至 `378`）：
  1. 迁移 `#377`（`20261209190000_direct_procurement_payment_and_closure` / PR `#624`）：零星材料采购与综合采购审批通过后直连发起付款审批或由垫付员工直接关联报销；取消多余的采购批次与历史收货界面，将「零星材料付款工作台」融进「零星采购工作台」；付款单保留「发票资料」补传区，取消审批不拦截约束并保留综合采购付款的副总经理节点，修复历史提交记录误导文案与已通过采购在台账中的显示。
  2. 迁移 `#378`（`20261209210000_expense_direct_payment_and_beijing_date` / PR `#633`）：取消独立的「其他项目付款」导航入口（旧路径自动跳转），在「费用与报销工作台」统一整合为「员工报销 / 无合同直接付款 / 暂支备用金」三类，全员可发起项目及公司日常的无合同直接付款；修复体检发现的全部 7 项漏洞（代人报销补传附件、审批后及管理层查看权限、付款/放款/还款凭证与归档 PDF 下载权限及按钮、台账及导出待付金额与列对齐、跨午夜北京时间日期校验、公司日常对公与切换资金主体时的出纳短信提醒、草稿/退回完整编辑与完整银行卡号一键复制）；新建/编辑报销页重做为手机与电脑端友好的单屏三段式表单。详见本地 T1 验收回执 [2026-12-09-expense-claim-consolidation-and-fixes-batch2-t1-receipt.md](2026-12-09-expense-claim-consolidation-and-fixes-batch2-t1-receipt.md)。
- **所有者确认**：已向业务所有者以通俗中文说明两批合并上线范围、增量迁移风险与回滚预案，获明确授权「1」（合并 PR `#633` 并按方案 A 两批合并一次上线至生产）。

## 1. 发版前备份、同机隔离演练与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-171728`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-171728.sql.gz`（987K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-171728.tar.gz`（78K）
- **同机隔离库迁移演练（`376 -> 378`）**：
  - 将 `db-20261209-171728.sql.gz` 还原至临时库 `jiangkong_rehearsal_378`（演练前 `376` 条迁移）；
  - 执行 `prisma migrate deploy` 一次性成功应用 `#377`、`#378`（演练后 `378` 条迁移、`0` 失败）；
  - 核验 6 项新增/更新函数属主均为 `jiangkong`，`jiangkong_runtime` 与 `jiangkong_backup_reader` 在全部新增列及 `jg_record_expense_public_cash_voucher` 执行权限的 8 项校验均为 `true`；演练完成后彻底删除 `jiangkong_rehearsal_378`（残留演练库 `0`）。
- **独立发布产物目录**：`/srv/jiangkong/releases/16aeff3b0423c45fbffb193b0fd9c53857308070`（Linux 依赖与 Prisma Client 在服务器本地安装生成，`dist` 由干净 `16aeff3b0` 源码全量重编译同步）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-16aeff3b0/{api,web-admin}`（完整保留切换前的 `2cf0d1af6` 运行产物与依赖软链）。
- **平滑切换**：`2026-12-09 17:19:30 CST` 停止后端、完成生产库 `376 -> 378` 迁移（`378` 已应用 / `0` 失败）、原子切换前后端目录并启动服务，`nginx -t && systemctl reload nginx` 一次通过，`17:19:37 CST` 健康就绪（总切换窗口 **7 秒**）。

## 2. 上线验收

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `NestApplication` 于 `17:19:36` 正常启动，`journalctl -u jiangkong-api --since "2026-12-09 17:19:30" -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-C3Xl-AbO.js`；
  - 10 组新增及核心受控接口（`/api/spot-procurements`、`/api/spot-procurement-payments`、`/api/general-procurements`、`/api/expense-claims`、`/api/expense-claims/create-options`、`/api/expense-claims/categories`、`/api/expense-claims/export`、`/api/other-project-payments`、`/api/me/work-items`、`/api/organization/permission-integrity`）未鉴权均返回 `401`。
- **生产库权限与主机水位**：
  - 核验线上生产库 `jiangkong` 迁移 `378 / 378 / 0`，`jiangkong_runtime` 与 `jiangkong_backup_reader` 在全部新增列及函数上的 8 项权限均为 `true`；
  - 主机可用内存 `2.7Gi`、根分区磁盘占用 `58%`（剩余 `25G`）。
