# 建工智管当前状态

## 2026-12-08 生产上线 `3699f075d`（365 迁移基线 + 全站审批驳回统一体验上线）

- **线上版本**：`3699f075d348bf916134dcf5128e9fc20b2935bf`（`main`，合入 PR `#566`/`#568`/`#571` 及 `#562`/`#563`/`#564`/`#567`/`#569`；0 新增数据库迁移，维持 **365 条**迁移基线）。
- **核心发布**：统一全站审批驳回展示与待办体验——审批进度图明确展示驳回人、红色「已驳回」、时间与驳回意见，未审批节点显示原候选人「未审批」而非「暂无有效人员」；申请人首页「待我处理」置顶全站被驳回单据；8 大业务详情页顶部新增红色驳回横幅；费用列表/详情与审核按钮口径统一为「已驳回（待修改）」与「驳回（退回修改）」。详见回执 [2026-12-08-prod-3699f075d-365-unified-approval-rejection-ux.md](docs/progress/2026-12-08-prod-3699f075d-365-unified-approval-rejection-ux.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-174918`（882K + 78K）；旧前后端目录 `/srv/jiangkong/apps/.rollback-20261208-pre-3699f075d/{api,web-admin}`（完整保留上一版 `73758e01a`，0 迁移差异，可秒级回退）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，启动零警告，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`https://jgzg.site/` 返回 `200`，`pdf.worker-CLesOks4.mjs` 返回 `application/javascript`，5 组核心受控接口未鉴权均返回 `401`，磁盘占用 `52%`（剩余 `28G`）。
- **下一步**：
  1. 业务方刷新页面后实测 `BX-20261208-002`（以及首页「待我处理」、费用列表与详情页顶部驳回横幅/完整进度图）；
  2. 待所有者确认后排查修复线上体检发现的 `ContractArchiveEvidenceFile` 归档凭证下载权限不足问题，并择机推进 `#523` 第二阶段空列 `User.wxOpenid` 清理；
  3. 历史上线回执归档见 [2026-12-08-prod-73758e01a-365-parallel-impact-and-admin-split.md](docs/progress/2026-12-08-prod-73758e01a-365-parallel-impact-and-admin-split.md) 与 [2026-12-08-prod-64e6b243e-365-523-batch5-closure.md](docs/progress/2026-12-08-prod-64e6b243e-365-523-batch5-closure.md)。
