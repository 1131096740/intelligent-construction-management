# 建工智管当前状态

## 2026-12-08 生产上线 `96b4af8a4`（370 迁移基线 + 项目现金回流登记、待补合同暂付款与退回单据清理上线）

- **线上版本**：`96b4af8a472be05e5757a9f32ffb4e8b455b5a8a`（`main`，在 `efc0208cc` 基础上合入 PR `#584`、`#581`、`#586`；数据库迁移升级至 **370 条**，新增 `#368` 退回单据放弃清理、`#369` 待补合同暂付款、`#370` 项目现金回流登记）。
- **核心发布**：资金账户上线「项目现金回流登记」台账与三套账实时联动（支持表内/表外/无结算特例、整笔与部分混合回流、综合部主管登记及原登记人受护直接冲销）；同步上线待补合同暂付款全流程与全站退回单据放弃清理及「已结束」视图。详见回执 [2026-12-08-prod-96b4af8a4-370-cash-return-and-temp-advance.md](docs/progress/2026-12-08-prod-96b4af8a4-370-cash-return-and-temp-advance.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-215510`（884K + 78K）；旧前后端目录 `/srv/jiangkong/apps/.rollback-20261208-pre-96b4af8a4/{api,web-admin}`（完整保留上一版 `efc0208cc`）。
- **上线验收**：`main` CI 13/13 全绿，同机隔离演练 `367 -> 370` 零报错；上线后 `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，5 秒探活通过且启动零告警，`runtime health ok`，`https://jgzg.site/` 返回 `200`，7 组受控接口（含 `/api/project-cash-returns`、`/api/temporary-contract-advances`）未鉴权均返回 `401`，剩余内存 `2.7Gi`、磁盘占用 `55%`（剩余 `26G`）。
- **下一步**：
  1. 业务方在生产环境调整 `BX-20261208-004` 为「公共现金付款 + 归属本项目」并登记现金实付，结合真实业务试用「项目现金回流登记」与「待补合同暂付款」；
  2. 历史上线回执归档见 [2026-12-08-prod-efc0208cc-367-public-cash-payment-subject.md](docs/progress/2026-12-08-prod-efc0208cc-367-public-cash-payment-subject.md) 与 [2026-12-08-prod-3699f075d-365-unified-approval-rejection-ux.md](docs/progress/2026-12-08-prod-3699f075d-365-unified-approval-rejection-ux.md)。
