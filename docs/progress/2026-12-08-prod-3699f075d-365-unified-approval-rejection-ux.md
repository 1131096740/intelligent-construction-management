# 2026-12-08 生产上线 `3699f075d`（365 迁移基线 + 全站审批驳回统一体验上线）

- **线上版本**：`3699f075d348bf916134dcf5128e9fc20b2935bf`（`main`，0 新增数据库迁移，维持 **365 条**迁移基线，最新迁移 `20261208143000_same_company_basic_pool_operational_payment`）。
- **本次上线增量（相对上一版 `73758e01a`）**：
  - **PR `#566`（核心需求：全站审批驳回统一体验）**：
    1. **审批进度图（`ApprovalProgressPanel` + `ApprovalProgressService` + `IndependentApprovalProgressService`）**：驳回/退回节点展示驳回人姓名、红色「已驳回」标签、时间与「驳回意见」；保留已结束轮次中已通过节点的审批时间；未审批节点展示原冻结候选人（如「杨济旭」）与灰色「未审批」，彻底消除「暂无有效人员 · 已结束」误导；本轮结果统一为「已驳回（退回申请人修改）」/「已驳回」。
    2. **首页待办统一提醒（`/me/work-items` + `home.config.ts`）**：覆盖全站 9 类审批单据与综合采购，凡最新轮次被驳回/退回且单据尚未重提或作废的，均在申请人首页「待我处理」置顶展示红色「已驳回」卡片（带驳回人、节点、驳回意见摘录与直达链接），不污染审批中心「待我审批」，重提/作废/通过后自动消退。
    3. **8 大业务详情页顶部红色驳回横幅（`ApprovalRejectionBanner.vue`）**：在费用报销（含退回编辑态）、合同、付款、结算、零星采购、零星付款、项目费用审批、综合采购详情页顶部统一展示驳回节点、驳回人、时间与完整驳回意见（费用报销附带直达修改按钮），重新提交后自动消失。
    4. **费用列表与审批按钮文案统一**：费用报销列表/详情退回草稿显示红色「已驳回（待修改）」与驳回意见摘录（并支持按「已驳回」筛选）；费用、付款、综合采购审批页按钮统一为「驳回（退回修改）」与「驳回意见」。
  - **同期已合入 `main` 的零迁移增量**：PR `#562`（合同新签与历史承接补齐「专业分包」`professional_subcontract` 选项）、PR `#563`（未用文档与脚手架清理 `#554`）、PR `#564`（后端打包排除 49 个测试夹具 `#555`）、PR `#567`（TDesign 按需加载与 `pdfjs-dist` 懒加载 `#556`）、PR `#568`（清单刷新）、PR `#569`（F11 PG16 状态机 PBT 与 Vite TDesign 构建脚本归位 `#557`）、PR `#571`（补齐综合采购退回冒烟夹具）。
- **验证证据**：
  - PR `#566`（T1）：PR CI 6/6 全绿；本地 PG16 `verify:issue420-approval-center:local` 3/3 通过；API 定向单测 6/6（250/250）与 4/4（147/147）通过；Web 全量 Vitest 228/228（1,912/1,912）通过；详见 [2026-12-08-feat-unified-approval-rejection-ux-t1-receipt.md](2026-12-08-feat-unified-approval-rejection-ux-t1-receipt.md)。
  - PR `#568`（T3）：PR CI 10/10 全绿；PR `#571`（T2）：本地 `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` 15 passed（2 skipped）/ 0 failed，PR CI 5/5 全绿（`Build and smoke gates` 59s）。
  - `main` 全量 CI（运行号 `48031930288`，`3699f075d`）：全部 11 项代码质量、前后端单测与 3 组 PostgreSQL 16 核心门禁通过；唯一文档项 `Verify capability and usage manifests` 因 `#569` 将 `tdesign-auto-import.ts` 迁出 `src/build/` 需刷新清单，已随本回执 PR 同步刷新并通过 `pnpm inspect:release-manifests --skip-build`（0 阻塞）。
- **备份与回滚点**：
  - 发布前全库与文件快照：`20261208-174918`（`db-20261208-174918.sql.gz` 882K + `files-20261208-174918.tar.gz` 78K）。
  - 旧前后端运行目录快照：`/srv/jiangkong/apps/.rollback-20261208-pre-3699f075d/{api,web-admin}`（完整保留上一版 `73758e01a`，0 迁移变动，可秒级回退）。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务（`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-draft-retention.timer`）均为 `active`；服务 5 秒就绪，`journalctl -u jiangkong-api --since "10 min ago" -p warning` 为 `0` 条（`-- No entries --`）。
  - `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`https://jgzg.site/` 返回 `HTTP 200`；`https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` 返回 `HTTP/2 200` + `content-type: application/javascript`。
  - 线上运行产物实核到位：`ApprovalRejectionBanner-BgJ0XymE.js`（前端 `dist/assets`）、`rejected-approval-work-items.js` 与 `latest-approval-rejection.js`（后端 `dist`）。
  - 5 组核心受控接口（`/api/me/work-items`、`/api/projects`、`/api/contracts`、`/api/payments`、`/api/organization/directory`）未鉴权均返回 `HTTP 401`。
  - 发布后磁盘占用 `52%`（剩余 `28G`），可用内存 `2.7Gi`，数据库迁移表确认 `365` 条全部成功（0 未完成）；只读核验 `BX-20261208-002` 状态仍为 `draft` 完整无损。
- **未覆盖边界**：本次为同机无迁移应用层（前后端 `dist`）原子发布与只读冒烟；整机故障与跨机接管仍属已知残余风险。
