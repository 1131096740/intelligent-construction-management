# 建工智管当前状态

## 2026-12-09 生产上线 `7419cc1e6`（370 迁移基线不变 + 四维体检第 9 批首波上线）

- **线上版本**：`7419cc1e6cc73c3881c5f9cf2e181790348794e7`（`main` CI `13/13` 全绿；数据库迁移保持 **370 条基线**不变，0 新增迁移）。
- **核心发布**：在 `96b4af8a4` 基础上合入四维体检母单 `#510` 第 9 批首波成果——费用资金通知服务接入 `DutyNotificationPollingBase`（`#589`）、清单校验单进程提速 61.1% 并移除 4 份派生快照（`#593`）、前端 `core-flow-read.api.ts` 拆解瘦身 66.2%（`#595`）、7 大审批详情页全部接入共用壳 `JgApprovalDetailShell` 与共享布局样式（`#599`）。详见回执 [2026-12-09-prod-7419cc1e6-370-batch9-wave1-receipt.md](docs/progress/2026-12-09-prod-7419cc1e6-370-batch9-wave1-receipt.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261209-081555`（895K + 78K）；旧前后端目录 `/srv/jiangkong/apps/.rollback-20261209-pre-7419cc1e6/{api,web-admin}`（完整保留上一版 `96b4af8a4`）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，5 秒探活返回 `runtime health ok`，`GET /health` 返回 `200`，启动零告警（`+289ms`），`https://jgzg.site/` 返回 `200`，7 组受控接口未鉴权均返回 `401`，剩余内存 `2.7Gi`、磁盘占用 `55%`（剩余 `26G`）。
- **下一步**：
  1. 合入 PR `#598`（B2a 短信清单瘦身），按需继续推进第 9 批剩余 `B2b -> 3b -> 4b` 与第 10 批线上观察尾项；
  2. 历史上线回执归档见 [2026-12-08-prod-96b4af8a4-370-cash-return-and-temp-advance.md](docs/progress/2026-12-08-prod-96b4af8a4-370-cash-return-and-temp-advance.md) 与 [2026-12-08-prod-efc0208cc-367-public-cash-payment-subject.md](docs/progress/2026-12-08-prod-efc0208cc-367-public-cash-payment-subject.md)。
