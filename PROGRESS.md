# 建工智管当前状态

## 2026-12-08 生产上线 `64e6b243e`（365 迁移基线 + `#515`/`#523` 全部收口，旧写入口 410 清零）

- **线上版本**：`64e6b243e2d582574508f3b190ad675349749825`（`main`，合入 PR `#549`，完成 `#523` 第 5 批收口；0 新增数据库迁移，维持 **365 条**迁移基线）。
- **核心发布**：物理清除最后 22 条旧 `410` 写路由、5 个零调用前端 API 封装及 `RetiredWriteEntryGuard` 守卫，全站业务路由降至 **`808` 条**、旧写入口 `410` 归零（13 条历史只读查询与全部现役业务写入口保持完好）。回执见 [2026-12-08-prod-64e6b243e-365-523-batch5-closure.md](docs/progress/2026-12-08-prod-64e6b243e-365-523-batch5-closure.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-153600`（844K + 78K）；旧运行目录 `/srv/jiangkong/apps/.rollback-20261208-pre-64e6b243e/`（含上一版 `c7f4fd5a2`，0 迁移差异，可秒级回退）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，4 秒启动就绪零告警，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`https://jgzg.site/` 返回 `200`，5 组受控接口未鉴权返回 `401`，3 条抽检旧写路由返回 `404`；磁盘占用 `52%`（剩余 `28G`），可用内存 `2.7Gi`。
- **下一步**：
  1. 待所有者确认后排查修复线上体检发现的 `ContractArchiveEvidenceFile` 归档凭证下载权限不足问题（14:55 起已存在，与本次瘦身无关），并择机发布已入主干的 `#552`（费用报销并联审批岗位影响预览修复）及 `#523` 第二阶段空列 `User.wxOpenid` 清理；
  2. 历史上线回执归档见 [2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md](docs/progress/2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md) 与 [2026-12-08-prod-be19e0e5f-364-expense-attachments.md](docs/progress/2026-12-08-prod-be19e0e5f-364-expense-attachments.md)。
