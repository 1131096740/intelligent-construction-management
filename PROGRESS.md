# 建工智管当前状态

## 2026-12-07 `main` 推进至 360 迁移基线，已完成 `jgzg-prod` 只读前置核验（待上线窗口授权）

- **当前线上版本（未变更）**：`jgzg-prod` 仍运行 `5cb42196bcad932888993471f2bf0ccef8fd9019`（`_prisma_migrations` = **356**，服务均 `active`，`runtime health ok`，归档见 [2026-12-07-prod-5cb42196b-356.md](docs/progress/2026-12-07-prod-5cb42196b-356.md)）；本轮无生产部署或生产库写入。
- **`main` 最新基线**：`13039df14`（`_prisma_migrations` = **360**），已合入 `#462`（`#357`/`#358`）、`#464`（`#457`/`#459` 退场 410）、`#465`/`#468`/`#467`/`#470`（`#459` 收口）、`#466`（审批留存 PDF 预览/下载）、`#469`（`#359` 三方并签）、`#483`/`#489`/`#491`（`#458` 阶段 1/3 与 `#360`）及前端 UI 批次（`#479`–`#492`）。
- **`jgzg-prod` 只读核验结论（2026-12-07 13:39+08）**：详见 [2026-12-07-rollout-checklist-356-to-360.md](docs/progress/2026-12-07-rollout-checklist-356-to-360.md)：
  - 356 条迁移完整、0 失败；在途资金执行 0、在途 V1 变更草稿 0、`#360` 待回填 9 行、10 条退场路由 Nginx 命中 0；
  - **关键发现**：生产 API 角色为 `jiangkong_runtime`（非 owner `jiangkong`），`ContractVersion` 表级权限天然兼容 `#360`，但 `#358` 4 个受控删草稿函数上线窗口须由 `jiangkong` 授予 `jiangkong_runtime` 最小 `EXECUTE`；
  - `#457` 实测 `GLOBAL_INVOICE_UNUSED`（全 0 行，可按 3A 永久只读封存收口）；`#458` 实测 `PAYMENT_TERMS_STAGE_READY_FOR_STAGE2`（0 多阶段/0 在途旧单）。
- **下一步**：待你授权后推进 `356 → 360` 预发副本演练或生产发布窗口，并视优先级收口 `#457`（3A）与 `#458` 阶段 2；历史归档见 [2026-12-06-archive-pre-356-progress.md](docs/progress/2026-12-06-archive-pre-356-progress.md)。
