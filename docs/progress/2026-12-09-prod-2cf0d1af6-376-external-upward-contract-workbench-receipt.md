# 2026-12-09 生产上线回执：`2cf0d1af6`（376 迁移基线 + 表外/对上新签用印前审批、业主主合同、付款工作台与合同入口改造）

- **上线日期**：2026-12-09 14:15（+08:00）
- **线上主干提交**：`2cf0d1af678dda62dcbc67c802cd9f6111d3e261`（PR `#620` 合并后 `main` CI Run `48239981994`：全部 **completed / success**）
- **合入变更**（相对上一线上版本 `6f61ac10a`，数据库迁移基线从 `373` 推进至 `376`）：
  1. 迁移 `#374`（`20261209180000_batch1_party_categories_owner_contracts_director_record`）：合作单位多标签分类自动入库（表内/表外统一适用）、合同部主管直接补录并一步自确认、业主主合同及补充协议完整生命周期台账。
  2. 迁移 `#375`（`20261209181000_batch2_external_contract_approval_applications`）：新签表外合同（`BW-`）与对上合同（`DS-`）用印前直接上传草稿文档送审，复用既有合同冻结审批链；表外跳过综合部用印、对上经综合部主管线下用印确认，均于合同部主管双签归档确认后原子成账（对上不记合并经营成本）。
  3. 迁移 `#376`（`20261209182000_batch3_offbook_affiliate_payment_requests`）：付款工作台统一纳管三类已生效表外合同（新签送审归档、线下补录确认、历史接管已生效），严格排除对上合同与表外预付款；审批单与 PDF 醒目标注「施工企业付款需求审批单（非我方出纳出款）」，接口层拦截我方出纳执行出款（400），引导项目会计在项目台账登记施工企业实际付款并回写付款单已付状态。
  4. 合同工作台重组顶部「新建合同（送审）」与「登记已签合同（补录）」双下拉主入口（明确区分线下快捷补录与历史合同接管），新增合同分类看板与项目工作台显眼「合同与业主主合同」页签。详见本地 T1 验收回执 [2026-12-09-external-upward-contract-approval-workbench-t1-receipt.md](2026-12-09-external-upward-contract-approval-workbench-t1-receipt.md)。
- **所有者确认**：已向业务所有者说明 3 份增补型迁移范围、风险与回滚点，先获确认合并 PR `#620`，随后获明确确认「上线吧」。

## 1. 发版前备份、同机隔离演练与回滚点

- **全库与文件备份**：`sudo /usr/local/bin/jiangkong-backup` -> `backup ok: 20261209-140800`
  - 数据库备份：`/srv/backups/jiangkong/db-20261209-140800.sql.gz`（962K）
  - 私有文件备份：`/srv/backups/jiangkong/files-20261209-140800.tar.gz`（78K）
- **同机隔离库迁移演练（`373 -> 376`）**：
  - 将 `db-20261209-140800.sql.gz` 还原至临时库 `jiangkong_rehearsal_376`（演练前 `373` 条迁移）；
  - 执行 `prisma migrate deploy` 一次性成功应用 `#374`、`#375`、`#376`（演练后 `376` 条迁移、`0` 失败）；
  - 核验 `jiangkong_runtime` 与 `jiangkong_backup_reader` 在全部 3 张新表及扩展列上的 15 项最小权限均为 `true`；演练完成后彻底删除 `jiangkong_rehearsal_376`（残留演练库 `0`）。
- **独立发布产物目录**：`/srv/jiangkong/releases/2cf0d1af678dda62dcbc67c802cd9f6111d3e261`（Linux 依赖与 Prisma Client 在服务器本地安装生成，`dist` 由干净 `2cf0d1af6` 源码编译同步）。
- **回滚快照**：`/srv/jiangkong/apps/.rollback-20261209-pre-2cf0d1af6/{api,web-admin}`（完整保留切换前的 `6f61ac10a` 运行产物与依赖软链）。
- **平滑切换**：`2026-12-09 14:15:31 CST` 停止后端、完成生产库 `373 -> 376` 迁移（`376` 已应用 / `0` 失败）、原子切换前后端目录并启动服务，`nginx -t && systemctl reload nginx` 一次通过，`14:15:39` 健康就绪（总切换窗口 8 秒）。

## 2. 上线验收

- **服务与定时守护**：`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`certbot.timer` 全部 `active`。
- **健康接口与告警日志**：
  - `/usr/local/bin/jiangkong-healthcheck` -> `runtime health ok`；
  - `GET http://127.0.0.1:3000/health` -> `HTTP 200`（`{"status":"ok","service":"jiangkong-api"}`）；
  - `NestApplication` 于 `14:15:38` 正常启动，`journalctl -u jiangkong-api --since "2026-12-09 14:15:31" -p warning` -> `-- No entries --`（0 警告 / 0 错误）。
- **公网 HTTPS 与受控接口**：
  - `https://jgzg.site/` -> `HTTP 200`，首页命中新前端入口 `assets/index-DEFcEIXk.js`；
  - 10 组新增及核心受控接口（`/api/external-contract-applications`、`/api/projects/owner-contracts/ledger`、`/api/payments/affiliate-contract-application`、`/api/contracts/payment-create-options`、`/api/contracts`、`/api/payments`、`/api/business-parties`、`/api/fund-accounts`、`/api/organization/permission-integrity`、`/api/me/work-items`）未鉴权均返回 `401`。
- **生产库权限与主机水位**：
  - 核验线上生产库 `jiangkong` 中 `jiangkong_runtime` 与 `jiangkong_backup_reader` 在 3 张新表上的 12 项权限全部为 `true`；
  - 主机可用内存 `2.7Gi`、根分区磁盘占用 `57%`（剩余 `25G`）。
