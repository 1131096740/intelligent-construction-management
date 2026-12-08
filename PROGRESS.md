# 建工智管当前状态

## 2026-12-08 生产上线 `73758e01a`（365 迁移基线 + 并联报销岗位影响修复 + 管理员账号拆分完成）

- **线上版本**：`73758e01a2835034b7cf58c27c5f38903df1cf4c`（`main`，合入 PR `#552`；`main` CI 运行号 `48012788988` 13/13 全绿；0 新增数据库迁移，维持 **365 条**迁移基线）。
- **核心发布与业务操作**：修复费用报销并联审批已完结节点导致全公司「新增/撤销岗位」影响预览误报 `invalid_approval_instance_data` 的后端 Bug，上线后通过官方 Web 管理端完成「独立技术管理员」拆号（`系统管理员` `177****5574` 为纯 `super_admin`，`杨济旭` `133****6681` 为纯 `chairman`，彻底解除双岗审批拦截）。回执见 [2026-12-08-prod-73758e01a-365-parallel-impact-and-admin-split.md](docs/progress/2026-12-08-prod-73758e01a-365-parallel-impact-and-admin-split.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-154832`（848K + 78K）；旧后端运行目录 `/srv/jiangkong/apps/.rollback-20261208-pre-73758e01a/api/`（完整保留上一版 `64e6b243e`，0 迁移差异，可秒级回退）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，启动零警告，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`https://jgzg.site/` 返回 `200`，`pdf.worker-CLesOks4.mjs` 返回 `application/javascript`，5 组核心受控接口未鉴权均返回 `401`，磁盘占用 `52%`（剩余 `28G`）。
- **下一步**：
  1. 董事长重新登录 `杨济旭` 即可审批/退回 `BX-20261208-001`、`BX-20261208-004` 及后续审批；
  2. 待所有者确认后排查修复线上体检发现的 `ContractArchiveEvidenceFile` 归档凭证下载权限不足问题，并择机推进 `#523` 第二阶段空列 `User.wxOpenid` 清理；
  3. 历史上线回执归档见 [2026-12-08-prod-64e6b243e-365-523-batch5-closure.md](docs/progress/2026-12-08-prod-64e6b243e-365-523-batch5-closure.md) 与 [2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md](docs/progress/2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md)。
