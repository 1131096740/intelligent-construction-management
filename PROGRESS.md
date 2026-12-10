# 建工智管当前状态

## 2026-12-10 生产上线与全量补账闭环 `9609ee880`（历史合同接管即时入经营账、自动启账、#682 零迁移对上归档与出纳期初恢复）

- **线上版本**：前后端 `9609ee8808ddeeaa1fad74c0cc97dd02c57c09da`（基于 `main` `91f8a7512` 干净合入 `cf80ad0ec`，含 PR `#683`/`#686`/`#695`，`main` CI `48490378849` 13/13 全绿 + PR `#695` 10/10 全绿）；数据库迁移基线保持 **380**（`20261209230000_runtime_role_missing_function_and_archive_grants`），零迁移发布。
- **核心交付**：
  1. 项目同时具备有效施工企业与覆盖至未来的参与公司后自动启用经营账；历史合同接管归档即时入账（期初已付仅核销应付、绝不扣减 `availableFunds`），看板升级 V2 合同/结算指标与全量在执行合同钻取；
  2. 以零迁移方案 A 修复 `#682`（不触碰对上加密闭合触发器），同步恢复出纳（`finance_staff`，如梁昆艳）历史合同期初填报、首页待办与短信提醒；
  3. 完成 `jgzg-prod` 6/6 活跃项目受控补账与 `JGXM-004` 1 笔误录对上合同（云南雄程商贸 ¥29,150）原样纠偏，补齐 `jg_contract_work_completion_witness` 并将 PostgreSQL 会话时区统一为 `UTC`（消除 8 小时投影延迟），线上 6/6 项目大屏即时可见且 `compareProject` 全部 **0 差异**（`JGXM-001` 下游合同 ¥2,888,950.29 / 结算 ¥2,731,452.08 / 未付 ¥374,597.08；`JGXM-004` 下游 ¥46,060.00 + 对上 ¥29,150.00 + 报销 ¥2,398.00）。详见回执 [2026-12-10-prod-issue665-issue682-operating-ledger-complete-receipt.md](docs/progress/2026-12-10-prod-issue665-issue682-operating-ledger-complete-receipt.md)。
- **备份与回滚点**：保留全量备份 `20261210-145810` / `20261210-151027` / `20261210-162947` / `20261210-165053`（及 03:00 成都 COS 异机备 `jiangkong-20261210-030001.dump`）与回滚快照 `/srv/jiangkong/apps/.rollback-20261210-pre-issue682/{api,web-admin}`。
- **上线验收**：4 秒原子切流；6 项核心服务与定时守护 `active`，`runtime health ok`，`GET /health` 与 `https://jgzg.site/`（`assets/index-toQpPitq.js`）均 `200`，受控 API 未鉴权 `401`，重启后 0 警告日志；可用内存 `2.5Gi`、磁盘占用 `34%`（剩余 `38G`）；PostgreSQL `timezone=UTC`、`log_timezone=Asia/Shanghai`，append-only 触发器均为 `O`。
- **下一步**：
  1. 合同部与财务（含出纳梁昆艳）刷新浏览器即可核对 6 个项目经营账，并可将 `JGXM-001` 2 笔待审误录合同（合计 ¥1,301.19 万）按对上合同重新归档；
  2. 主干后续含数据库迁移的增量更新（如 `#684`/`#685` 等索引与采购解封迁移）另走迁移演练窗口独立发版；上一份已归档发版回执见 [2026-12-10-prod-3931f2f64-web-pricing-mode-receipt.md](docs/progress/2026-12-10-prod-3931f2f64-web-pricing-mode-receipt.md)。
