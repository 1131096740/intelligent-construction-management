# 2026-12-10 生产上线验收回执（`3931f2f64` · 纯前端「计价方式」四选一收口）

## 1. 发布概况

- **发布时间**：2026-12-10 10:51 CST（已获所有者明确回复「确认发布」）
- **目标环境**：腾讯云 `jgzg-prod`（`https://jgzg.site/`）
- **发布类型**：纯前端静态包无停服原子切流（零后端重启、零数据库迁移、零 COS 写入）
- **前端线上 SHA**：`3931f2f648215c2d95c6b08111579a0750ef7d13`（PR `#651` + PR `#652`）
- **后端 / 数据库基线**：保持 `84638b9eb` 与迁移基线 **380**（`20261209230000_runtime_role_missing_function_and_archive_grants`）不变
- **发版前 CI 证据**：`main` 全量 CI Run `48456042244` **13/13 项全绿**

## 2. 变更范围

- 新增前端共用映射模块 `apps/web-admin/src/lib/contract-pricing-mode.ts` 及单测；
- 统一收口 6 个合同表单（`SimpleContractStep1Form.vue`、`ExternalContractCreatePage.vue`、`OwnerContractPanel.vue`、`AffiliateBusinessLedgerPanel.vue`、`AffiliateCompanyContractPanel.vue`、`UpwardContractAmountPanel.vue`），移除重复的「金额性质」与「计价方式」双控件，收口为单个「计价方式」四选一下拉框：
  - `固定总价` / `固定单价` / `暂定总价` → 后端 `amountNature: "fixed"`
  - `无固定总价（按实结算）` → 后端 `amountNature: "uncapped"`（保留 `#627` 全部敞口与预付款风控规则）
- 同步更新 `docs/product/manifests/web-api-wrappers.json` 与 `docs/product/manifests/web-page-actions.json` 行号元数据（PR `#652`）。

## 3. 备份与回滚点

- **当日备份核验**：02:30 本机快照与 03:00 成都 COS 异机库备份 `jiangkong-20261210-030001.dump` 已由 `jiangkong-db-backup-monitor.service` 核验有效；
- **前端回滚快照**：`/srv/jiangkong/apps/.rollback-20261210-pre-3931f2f64-web/dist`（保留上一版本 `84638b9eb` 产物 `assets/index-DsV4StBW.js`），异常时可 10 秒原子切回。

## 4. 线上验收结果

| 验收项 | 实测结果 |
| --- | --- |
| 产物传输校验 | SHA-256 `f1f14b23d9a6523b3709e243943ce5816d834905013e34300f75d23b69e4f1ce` 校验一致，已清理临时目录与 `._*` 文件 |
| 6 项核心服务与定时守护 | `jiangkong-api` / `nginx` / `postgresql` / `jiangkong-healthcheck.timer` / `jiangkong-db-backup-monitor.timer` / `certbot.timer` 全部 `active` |
| 运维健康探针 | `/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok` |
| 线上前端入口与新分包 | `GET https://jgzg.site/` 返回 `200`，命中 `assets/index-BUmD6KFx.js`（`200`），磁盘确认存在 `assets/contract-pricing-mode-DyOHxk_d.js` |
| API 健康与鉴权边界 | `GET https://jgzg.site/api/health` 与 `http://127.0.0.1:3000/health` 均返回 `200`；`/api/contracts`、`/api/external-contract-applications`、`/api/projects`、`/api/fund-accounts` 未鉴权均返回 `401` |
| 运行资源与告警日志 | 可用内存 `2.7Gi`、根分区占用 `60%`（剩余 `24G`）；`jiangkong-api` 近 10 分钟警告日志为空 |
