# 建工智管当前状态

## 2026-12-09 生产上线 `a7b7f247f`（370 迁移基线不变 + 四维体检第 9 批全面收官上线）

- **线上版本**：`a7b7f247fecd98aeeb26c493b42f981894161faa`（`main` CI Run `48206694878` 全绿；数据库保持 **370 条迁移基线**不变，0 后端变更、0 新增迁移）。
- **核心发布**：在 `7419cc1e6` 基础上合入并上线四维体检母单 `#510` 第 9 批下半场全部收官成果——12 域短信与 6 份合同 AST 证明解耦（`#597` / `#602`，净删 3,814 行）、`core-flow-read.api.ts` 彻底收官拆分至 23 行（`#604`，累计 -99.7%）、三大超长审批详情页抽离 7 个纯只读子组件（`#607`，页面再减重 1,001 行）。详见回执 [2026-12-09-prod-a7b7f247f-370-batch9-wave2-receipt.md](docs/progress/2026-12-09-prod-a7b7f247f-370-batch9-wave2-receipt.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261209-094806`（898K + 78K）；旧前端回滚目录 `/srv/jiangkong/apps/.rollback-20261209-pre-a7b7f247f/web-admin/dist`（保留 `7419cc1e6`），后端零重启零中断。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，`runtime health ok`，`GET /health` 返回 `200`，零警告日志，`https://jgzg.site/` 返回 `200` 且已命中新前端构建产物，7 组受控接口未鉴权均返回 `401`，剩余内存 `2.6Gi`、磁盘占用 `55%`（剩余 `26G`）。
- **下一步**：
  1. 等所有者就第 10 批两项尾项拍板：`ContractEconomicReviewFileReference` 最小权限补齐与 `#523` 第二阶段删除空列 `User.wxOpenid`；
  2. 历史上线回执归档见 [2026-12-09-prod-7419cc1e6-370-batch9-wave1-receipt.md](docs/progress/2026-12-09-prod-7419cc1e6-370-batch9-wave1-receipt.md) 与 [2026-12-08-prod-96b4af8a4-370-cash-return-and-temp-advance.md](docs/progress/2026-12-08-prod-96b4af8a4-370-cash-return-and-temp-advance.md)。
