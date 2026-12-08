# 建工智管当前状态

## 2026-12-08 生产上线 `efc0208cc`（367 迁移基线 + 公共现金付款主体与项目成本归属上线）

- **线上版本**：`efc0208cc5f4a29890ca1ca186462432a0a12e64`（`main`，合入 PR `#580` 及同期 `#570`/`#578`/`#579`/`#582`/`#583`/`#585`；数据库迁移升级至 **367 条**，新增 `#366` 员工暂支备用金与 `#367` 公共现金付款主体及项目成本归属）。
- **核心发布**：报销、综合采购付款、零星材料付款统一开放「三家公司 + 公共现金 + 待付款时确定」作为拟付款主体；选定项目后成本默认直接归属本项目；已审批待付款单据支持留痕调整付款主体与成本归项目并刷新公司/项目经营账；同期上线员工暂支备用金双渠道放款与合同预付款轻量支持。详见回执 [2026-12-08-prod-efc0208cc-367-public-cash-payment-subject.md](docs/progress/2026-12-08-prod-efc0208cc-367-public-cash-payment-subject.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-205413`（883K + 78K）；旧前后端目录 `/srv/jiangkong/apps/.rollback-20261208-pre-efc0208cc/{api,web-admin}`（完整保留上一版 `3699f075d`）。
- **上线验收**：`main` CI 13/13 全绿，同机隔离演练 `365 -> 367` 零报错；上线后 `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，6 秒启动零警告，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`https://jgzg.site/` 返回 `200`，5 组核心受控接口未鉴权均返回 `401`，磁盘占用 `53%`（剩余 `27G`），`BX-20261208-004` 完整待调整。
- **下一步**：
  1. 业务方在生产环境调整 `BX-20261208-004` 为「公共现金付款 + 归属本项目」，由综合部主管登记现金实付并核对项目/公司经营账；
  2. 推进第二批「项目现金回流登记」PR `#586` 线上门禁验收与上线；
  3. 历史上线回执归档见 [2026-12-08-prod-3699f075d-365-unified-approval-rejection-ux.md](docs/progress/2026-12-08-prod-3699f075d-365-unified-approval-rejection-ux.md) 与 [2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md](docs/progress/2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md)。
